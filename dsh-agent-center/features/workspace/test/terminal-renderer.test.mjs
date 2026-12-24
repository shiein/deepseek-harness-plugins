import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTerminalRendererModule } from '../terminal-renderer.js';
import { createTerminalThemeModule } from '../terminal-theme.js';

const R = createTerminalRendererModule();
const T = createTerminalThemeModule();

test('256-color and truecolor resolution + OSC 4/10/11/12 color parsing + inverse attribute', () => {
  assert.equal(R.ansi256ToHex(1, T.ANSI_LIGHT), '#c4322b');
  assert.equal(R.ansi256ToHex(16), '#000000');
  assert.equal(R.ansi256ToHex(196), '#ff0000');
  assert.equal(R.ansi256ToHex(232), '#080808');
  assert.equal(R.ansi256ToHex(255), '#eeeeee');
  assert.equal(R.rgbIntToHex(0x1a7f4b), '#1a7f4b');

  assert.equal(R.parseOscColorValue('#AABBCC'), '#aabbcc');
  assert.equal(R.parseOscColorValue('rgb:ffff/8080/0000'), '#ff8000');
  assert.equal(R.parseOscColorValue('rgb:f/0/f'), '#ff00ff');
  assert.equal(R.parseOscColorValue('invalid'), null);

  const fakeCell = {
    isFgRGB: () => false,
    isFgPalette: () => true,
    getFgColor: () => 1,
    isBold: () => 1,
    isBgRGB: () => true,
    isBgPalette: () => false,
    getBgColor: () => 0x102030,
    isInverse: () => 1,
  };
  const resolved = R.resolveCellColors(fakeCell, { foreground: '#f1f3f7', background: '#151517', ansi: T.ANSI_DARK });
  // Bold red (index 1 -> bright red index 9 #ff9a9c) swapped with bg #102030 by inverse.
  assert.equal(resolved.fg, '#102030');
  assert.equal(resolved.bg, '#ff9a9c');
  assert.equal(resolved.hasExplicitBg, true);
});

test('ensureMinContrast lifts low-contrast text to >= 4.5:1 and caches results', () => {
  const cache = new Map();
  // Low-contrast gray on dark background
  const liftedDark = R.ensureMinContrast('#333333', '#151517', 4.5, cache);
  assert.ok(R.contrastRatio(liftedDark, '#151517') >= 4.5);
  assert.equal(cache.size, 1);
  assert.equal(R.ensureMinContrast('#333333', '#151517', 4.5, cache), liftedDark);

  // Low-contrast yellow on white background
  const liftedLight = R.ensureMinContrast('#f5e663', '#ffffff', 4.5, cache);
  assert.ok(R.contrastRatio(liftedLight, '#ffffff') >= 4.5);

  // Already high contrast remains untouched
  assert.equal(R.ensureMinContrast('#1a7f4b', '#ffffff', 4.5, cache), '#1a7f4b');
});

test('box drawing and block element geometry classifiers cover borders, corners, arcs, diagonals, shades, and quadrants', () => {
  assert.deepEqual(R.classifyBoxDrawing(0x2500), { kind: 'arms', arms: [1, 1, 0, 0] }); // ─
  assert.deepEqual(R.classifyBoxDrawing(0x2502), { kind: 'arms', arms: [0, 0, 1, 1] }); // │
  assert.deepEqual(R.classifyBoxDrawing(0x250C), { kind: 'arms', arms: [0, 1, 0, 1] }); // ┌
  assert.deepEqual(R.classifyBoxDrawing(0x2554), { kind: 'arms', arms: [0, 3, 0, 3] }); // ╔
  assert.deepEqual(R.classifyBoxDrawing(0x256D), { kind: 'arc', corner: 0 }); // ╭
  assert.deepEqual(R.classifyBoxDrawing(0x2573), { kind: 'diag', variant: 2 }); // ╳
  assert.equal(R.classifyBoxDrawing(0x0041), null);

  assert.deepEqual(R.classifyBlockElement(0x2588), [{ x: 0, y: 0, w: 1, h: 1, a: 1 }]); // █
  assert.deepEqual(R.classifyBlockElement(0x2580), [{ x: 0, y: 0, w: 1, h: 0.5, a: 1 }]); // ▀
  assert.deepEqual(R.classifyBlockElement(0x2584), [{ x: 0, y: 0.5, w: 1, h: 0.5, a: 1 }]); // ▄
  assert.deepEqual(R.classifyBlockElement(0x2592), [{ x: 0, y: 0, w: 1, h: 1, a: 0.5 }]); // ▒
  assert.equal(R.classifyBlockElement(0x259A).length, 2); // ▚ (2 diagonal quadrants)
});

test('cell layout, selection row clipping, underline styles, and http/https-only link extraction', () => {
  const layout = R.computeCellLayout(800, 480, 100, 24, 2);
  assert.equal(layout.cellW, 8);
  assert.equal(layout.cellH, 20);
  assert.equal(layout.pixelWidth, 1600);
  assert.equal(layout.pixelHeight, 960);

  const sel = { start: { x: 5, y: 10 }, end: { x: 12, y: 12 } };
  assert.equal(R.computeSelectionColsForRow(sel, 9, 80), null);
  assert.deepEqual(R.computeSelectionColsForRow(sel, 10, 80), { startCol: 5, endCol: 80 });
  assert.deepEqual(R.computeSelectionColsForRow(sel, 11, 80), { startCol: 0, endCol: 80 });
  assert.deepEqual(R.computeSelectionColsForRow(sel, 12, 80), { startCol: 0, endCol: 12 });
  assert.equal(R.computeSelectionColsForRow(sel, 13, 80), null);

  const links = R.findHttpLinksInLine('See https://example.com/a(b), http://127.0.0.1:8080/ok; ignore javascript:alert(1) and file:///etc/passwd');
  assert.deepEqual(links.map((l) => l.url), ['https://example.com/a(b)', 'http://127.0.0.1:8080/ok']);

  // Verify drawUnderline executes cleanly for all 5 underline styles on a mock 2D context.
  const calls = [];
  const mockCtx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    setLineDash(d) { calls.push(['dash', d]); },
    fillRect() { calls.push(['fillRect']); },
    stroke() { calls.push(['stroke']); },
  };
  for (const style of ['single', 'double', 'curly', 'dotted', 'dashed']) {
    R.drawUnderline(mockCtx, style, 0, 10, 40, '#fff', 2);
  }
  assert.ok(calls.length >= 6);
});

test('optical baseline metrics, ASCII run batching limits, Braille/Powerline geometry, and double-line corner alignment', () => {
  // True TextMetrics optical centering + DPR snapping
  const blExact = R.computeFontBaseline(18, 13, 2, { fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 });
  assert.equal(blExact, 13); // leading = 4, 2 + 11 = 13
  const blFallback = R.computeFontBaseline(18, 13, 2, null);
  assert.ok(blFallback >= 12 && blFallback <= 15);

  // Batching limits respect sub-pixel grid budget
  assert.equal(R.computeMaxBatchCols(8.0, 8.0, 2), 64);
  assert.equal(R.computeMaxBatchCols(8.02, 8.0, 2), 7); // 0.15 / 0.02 = 7
  assert.equal(R.computeMaxBatchCols(8.4, 8.0, 2), 1); // drift exceeds budget -> per-cell exact
  assert.equal(R.canBatchAsciiCell(0x41, 'A', 1), true);
  assert.equal(R.canBatchAsciiCell(0x4E2D, '中', 2), false);
  assert.equal(R.canBatchAsciiCell(0x2500, '─', 1), false);

  // Localized jump-to-bottom labels with unread line counts
  assert.equal(R.formatJumpBottomLabel('zh', 0), '↓ 回到底部');
  assert.equal(R.formatJumpBottomLabel('zh', 14), '↓ 回到底部 · 14 行');
  assert.equal(R.formatJumpBottomLabel('en', 0), '↓ Jump to bottom');
  assert.equal(R.formatJumpBottomLabel('en', 1), '↓ Jump to bottom · 1 line');
  assert.equal(R.formatJumpBottomLabel('en', 9), '↓ Jump to bottom · 9 lines');

  // Braille & Powerline classifiers + rendering
  assert.equal(R.classifyBraille(0x2800), 0);
  assert.equal(R.classifyBraille(0x28FF), 255);
  assert.equal(R.classifyBraille(0x0041), null);
  assert.deepEqual(R.classifyPowerline(0xE0B0), { dir: 'right', filled: true });
  assert.deepEqual(R.classifyPowerline(0xE0B3), { dir: 'left', filled: false });
  assert.equal(R.classifyPowerline(0x0041), null);

  const rects = [];
  const paths = [];
  const ctx = {
    globalAlpha: 1,
    fillRect(x, y, w, h) { rects.push({ x, y, w, h }); },
    beginPath() { paths.push('begin'); },
    moveTo() {}, lineTo() {}, arcTo() {}, closePath() {},
    fill() { paths.push('fill'); },
    stroke() { paths.push('stroke'); },
  };
  // Blank Braille draws 0 dots; full Braille draws 8 dots
  R.drawGeometricCell(ctx, 0x2800, 0, 0, 8, 18, '#fff', 2, 1);
  assert.equal(rects.length, 0);
  R.drawGeometricCell(ctx, 0x28FF, 0, 0, 8, 18, '#fff', 2, 1);
  assert.equal(rects.length, 8);

  // Powerline filled & stroked triangles
  R.drawGeometricCell(ctx, 0xE0B0, 0, 0, 8, 18, '#fff', 2, 1);
  R.drawGeometricCell(ctx, 0xE0B1, 0, 0, 8, 18, '#fff', 2, 1);
  assert.ok(paths.includes('fill') && paths.includes('stroke'));

  // Double-line corner (╔) horizontal bar Y positions must match batched ═══ bar Y positions identically
  rects.length = 0;
  R.drawGeometricCell(ctx, 0x2554, 0, 0, 8, 18, '#fff', 2, 1);
  const cornerH = rects.filter((r) => r.w > r.h).map((r) => r.y).sort((a, b) => a - b);
  rects.length = 0;
  R.drawHorizontalBatchGeo(ctx, 0x2550, 8, 0, 80, 18, 8, '#fff', 2, 1);
  const batchH = rects.map((r) => r.y).sort((a, b) => a - b);
  assert.deepEqual(batchH, cornerH, 'batched ═ horizontal lines must align to exact same Y as ╔ corner');
});

test('contrast works on mid-gray backgrounds and honors the requested ratio in cache', () => {
  const cache = new Map();
  const bg = '#808080';
  const fg = R.ensureMinContrast('#999999', bg, 4.5, cache);
  assert.ok(R.contrastRatio(fg, bg) >= 4.5);
  R.ensureMinContrast('#777777', '#ffffff', 3, cache);
  assert.ok(R.contrastRatio(R.ensureMinContrast('#777777', '#ffffff', 7, cache), '#ffffff') >= 7);
});

test('links use xterm columns after wide, combined and surrogate-pair characters', () => {
  const cells = [['中', 2], ['', 0], ['e\u0301', 1], ['😀', 1], [' ', 1]];
  const url = 'https://example.com';
  for (const ch of url) cells.push([ch, 1]);
  const line = {
    length: cells.length,
    translateToString: () => cells.map(([c]) => c).join(''),
    getCell: (i) => ({ getChars: () => cells[i][0], getWidth: () => cells[i][1] }),
  };
  assert.deepEqual(R.findHttpLinksInBufferLine(line), [{ url, start: 5, end: cells.length }]);
});

test('stroke-only geometry preserves the paint state expected by the next glyph', () => {
  const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
  for (const code of [0x2800, 0xE0B1]) {
    R.drawGeometricCell(ctx, code, 0, 0, 8, 18, '#123456', 2, 0.6);
    assert.equal(ctx.fillStyle, '#123456');
    assert.equal(ctx.globalAlpha, 0.6);
  }
});

test('integer contrast engine matches hex WCAG contrast and packs little-endian ABGR accurately', () => {
  const cache = new Map();
  const darkLifted = R.ensureMinContrastInt(0x333333, 0x151517, 4.5, cache);
  assert.equal(R.rgbIntToHex(darkLifted), R.ensureMinContrast('#333333', '#151517', 4.5));
  assert.ok(R.contrastRatio(R.rgbIntToHex(darkLifted), '#151517') >= 4.5);
  assert.equal(cache.size, 1);
  assert.equal(R.ensureMinContrastInt(0x333333, 0x151517, 4.5, cache), darkLifted);

  // Mid-gray and custom ratios
  const midLifted = R.ensureMinContrastInt(0x999999, 0x808080, 4.5, cache);
  assert.ok(R.contrastRatio(R.rgbIntToHex(midLifted), '#808080') >= 4.5);
  const aaaLifted = R.ensureMinContrastInt(0x777777, 0xffffff, 7, cache);
  assert.ok(R.contrastRatio(R.rgbIntToHex(aaaLifted), '#ffffff') >= 7);

  // packAbgr encodes R in byte 0, G in byte 1, B in byte 2, A in byte 3
  assert.equal(R.packAbgr(0x112233, 0xff), 0xff332211);
  assert.equal(R.packAbgr(0xabcdef, 153), ((153 << 24) | 0xefcdab) >>> 0);
});

test('glyph atlas shelf allocator handles 1-col/2-col slots, grows to maxSize, and resets cleanly', () => {
  const alloc = R.createAtlasAllocator(16, 32, 64, 128);
  const a1 = alloc.alloc(1);
  const a2 = alloc.alloc(1);
  const w1 = alloc.alloc(2);
  assert.deepEqual(a1, { action: 'ok', x: 0, y: 0 });
  assert.deepEqual(a2, { action: 'ok', x: 16, y: 0 });
  assert.deepEqual(w1, { action: 'ok', x: 0, y: 32 });
  // Fill remaining space on 64x64 until grow triggers
  let res;
  for (let i = 0; i < 10; i += 1) {
    res = alloc.alloc(2);
    if (res.action !== 'ok') break;
  }
  assert.deepEqual(res, { action: 'grow', nextSize: 128 });
  alloc.reset(res.nextSize);
  assert.equal(alloc.getSize(), 128);
  // Fill 128x128 until bounded reset triggers
  for (let i = 0; i < 64; i += 1) {
    res = alloc.alloc(2);
    if (res.action !== 'ok') break;
  }
  assert.deepEqual(res, { action: 'reset' });
});

test('packAtlasWord preserves wide-glyph right-half UV via +slotW and emoji filter skips non-emoji glyphs', () => {
  const slotW = 16;
  const left = R.packAtlasWord(2000, 1984, true);
  const right = (left + slotW) >>> 0;
  assert.equal(left & 0xfff, 2000);
  assert.equal((left >>> 12) & 0xfff, 1984);
  assert.equal((left >>> 24) & 3, 3); // hasGlyph=1, isColor=1
  assert.equal(right & 0xfff, 2016);
  assert.equal((right >>> 12) & 0xfff, 1984);
  assert.equal((right >>> 24) & 3, 3);

  // Fast emoji filter
  assert.equal(R.mightBeColorEmoji(0x41, 'A'), false);
  assert.equal(R.mightBeColorEmoji(0x4E2D, '中'), false);
  assert.equal(R.mightBeColorEmoji(0x2500, '─'), false);
  assert.equal(R.mightBeColorEmoji(0x28FF, '⣿'), false);
  assert.equal(R.mightBeColorEmoji(0xE0B0, '\uE0B0'), false);
  assert.equal(R.mightBeColorEmoji(0x0301, 'e\u0301'), false);
  assert.equal(R.mightBeColorEmoji(0x1F680, '🚀'), true);
  assert.equal(R.mightBeColorEmoji(0x26A1, '⚡'), true);
  assert.equal(R.mightBeColorEmoji(0xFE0F, '⚠️'), true);
  assert.equal(R.mightBeColorEmoji(0x1F4BB, '👨‍💻'), true);
});
