import { createRendererColorUtils } from './renderer/color-utils.js';
import { createGlyphAtlasModule } from './renderer/glyph-atlas.js';
import { createWebGLBackendModule } from './renderer/webgl-backend.js';
import { createCanvas2DBackendModule } from './renderer/canvas2d-backend.js';

// Serialized by build.mjs via createTerminalRendererFactory.toString().
// Must remain self-contained (no references to top-level imports or variables inside this function).
// Uses ONLY xterm.js public APIs (never touches terminal._core).
export function createTerminalRendererFactory(deps) {
  const { colorUtils, glyphAtlasMod, webglBackendMod, canvas2dBackendMod } = deps;
  const {
    DEFAULT_ANSI_DARK,
    ansi256ToHex,
    rgbIntToHex,
    hexToRgb,
    relativeLuminance,
    contrastRatio,
    ensureMinContrast,
    ensureMinContrastInt,
    packAbgr,
    parseOscColorValue,
    resolveCellColors,
    createColorTables,
  } = colorUtils;

  /**
   * Compute physical-pixel-aligned cell metrics from `.xterm-screen` rect and cols/rows.
   */
  function computeCellLayout(screenWidth, screenHeight, cols, rows, dpr = 1) {
    const safeCols = Math.max(1, cols || 80);
    const safeRows = Math.max(1, rows || 24);
    const safeDpr = Math.max(0.5, dpr || 1);
    const width = Math.max(1, screenWidth || 1);
    const height = Math.max(1, screenHeight || 1);
    const cellW = width / safeCols;
    const cellH = height / safeRows;
    return {
      width,
      height,
      cols: safeCols,
      rows: safeRows,
      dpr: safeDpr,
      pixelWidth: Math.max(1, Math.round(width * safeDpr)),
      pixelHeight: Math.max(1, Math.round(height * safeDpr)),
      cellW,
      cellH,
    };
  }

  /**
   * Compute optically centered, DPR-snapped alphabetic text baseline offset within a cell.
   * Uses true TextMetrics fontBoundingBoxAscent/Descent when supported, with safe fallback.
   */
  function computeFontBaseline(cellH, fontSize, dpr = 1, metrics = null) {
    const safeDpr = Math.max(0.5, dpr || 1);
    const ascent = metrics?.fontBoundingBoxAscent;
    const descent = metrics?.fontBoundingBoxDescent;
    let raw;
    if (Number.isFinite(ascent) && Number.isFinite(descent) && (ascent + descent) > 0) {
      const leading = cellH - (ascent + descent);
      raw = leading / 2 + ascent;
    } else {
      raw = (cellH + fontSize * 0.78) / 2;
    }
    const clamped = Math.max(fontSize * 0.7, Math.min(cellH - 1 / safeDpr, raw));
    return Math.round(clamped * safeDpr) / safeDpr;
  }

  /**
   * Decide the maximum number of contiguous ASCII cells safe to batch in one fillText() call
   * without drifting more than 0.30 physical pixels off the exact cellW grid.
   */
  function computeMaxBatchCols(measuredCharW, cellW, dpr = 1) {
    if (!Number.isFinite(measuredCharW) || measuredCharW <= 0 || !Number.isFinite(cellW) || cellW <= 0) return 1;
    const drift = Math.abs(measuredCharW - cellW);
    if (drift < 1e-3) return 64;
    const budget = 0.3 / Math.max(0.5, dpr || 1);
    if (drift > budget) return 1;
    return Math.max(1, Math.min(32, Math.floor(budget / drift)));
  }

  /**
   * True for single-width printable ASCII characters safe to batch into a contiguous fillText run.
   */
  function canBatchAsciiCell(code, chars, cellWidth) {
    return cellWidth === 1 && chars.length === 1 && code >= 0x20 && code <= 0x7E;
  }

  /**
   * Compute [startCol, endCol) selected columns for buffer line `bufY` given xterm's 0-based `getSelectionPosition()`.
   */
  function computeSelectionColsForRow(sel, bufY, cols) {
    if (!sel || !sel.start || !sel.end) return null;
    const { start, end } = sel;
    if (bufY < start.y || bufY > end.y) return null;
    const s = bufY === start.y ? Math.max(0, start.x) : 0;
    const e = bufY === end.y ? Math.min(cols, end.x) : cols;
    if (e <= s) return null;
    return { startCol: s, endCol: e };
  }

  /**
   * Localized Jump-to-Bottom label with optional unread line count.
   */
  function formatJumpBottomLabel(locale, unreadLines = 0) {
    const count = Math.max(0, Math.floor(Number(unreadLines) || 0));
    if (locale === 'en') {
      if (count > 0) return `↓ Jump to bottom · ${count} ${count === 1 ? 'line' : 'lines'}`;
      return '↓ Jump to bottom';
    }
    return count > 0 ? `↓ 回到底部 · ${count} 行` : '↓ 回到底部';
  }

  /**
   * Find valid http:// and https:// URLs in a line of text.
   * Returns 0-based [start, end) ranges and verified URLs.
   */
  function findHttpLinksInLine(text) {
    if (typeof text !== 'string' || !text.includes('://')) return [];
    const results = [];
    const re = /https?:\/\/[^\s<>"'`\x00-\x1f\u200b]+/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      let raw = match[0];
      // Trim trailing punctuation commonly adjacent to prose URLs.
      while (raw.length > 0 && /[.,;:!?)}\]]$/.test(raw)) {
        const last = raw[raw.length - 1];
        if (last === ')' && (raw.match(/\(/g) || []).length >= (raw.match(/\)/g) || []).length) break;
        if (last === ']' && (raw.match(/\[/g) || []).length >= (raw.match(/\]/g) || []).length) break;
        raw = raw.slice(0, -1);
      }
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      } catch {
        continue;
      }
      results.push({
        url: raw,
        start: match.index,
        end: match.index + raw.length,
      });
    }
    return results;
  }

  // Regex indices count UTF-16 units. xterm link ranges count buffer columns.
  function findHttpLinksInBufferLine(line, reusableCell) {
    const links = findHttpLinksInLine(line.translateToString(true));
    if (!links.length) return links;
    let offset = 0;
    let col = 0;
    const columnAt = (index) => {
      while (col < line.length && offset < index) {
        const cell = line.getCell(col, reusableCell);
        offset += cell.getChars().length || 1;
        col += Math.max(1, cell.getWidth());
      }
      return col;
    };
    for (const link of links) {
      link.start = columnAt(link.start);
      link.end = columnAt(link.end);
    }
    return links;
  }

  // Box-drawing (U+2500..U+257F) arm descriptor table: [left, right, up, down]
  // 0 = none, 1 = light, 2 = heavy, 3 = double
  const BOX_ARMS = {
    0x2500: [1, 1, 0, 0], 0x2501: [2, 2, 0, 0], 0x2502: [0, 0, 1, 1], 0x2503: [0, 0, 2, 2],
    0x250C: [0, 1, 0, 1], 0x250D: [0, 2, 0, 1], 0x250E: [0, 1, 0, 2], 0x250F: [0, 2, 0, 2],
    0x2510: [1, 0, 0, 1], 0x2511: [2, 0, 0, 1], 0x2512: [1, 0, 0, 2], 0x2513: [2, 0, 0, 2],
    0x2514: [0, 1, 1, 0], 0x2515: [0, 2, 1, 0], 0x2516: [0, 1, 2, 0], 0x2517: [0, 2, 2, 0],
    0x2518: [1, 0, 1, 0], 0x2519: [2, 0, 1, 0], 0x251A: [1, 0, 2, 0], 0x251B: [2, 0, 2, 0],
    0x251C: [0, 1, 1, 1], 0x251D: [0, 2, 1, 1], 0x251E: [0, 1, 2, 1], 0x251F: [0, 1, 1, 2],
    0x2520: [0, 1, 2, 2], 0x2521: [0, 2, 2, 1], 0x2522: [0, 2, 1, 2], 0x2523: [0, 2, 2, 2],
    0x2524: [1, 0, 1, 1], 0x2525: [2, 0, 1, 1], 0x2526: [1, 0, 2, 1], 0x2527: [1, 0, 1, 2],
    0x2528: [1, 0, 2, 2], 0x2529: [2, 0, 2, 1], 0x252A: [2, 0, 1, 2], 0x252B: [2, 0, 2, 2],
    0x252C: [1, 1, 0, 1], 0x252D: [2, 1, 0, 1], 0x252E: [1, 2, 0, 1], 0x252F: [2, 2, 0, 1],
    0x2530: [1, 1, 0, 2], 0x2531: [2, 1, 0, 2], 0x2532: [1, 2, 0, 2], 0x2533: [2, 2, 0, 2],
    0x2534: [1, 1, 1, 0], 0x2535: [2, 1, 1, 0], 0x2536: [1, 2, 1, 0], 0x2537: [2, 2, 1, 0],
    0x2538: [1, 1, 2, 0], 0x2539: [2, 1, 2, 0], 0x253A: [1, 2, 2, 0], 0x253B: [2, 2, 2, 0],
    0x253C: [1, 1, 1, 1], 0x253D: [2, 1, 1, 1], 0x253E: [1, 2, 1, 1], 0x253F: [2, 2, 1, 1],
    0x2540: [1, 1, 2, 1], 0x2541: [1, 1, 1, 2], 0x2542: [1, 1, 2, 2], 0x254B: [2, 2, 2, 2],
    0x2550: [3, 3, 0, 0], 0x2551: [0, 0, 3, 3],
    0x2552: [0, 3, 0, 1], 0x2553: [0, 1, 0, 3], 0x2554: [0, 3, 0, 3],
    0x2555: [3, 0, 0, 1], 0x2556: [1, 0, 0, 3], 0x2557: [3, 0, 0, 3],
    0x2558: [0, 3, 1, 0], 0x2559: [0, 1, 3, 0], 0x255A: [0, 3, 3, 0],
    0x255B: [3, 0, 1, 0], 0x255C: [1, 0, 3, 0], 0x255D: [3, 0, 3, 0],
    0x255E: [0, 3, 1, 1], 0x255F: [0, 1, 3, 3], 0x2560: [0, 3, 3, 3],
    0x2561: [3, 0, 1, 1], 0x2562: [1, 0, 3, 3], 0x2563: [3, 0, 3, 3],
    0x2564: [3, 3, 0, 1], 0x2565: [1, 1, 0, 3], 0x2566: [3, 3, 0, 3],
    0x2567: [3, 3, 1, 0], 0x2568: [1, 1, 3, 0], 0x2569: [3, 3, 3, 0],
    0x256A: [3, 3, 1, 1], 0x256B: [1, 1, 3, 3], 0x256C: [3, 3, 3, 3],
    0x2574: [1, 0, 0, 0], 0x2575: [0, 0, 1, 0], 0x2576: [0, 1, 0, 0], 0x2577: [0, 0, 0, 1],
    0x2578: [2, 0, 0, 0], 0x2579: [0, 0, 2, 0], 0x257A: [0, 2, 0, 0], 0x257B: [0, 0, 0, 2],
    0x257C: [1, 2, 0, 0], 0x257D: [0, 0, 1, 2], 0x257E: [2, 1, 0, 0], 0x257F: [0, 0, 2, 1],
  };

  const DASHED_BOX = {
    0x2504: { dir: 'h', count: 3, weight: 1 }, 0x2505: { dir: 'h', count: 3, weight: 2 },
    0x2506: { dir: 'v', count: 3, weight: 1 }, 0x2507: { dir: 'v', count: 3, weight: 2 },
    0x2508: { dir: 'h', count: 4, weight: 1 }, 0x2509: { dir: 'h', count: 4, weight: 2 },
    0x250A: { dir: 'v', count: 4, weight: 1 }, 0x250B: { dir: 'v', count: 4, weight: 2 },
    0x254C: { dir: 'h', count: 2, weight: 1 }, 0x254D: { dir: 'h', count: 2, weight: 2 },
    0x254E: { dir: 'v', count: 2, weight: 1 }, 0x254F: { dir: 'v', count: 2, weight: 2 },
  };

  function classifyBoxDrawing(code) {
    if (code < 0x2500 || code > 0x257F) return null;
    if (BOX_ARMS[code]) return { kind: 'arms', arms: BOX_ARMS[code] };
    if (DASHED_BOX[code]) return { kind: 'dashed', ...DASHED_BOX[code] };
    if (code >= 0x256D && code <= 0x2570) return { kind: 'arc', corner: code - 0x256D };
    if (code >= 0x2571 && code <= 0x2573) return { kind: 'diag', variant: code - 0x2571 };
    return null;
  }

  // Quadrant bitmasks (TL=1, TR=2, BL=4, BR=8) for U+2596..U+259F.
  const QUADRANTS = {
    0x2596: 4, 0x2597: 8, 0x2598: 1, 0x2599: 1 | 4 | 8, 0x259A: 1 | 8,
    0x259B: 1 | 2 | 4, 0x259C: 1 | 2 | 8, 0x259D: 2, 0x259E: 2 | 4, 0x259F: 2 | 4 | 8,
  };

  /**
   * Returns normalized [x, y, w, h, alpha] rectangles in [0..1] cell coordinates for block elements U+2580..U+259F.
   */
  function classifyBlockElement(code) {
    if (code < 0x2580 || code > 0x259F) return null;
    if (code === 0x2580) return [{ x: 0, y: 0, w: 1, h: 0.5, a: 1 }];
    if (code >= 0x2581 && code <= 0x2588) {
      const frac = (code - 0x2580) / 8;
      return [{ x: 0, y: 1 - frac, w: 1, h: frac, a: 1 }];
    }
    if (code >= 0x2589 && code <= 0x258F) {
      const frac = (0x2590 - code) / 8;
      return [{ x: 0, y: 0, w: frac, h: 1, a: 1 }];
    }
    if (code === 0x2590) return [{ x: 0.5, y: 0, w: 0.5, h: 1, a: 1 }];
    if (code === 0x2591) return [{ x: 0, y: 0, w: 1, h: 1, a: 0.25 }];
    if (code === 0x2592) return [{ x: 0, y: 0, w: 1, h: 1, a: 0.5 }];
    if (code === 0x2593) return [{ x: 0, y: 0, w: 1, h: 1, a: 0.75 }];
    if (code === 0x2594) return [{ x: 0, y: 0, w: 1, h: 0.125, a: 1 }];
    if (code === 0x2595) return [{ x: 0.875, y: 0, w: 0.125, h: 1, a: 1 }];
    const mask = QUADRANTS[code];
    if (mask) {
      const rects = [];
      if (mask & 1) rects.push({ x: 0, y: 0, w: 0.5, h: 0.5, a: 1 });
      if (mask & 2) rects.push({ x: 0.5, y: 0, w: 0.5, h: 0.5, a: 1 });
      if (mask & 4) rects.push({ x: 0, y: 0.5, w: 0.5, h: 0.5, a: 1 });
      if (mask & 8) rects.push({ x: 0.5, y: 0.5, w: 0.5, h: 0.5, a: 1 });
      return rects;
    }
    return null;
  }

  /**
   * Classify Unicode Braille Patterns (U+2800..U+28FF) into an 8-bit dot mask.
   */
  function classifyBraille(code) {
    if (code < 0x2800 || code > 0x28FF) return null;
    return code - 0x2800;
  }

  /**
   * Classify common Powerline prompt separators (U+E0B0..U+E0B3).
   */
  function classifyPowerline(code) {
    if (code === 0xE0B0) return { dir: 'right', filled: true };
    if (code === 0xE0B1) return { dir: 'right', filled: false };
    if (code === 0xE0B2) return { dir: 'left', filled: true };
    if (code === 0xE0B3) return { dir: 'left', filled: false };
    return null;
  }

  function isGeometricChar(code) {
    return (code >= 0x2500 && code <= 0x259F)
      || (code >= 0x2800 && code <= 0x28FF)
      || (code >= 0xE0B0 && code <= 0xE0B3);
  }

  // Horizontal repeatable geometric cells that can merge across adjacent columns into 1-2 fillRects.
  function isHorizontalBatchGeo(code) {
    return code === 0x2500 || code === 0x2501 || code === 0x2550
      || code === 0x2580 || code === 0x2584 || code === 0x2588;
  }

  // Standard ISO/IEC 10646 Braille dot coordinates: [bitMask, colIndex(0|1), rowIndex(0..3)]
  const BRAILLE_DOTS = [
    [0x01, 0, 0], [0x02, 0, 1], [0x04, 0, 2], [0x40, 0, 3],
    [0x08, 1, 0], [0x10, 1, 1], [0x20, 1, 2], [0x80, 1, 3],
  ];

  function drawHorizontalBatchGeo(ctx, code, x, y, spanW, h, singleCellW, color, dpr, baseAlpha = 1) {
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x0 = snap(x);
    const y0 = snap(y);
    const x1 = snap(x + spanW);
    const y1 = snap(y + h);
    const cw = x1 - x0;
    const ch = y1 - y0;
    const thin = Math.max(1, Math.round(dpr)) / dpr;
    const thick = Math.max(2, Math.round(2 * dpr)) / dpr;
    const cy = snap(y0 + ch / 2);

    ctx.fillStyle = color;
    if (ctx.globalAlpha !== baseAlpha) ctx.globalAlpha = baseAlpha;

    if (code === 0x2500) {
      ctx.fillRect(x0, snap(cy - thin / 2), cw, thin);
      return;
    }
    if (code === 0x2501) {
      ctx.fillRect(x0, snap(cy - thick / 2), cw, thick);
      return;
    }
    if (code === 0x2550) {
      const gap = Math.max(2 / dpr, Math.min(singleCellW * 0.28, ch * 0.18));
      ctx.fillRect(x0, snap(cy - gap - thin / 2), cw, thin);
      ctx.fillRect(x0, snap(cy + gap - thin / 2), cw, thin);
      return;
    }
    if (code === 0x2588) {
      ctx.fillRect(x0, y0, cw, ch);
      return;
    }
    if (code === 0x2580) {
      ctx.fillRect(x0, y0, cw, Math.max(thin, cy - y0));
      return;
    }
    if (code === 0x2584) {
      ctx.fillRect(x0, cy, cw, Math.max(thin, y1 - cy));
    }
  }

  /**
   * Draw pixel-snapped geometric glyph without ctx.save()/ctx.restore() overhead.
   * Restores globalAlpha back to baseAlpha if modified.
   */
  function drawGeometricCell(ctx, code, x, y, w, h, color, dpr, baseAlpha = 1) {
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x0 = snap(x);
    const y0 = snap(y);
    const x1 = snap(x + w);
    const y1 = snap(y + h);
    const cw = x1 - x0;
    const ch = y1 - y0;

    // 1. Braille patterns (U+2800..U+28FF): crisp uniform 2x4 dot matrix
    const braille = classifyBraille(code);
    if (braille !== null) {
      ctx.fillStyle = color;
      if (ctx.globalAlpha !== baseAlpha) ctx.globalAlpha = baseAlpha;
      if (braille === 0) return true;
      const px = 1 / dpr;
      const dot = Math.max(px, snap(Math.min(cw * 0.28, ch * 0.14)));
      const colX0 = snap(x0 + cw * 0.28 - dot / 2);
      const colX1 = snap(x0 + cw * 0.72 - dot / 2);
      const rowY = [
        snap(y0 + ch * 0.14 - dot / 2),
        snap(y0 + ch * 0.38 - dot / 2),
        snap(y0 + ch * 0.62 - dot / 2),
        snap(y0 + ch * 0.86 - dot / 2),
      ];
      for (let i = 0; i < 8; i += 1) {
        const entry = BRAILLE_DOTS[i];
        if (braille & entry[0]) {
          ctx.fillRect(entry[1] === 0 ? colX0 : colX1, rowY[entry[2]], dot, dot);
        }
      }
      return true;
    }

    // 2. Powerline prompt separators (U+E0B0..U+E0B3)
    const pl = classifyPowerline(code);
    if (pl) {
      const cy = snap(y0 + ch / 2);
      const thin = Math.max(1, Math.round(dpr)) / dpr;
      if (ctx.globalAlpha !== baseAlpha) ctx.globalAlpha = baseAlpha;
      ctx.beginPath();
      if (pl.dir === 'right') {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, cy);
        ctx.lineTo(x0, y1);
      } else {
        ctx.moveTo(x1, y0);
        ctx.lineTo(x0, cy);
        ctx.lineTo(x1, y1);
      }
      ctx.fillStyle = color;
      if (pl.filled) {
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = thin;
        ctx.stroke();
      }
      return true;
    }

    // 3. Block elements (U+2580..U+259F)
    const blocks = classifyBlockElement(code);
    if (blocks) {
      ctx.fillStyle = color;
      let alphaChanged = false;
      for (let i = 0; i < blocks.length; i += 1) {
        const r = blocks[i];
        const nextAlpha = baseAlpha * r.a;
        if (ctx.globalAlpha !== nextAlpha) {
          ctx.globalAlpha = nextAlpha;
          alphaChanged = true;
        }
        const bx0 = snap(x + r.x * w);
        const by0 = snap(y + r.y * h);
        const bx1 = snap(x + (r.x + r.w) * w);
        const by1 = snap(y + (r.y + r.h) * h);
        ctx.fillRect(bx0, by0, Math.max(1 / dpr, bx1 - bx0), Math.max(1 / dpr, by1 - by0));
      }
      if (alphaChanged) ctx.globalAlpha = baseAlpha;
      return true;
    }

    // 4. Box drawing (U+2500..U+257F)
    const box = classifyBoxDrawing(code);
    if (!box) return false;

    const thin = Math.max(1, Math.round(dpr)) / dpr;
    const thick = Math.max(2, Math.round(2 * dpr)) / dpr;
    const cx = snap(x0 + cw / 2);
    const cy = snap(y0 + ch / 2);
    const gap = Math.max(2 / dpr, Math.min(cw * 0.28, ch * 0.18));

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (ctx.globalAlpha !== baseAlpha) ctx.globalAlpha = baseAlpha;

    if (box.kind === 'arms') {
      const [left, right, up, down] = box.arms;
      const gx = gap;
      const gy = gap;
      const hOverlap = Math.max(up, down) === 2 ? thick / 2 : thin / 2;
      const vOverlap = Math.max(left, right) === 2 ? thick / 2 : thin / 2;

      if (left) {
        if (left === 3) {
          const endT = snap(up === 3 ? cx - gx + thin / 2 : (right ? cx : cx + (down === 3 ? gx + thin / 2 : hOverlap)));
          const endB = snap(down === 3 ? cx - gx + thin / 2 : (right ? cx : cx + (up === 3 ? gx + thin / 2 : hOverlap)));
          ctx.fillRect(x0, snap(cy - gy - thin / 2), endT - x0, thin);
          ctx.fillRect(x0, snap(cy + gy - thin / 2), endB - x0, thin);
        } else {
          const t = left === 2 ? thick : thin;
          ctx.fillRect(x0, snap(cy - t / 2), snap(cx + hOverlap) - x0, t);
        }
      }
      if (right) {
        if (right === 3) {
          const startT = snap(up === 3 ? cx + gx - thin / 2 : (left ? cx : cx - (down === 3 ? gx + thin / 2 : hOverlap)));
          const startB = snap(down === 3 ? cx + gx - thin / 2 : (left ? cx : cx - (up === 3 ? gx + thin / 2 : hOverlap)));
          ctx.fillRect(startT, snap(cy - gy - thin / 2), x1 - startT, thin);
          ctx.fillRect(startB, snap(cy + gy - thin / 2), x1 - startB, thin);
        } else {
          const t = right === 2 ? thick : thin;
          const sx = snap(cx - hOverlap);
          ctx.fillRect(sx, snap(cy - t / 2), x1 - sx, t);
        }
      }
      if (up) {
        if (up === 3) {
          const endL = snap(left === 3 ? cy - gy + thin / 2 : (down ? cy : cy + (right === 3 ? gy + thin / 2 : vOverlap)));
          const endR = snap(right === 3 ? cy - gy + thin / 2 : (down ? cy : cy + (left === 3 ? gy + thin / 2 : vOverlap)));
          ctx.fillRect(snap(cx - gx - thin / 2), y0, thin, endL - y0);
          ctx.fillRect(snap(cx + gx - thin / 2), y0, thin, endR - y0);
        } else {
          const t = up === 2 ? thick : thin;
          ctx.fillRect(snap(cx - t / 2), y0, t, snap(cy + vOverlap) - y0);
        }
      }
      if (down) {
        if (down === 3) {
          const startL = snap(left === 3 ? cy + gy - thin / 2 : (up ? cy : cy - (right === 3 ? gy + thin / 2 : vOverlap)));
          const startR = snap(right === 3 ? cy + gy - thin / 2 : (up ? cy : cy - (left === 3 ? gy + thin / 2 : vOverlap)));
          ctx.fillRect(snap(cx - gx - thin / 2), startL, thin, y1 - startL);
          ctx.fillRect(snap(cx + gx - thin / 2), startR, thin, y1 - startR);
        } else {
          const t = down === 2 ? thick : thin;
          const sy = snap(cy - vOverlap);
          ctx.fillRect(snap(cx - t / 2), sy, t, y1 - sy);
        }
      }
      return true;
    }

    if (box.kind === 'dashed') {
      const t = box.weight === 2 ? thick : thin;
      if (box.dir === 'h') {
        const seg = cw / box.count;
        const barW = Math.max(thin, snap(seg * 0.65));
        const top = snap(cy - t / 2);
        for (let i = 0; i < box.count; i += 1) {
          ctx.fillRect(snap(x0 + i * seg), top, barW, t);
        }
      } else {
        const seg = ch / box.count;
        const barH = Math.max(thin, snap(seg * 0.65));
        const left = snap(cx - t / 2);
        for (let i = 0; i < box.count; i += 1) {
          ctx.fillRect(left, snap(y0 + i * seg), t, barH);
        }
      }
      return true;
    }

    if (box.kind === 'arc') {
      // Align arc stroke centerline with the exact center of adjacent fillRect arms (zero 0.5px step/blur at 1x & 2x DPR).
      const scx = snap(cx - thin / 2) + thin / 2;
      const scy = snap(cy - thin / 2) + thin / 2;
      const r = Math.min(cw / 2, ch / 2);
      ctx.lineWidth = thin;
      ctx.beginPath();
      if (box.corner === 0) { // ╭ right + down
        ctx.moveTo(x1, scy);
        ctx.arcTo(scx, scy, scx, y1, r);
        ctx.lineTo(scx, y1);
      } else if (box.corner === 1) { // ╮ left + down
        ctx.moveTo(x0, scy);
        ctx.arcTo(scx, scy, scx, y1, r);
        ctx.lineTo(scx, y1);
      } else if (box.corner === 2) { // ╯ left + up
        ctx.moveTo(x0, scy);
        ctx.arcTo(scx, scy, scx, y0, r);
        ctx.lineTo(scx, y0);
      } else { // ╰ right + up
        ctx.moveTo(x1, scy);
        ctx.arcTo(scx, scy, scx, y0, r);
        ctx.lineTo(scx, y0);
      }
      ctx.stroke();
      return true;
    }

    if (box.kind === 'diag') {
      ctx.lineWidth = thin;
      ctx.beginPath();
      if (box.variant === 0 || box.variant === 2) {
        ctx.moveTo(x1, y0);
        ctx.lineTo(x0, y1);
      }
      if (box.variant === 1 || box.variant === 2) {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
      return true;
    }

    return false;
  }

  /**
   * Draw underline in single, double, curly, dotted, or dashed style.
   * Avoids save/restore for the common single/double paths.
   */
  function drawUnderline(ctx, style, x, y, width, color, dpr = 1) {
    const px = Math.max(1, Math.round(dpr)) / dpr;
    const py = Math.round(y * dpr) / dpr;
    if (style === 'single' || !style) {
      ctx.fillStyle = color;
      ctx.fillRect(x, py, width, px);
      return;
    }
    if (style === 'double') {
      ctx.fillStyle = color;
      ctx.fillRect(x, py, width, px);
      ctx.fillRect(x, py + 2 * px, width, px);
      return;
    }
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = px;
    if (style === 'curly') {
      const amp = 1.5;
      const step = 3;
      ctx.beginPath();
      ctx.moveTo(x, py + amp);
      for (let cx = x; cx < x + width; cx += step) {
        const dir = Math.floor((cx - x) / step) % 2 === 0 ? -amp : amp;
        ctx.quadraticCurveTo(cx + step / 2, py + amp + dir, Math.min(x + width, cx + step), py + amp);
      }
      ctx.stroke();
    } else if (style === 'dotted') {
      ctx.setLineDash([px, 2 * px]);
      ctx.beginPath();
      ctx.moveTo(x, py + px / 2);
      ctx.lineTo(x + width, py + px / 2);
      ctx.stroke();
    } else if (style === 'dashed') {
      ctx.setLineDash([4 * px, 2 * px]);
      ctx.beginPath();
      ctx.moveTo(x, py + px / 2);
      ctx.lineTo(x + width, py + px / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Attach a custom Canvas overlay renderer to an xterm.js instance using ONLY public APIs.
   * Section 8.2 contract: createTerminalRenderer({ terminal, host, theme, locale }) -> { setTheme, setFocused, setLocale, refresh, dispose }
   */
  function createTerminalRenderer({ terminal, host, theme: initialTheme, locale: initialLocale = 'zh', preferCanvas2D = false }) {
    let theme = initialTheme || {
      dark: true,
      background: '#151517',
      foreground: '#f1f3f7',
      cursor: '#f1f3f7',
      selectionBackground: 'rgba(127, 167, 247, 0.28)',
      ansi: DEFAULT_ANSI_DARK,
      fontSize: 13,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      lineHeight: 1.35,
    };
    let locale = initialLocale === 'en' ? 'en' : 'zh';
    let focused = typeof document !== 'undefined' && host.contains(document.activeElement);
    let disposed = false;
    let cursorVisible = true;
    let cursorStyle = terminal.options?.cursorStyle || 'block';
    let lastCursorRow = -1;
    let dirtyAll = true;
    let scrollDirty = false;
    let scrollUiDirty = true;
    let bufferMutated = true;
    let sizeDirty = true;
    let layoutValid = false;
    let hostVisible = typeof document === 'undefined' || !document.hidden;
    const dirtyRows = new Set();
    let rafId = 0;
    let lastPaintedViewportY = -1;
    let lastPaintedBaseY = -1;
    let lastBufferType = '';
    let lastSelRange = null; // { startY, endY }
    let unreadLines = 0;

    // Precomputed zero-allocation color & contrast tables
    const colorOverrides = { foreground: null, background: null, cursor: null, palette: new Map() };
    const colorTables = createColorTables();

    // Font & baseline measurement cache (tiny dedicated 1x1 2D canvas, independent of WebGL2/2D backend)
    const metricsCanvas = document.createElement('canvas');
    metricsCanvas.width = 1;
    metricsCanvas.height = 1;
    const metricsCtx = metricsCanvas.getContext('2d');
    const fontCache = {
      key: '',
      atlasFontKey: '',
      fonts: ['', '', '', ''],
      maxBatchCols: [1, 1, 1, 1],
      baselineOffset: 12,
    };

    let hoveredLink = null; // { bufY, startCol, endCol, url }
    let metaHeld = false;
    let scrollRevealTimer = null;
    let stopThumbDrag = null;
    let cachedTrackH = 0;
    let lastThumbTop = 0;
    let lastThumbH = -1;

    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');

    function rebuildColorTables() {
      colorTables.rebuild(theme, colorOverrides);
      backend?.markUniformsDirty?.();
      backend?.invalidateHashes?.();
    }

    // Inject scoped styles hiding xterm's DOM text/selection cleanly without Blink layout/style thrashing,
    // while keeping IME composition view (.composition-view inside .xterm-helpers) visible on top.
    host.classList.add('dacw-custom-renderer');
    host.classList.toggle('is-term-dark', Boolean(theme.dark));
    const styleEl = document.createElement('style');
    styleEl.textContent = `
.dacw-custom-renderer { position: relative; }
.dacw-custom-renderer.is-link-hover .xterm-screen { cursor: pointer !important; }
.dacw-custom-renderer .xterm { height: 100%; }
.dacw-custom-renderer .xterm-rows,
.dacw-custom-renderer .xterm-selection { display: none !important; contain: strict !important; }
.dacw-custom-renderer .xterm-viewport { background: transparent !important; scrollbar-width: none !important; }
.dacw-custom-renderer .xterm-viewport::-webkit-scrollbar { width: 0 !important; height: 0 !important; display: none !important; }
.dacw-custom-renderer .xterm-scrollable-element > .scrollbar { display: none !important; }
.dacw-custom-renderer .xterm-scrollable-element > .shadow { display: none !important; }
.dacw-custom-renderer .composition-view.active {
  z-index: 6 !important; padding: 0 2px; border-bottom: 1.5px solid currentColor;
}
.dacw-term-canvas {
  position: absolute; top: 0; left: 0; pointer-events: none; z-index: 3; display: block;
  contain: strict;
}
.dacw-scrollbar {
  position: absolute; top: 4px; right: 2px; bottom: 4px; width: 6px; z-index: 7;
  opacity: 0; transition: opacity 120ms ease; border-radius: 3px; contain: strict;
}
.dacw-custom-renderer:hover .dacw-scrollbar.has-scroll,
.dacw-scrollbar.is-active.has-scroll { opacity: 1; }
.dacw-scrollbar-thumb {
  position: absolute; top: 0; left: 0; width: 6px; border-radius: 3px; cursor: pointer;
  background: rgba(36, 41, 47, 0.24); min-height: 24px; transition: background-color 120ms ease;
  will-change: transform;
}
.dacw-scrollbar-thumb:hover { background: rgba(36, 41, 47, 0.44); }
.dacw-custom-renderer.is-term-dark .dacw-scrollbar-thumb { background: rgba(201, 206, 216, 0.28); }
.dacw-custom-renderer.is-term-dark .dacw-scrollbar-thumb:hover { background: rgba(201, 206, 216, 0.50); }
.dacw-jump-bottom {
  position: absolute; right: 16px; bottom: 12px; z-index: 8; display: none;
  appearance: none; border: 1px solid rgba(36, 41, 47, 0.16);
  background: rgba(255, 255, 255, 0.94); color: #24292f;
  height: 28px; padding: 0 12px; border-radius: 6px; font-size: 12px; font-weight: 500;
  font-variant-numeric: tabular-nums; cursor: pointer; white-space: nowrap; contain: layout style;
  font-family: var(--dsw-font-family, system-ui, sans-serif);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dacw-jump-bottom:hover { background: #f3f4f6; border-color: rgba(36, 41, 47, 0.26); }
.dacw-custom-renderer.is-term-dark .dacw-jump-bottom {
  background: rgba(30, 32, 36, 0.94); color: #f1f3f7; border-color: rgba(241, 243, 247, 0.16);
}
.dacw-custom-renderer.is-term-dark .dacw-jump-bottom:hover {
  background: #282b31; border-color: rgba(241, 243, 247, 0.28);
}
.dacw-jump-bottom.is-visible { display: inline-flex; align-items: center; gap: 4px; }
`;
    host.appendChild(styleEl);

    const screenTarget = host.querySelector('.xterm-screen') || host;
    screenTarget.style.position = 'relative';

    function makeCanvasEl() {
      const el = document.createElement('canvas');
      el.className = 'dacw-term-canvas';
      el.setAttribute('aria-hidden', 'true');
      return el;
    }

    let canvas = makeCanvasEl();
    screenTarget.appendChild(canvas);
    let backend = null;

    function mountCanvas2DFallback() {
      const prev = backend;
      backend = null;
      prev?.dispose?.();
      const nextCanvas = makeCanvasEl();
      canvas.replaceWith(nextCanvas);
      canvas = nextCanvas;
      backend = canvas2dBackendMod.createCanvas2DBackend({
        canvas,
        colorUtils,
        canBatchAsciiCell,
        isGeometricChar,
        isHorizontalBatchGeo,
        drawGeometricCell,
        drawHorizontalBatchGeo,
        drawUnderline,
        computeSelectionColsForRow,
      });
      sizeDirty = true;
      dirtyAll = true;
      lastPaintedViewportY = -1;
      lastPaintedBaseY = -1;
    }

    if (!preferCanvas2D && webglBackendMod && glyphAtlasMod) {
      backend = webglBackendMod.createWebGLBackend({
        canvas,
        colorUtils,
        glyphAtlasMod,
        drawGeometricCell,
        isGeometricChar,
        onContextLost() {
          if (disposed) return;
          mountCanvas2DFallback();
          schedulePaint();
        },
      });
    }
    if (!backend) mountCanvas2DFallback();

    rebuildColorTables();

    const scrollbar = document.createElement('div');
    scrollbar.className = 'dacw-scrollbar';
    const thumb = document.createElement('div');
    thumb.className = 'dacw-scrollbar-thumb';
    scrollbar.appendChild(thumb);
    host.appendChild(scrollbar);

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'dacw-jump-bottom';
    jumpBtn.textContent = formatJumpBottomLabel(locale, 0);
    jumpBtn.addEventListener('click', () => {
      unreadLines = 0;
      terminal.scrollToBottom();
      terminal.focus();
    });
    host.appendChild(jumpBtn);

    let layout = computeCellLayout(1, 1, terminal.cols, terminal.rows, window.devicePixelRatio || 1);
    const reusableCell = terminal.buffer.active.getNullCell();

    function syncFontCache(fontFamily, fontSize) {
      const key = `${fontFamily}|${fontSize}|${layout.cellW.toFixed(3)}|${layout.cellH.toFixed(3)}|${layout.dpr}`;
      if (fontCache.key === key) return;
      fontCache.key = key;
      fontCache.atlasFontKey = `${fontFamily}|${fontSize}|${layout.dpr}`;
      fontCache.fonts[0] = `${fontSize}px ${fontFamily}`;
      fontCache.fonts[1] = `700 ${fontSize}px ${fontFamily}`;
      fontCache.fonts[2] = `italic ${fontSize}px ${fontFamily}`;
      fontCache.fonts[3] = `italic 700 ${fontSize}px ${fontFamily}`;

      if (metricsCtx) {
        metricsCtx.font = fontCache.fonts[0];
        const sampleMetrics = metricsCtx.measureText('Mg');
        fontCache.baselineOffset = computeFontBaseline(layout.cellH, fontSize, layout.dpr, sampleMetrics);
        for (let i = 0; i < 4; i += 1) {
          metricsCtx.font = fontCache.fonts[i];
          const avgW = metricsCtx.measureText('MMMMMMMMMM').width / 10;
          fontCache.maxBatchCols[i] = computeMaxBatchCols(avgW, layout.cellW, layout.dpr);
        }
      } else {
        fontCache.baselineOffset = computeFontBaseline(layout.cellH, fontSize, layout.dpr, null);
        fontCache.maxBatchCols.fill(1);
      }
      backend?.invalidateHashes?.();
    }

    function syncCanvasSize() {
      if (!sizeDirty && layoutValid && layout.cols === terminal.cols && layout.rows === terminal.rows) {
        return true;
      }
      sizeDirty = false;
      const rect = screenTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        layoutValid = false;
        return false;
      }
      cachedTrackH = Math.max(1, rect.height - 8);
      const dpr = window.devicePixelRatio || 1;
      const next = computeCellLayout(rect.width, rect.height, terminal.cols, terminal.rows, dpr);
      const changed = !layoutValid || next.width !== layout.width || next.height !== layout.height
        || next.pixelWidth !== layout.pixelWidth
        || next.pixelHeight !== layout.pixelHeight
        || next.cols !== layout.cols
        || next.rows !== layout.rows
        || next.dpr !== layout.dpr;
      layout = next;
      layoutValid = true;
      if (changed || canvas.width !== next.pixelWidth || canvas.height !== next.pixelHeight) {
        canvas.width = next.pixelWidth;
        canvas.height = next.pixelHeight;
        // Align CSS size to pixelSize/dpr for exact 1:1 physical pixel mapping on fractional DPR (1.25/1.5/1.75).
        canvas.style.width = `${next.pixelWidth / next.dpr}px`;
        canvas.style.height = `${next.pixelHeight / next.dpr}px`;
        backend?.ensureCapacity?.(next.cols, next.rows);
        backend?.markUniformsDirty?.();
        backend?.invalidateHashes?.();
        dirtyAll = true;
        lastPaintedViewportY = -1;
        lastPaintedBaseY = -1;
      }
      return true;
    }

    function dirtyBufRow(bufY) {
      const row = bufY - terminal.buffer.active.viewportY;
      if (row >= 0 && row < layout.rows) dirtyRows.add(row);
    }

    let lastScrollState = '';
    function updateScrollbarUi() {
      scrollUiDirty = false;
      const buf = terminal.buffer.active;
      const baseY = buf.baseY;
      const viewportY = buf.viewportY;
      const hasScroll = baseY > 0;
      const scrolledUp = hasScroll && viewportY < baseY;
      if (!scrolledUp) unreadLines = 0;

      const state = `${baseY}|${viewportY}|${terminal.rows}|${cachedTrackH}|${unreadLines}|${locale}`;
      if (state === lastScrollState) return;
      lastScrollState = state;
      scrollbar.classList.toggle('has-scroll', hasScroll);
      jumpBtn.classList.toggle('is-visible', scrolledUp);
      if (scrolledUp) {
        const nextLabel = formatJumpBottomLabel(locale, unreadLines);
        if (jumpBtn.textContent !== nextLabel) jumpBtn.textContent = nextLabel;
      }
      if (!hasScroll) return;
      const trackH = cachedTrackH || layout.height;
      const totalLines = baseY + terminal.rows;
      const thumbH = Math.max(24, Math.round((terminal.rows / totalLines) * trackH));
      const maxTop = Math.max(0, trackH - thumbH);
      const thumbTop = Math.round((viewportY / baseY) * maxTop);
      if (thumbH !== lastThumbH) {
        thumb.style.height = `${thumbH}px`;
        lastThumbH = thumbH;
      }
      if (thumbTop !== lastThumbTop) {
        thumb.style.transform = `translate3d(0, ${thumbTop}px, 0)`;
        lastThumbTop = thumbTop;
      }
    }

    function revealScrollbarBriefly() {
      scrollbar.classList.add('is-active');
      clearTimeout(scrollRevealTimer);
      scrollRevealTimer = setTimeout(() => scrollbar.classList.remove('is-active'), 900);
    }

    // Drag-to-scroll on custom 6px thumb.
    function onThumbPointerDown(event) {
      event.preventDefault();
      event.stopPropagation();
      stopThumbDrag?.();
      const startY = event.clientY;
      const startTop = lastThumbTop;
      const trackH = cachedTrackH || scrollbar.clientHeight || layout.height;
      const thumbH = lastThumbH > 0 ? lastThumbH : (thumb.clientHeight || 24);
      const maxTop = Math.max(1, trackH - thumbH);
      scrollbar.classList.add('is-active');
      const onMove = (e) => {
        const nextTop = Math.max(0, Math.min(maxTop, startTop + (e.clientY - startY)));
        const baseY = terminal.buffer.active.baseY;
        if (baseY > 0) terminal.scrollToLine(Math.round((nextTop / maxTop) * baseY));
      };
      const onUp = () => {
        stopThumbDrag?.();
        revealScrollbarBriefly();
      };
      stopThumbDrag = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        stopThumbDrag = null;
      };
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }
    thumb.addEventListener('pointerdown', onThumbPointerDown);

    const cursorInfo = { visible: true, bufY: 0, col: 0, endCol: 1, modeCode: 1 };
    let lastCursorBufY = -1;
    let lastCursorCol = -1;
    let lastCursorMode = -1;
    let lastHoverKey = '';
    let lastSelKey = '';

    function fillCursorInfo(buf) {
      const bufY = buf.baseY + buf.cursorY;
      const col = Math.min(layout.cols - 1, Math.max(0, buf.cursorX));
      let endCol = col + 1;
      if (cursorVisible && bufY >= buf.viewportY && bufY < buf.viewportY + layout.rows) {
        const line = buf.getLine(bufY);
        const cell = line?.getCell(col, reusableCell);
        if (cell?.getWidth() === 2) endCol = Math.min(layout.cols, col + 2);
      }
      cursorInfo.visible = cursorVisible;
      cursorInfo.bufY = bufY;
      cursorInfo.col = col;
      cursorInfo.endCol = endCol;
      cursorInfo.modeCode = !cursorVisible ? 0 : (!focused ? 4 : (cursorStyle === 'bar' ? 2 : (cursorStyle === 'underline' ? 3 : 1)));
      return cursorInfo;
    }

    let forceClear2D = true;

    function isRenderable() {
      return !disposed && hostVisible && (typeof document === 'undefined' || !document.hidden);
    }

    function paintNow() {
      rafId = 0;
      if (!isRenderable() || !backend) return;
      if (terminal.modes.synchronizedOutputMode) return;

      const hasCanvasWork = dirtyAll || dirtyRows.size > 0 || scrollDirty || sizeDirty || forceClear2D;
      if (!hasCanvasWork) {
        if (scrollUiDirty) updateScrollbarUi();
        return;
      }

      const prevWidth = layout.pixelWidth;
      const prevHeight = layout.pixelHeight;
      if (!syncCanvasSize()) return;
      const resized = prevWidth !== layout.pixelWidth || prevHeight !== layout.pixelHeight;

      const buf = terminal.buffer.active;
      const fontFamily = theme.fontFamily || terminal.options?.fontFamily || 'monospace';
      const fontSize = theme.fontSize || terminal.options?.fontSize || 13;
      syncFontCache(fontFamily, fontSize);

      let forceFullRepack = resized || forceClear2D;
      if (backend.kind === 'webgl2') {
        if (backend.syncAtlas(layout, fontCache)) forceFullRepack = true;
      }

      const sel = terminal.getSelectionPosition();
      const selKey = sel ? `${sel.start.x},${sel.start.y},${sel.end.x},${sel.end.y}` : '';
      const hoverKey = metaHeld && hoveredLink ? `${hoveredLink.bufY},${hoveredLink.startCol},${hoveredLink.endCol}` : '';
      const delta = lastPaintedViewportY >= 0 ? buf.viewportY - lastPaintedViewportY : 0;
      const sameBuffer = lastBufferType === buf.type && lastPaintedBaseY === buf.baseY;
      const curInfo = fillCursorInfo(buf);

      // Zero-cost skip when refresh() or redundant event fires with zero state/buffer mutations.
      if (!forceFullRepack && !bufferMutated && delta === 0 && sameBuffer && lastPaintedViewportY >= 0
        && selKey === lastSelKey && hoverKey === lastHoverKey
        && curInfo.bufY === lastCursorBufY && curInfo.col === lastCursorCol && curInfo.modeCode === lastCursorMode) {
        dirtyAll = false;
        dirtyRows.clear();
        scrollDirty = false;
        if (scrollUiDirty) updateScrollbarUi();
        return;
      }

      // Pure scrollback shift fast-path: when buffer was NOT mutated and only viewportY shifted,
      // shift existing rows (O(1) GPU ring offset in WebGL2 / drawImage in Canvas2D) and scan ONLY |delta| rows.
      if (!forceFullRepack && scrollDirty && !bufferMutated && sameBuffer && delta !== 0) {
        const canShift = Math.abs(delta) < Math.floor(layout.rows * 0.75)
          && !sel && !lastSelRange && !hoveredLink;
        if (canShift && backend.shiftRows(delta, layout)) {
          dirtyAll = false;
          dirtyRows.clear();
          if (delta > 0) {
            for (let r = layout.rows - delta; r < layout.rows; r += 1) dirtyRows.add(r);
          } else {
            for (let r = 0; r < -delta; r += 1) dirtyRows.add(r);
          }
          if (lastCursorRow >= 0) {
            const shiftedOld = lastCursorRow - delta;
            if (shiftedOld >= 0 && shiftedOld < layout.rows) dirtyRows.add(shiftedOld);
          }
          dirtyBufRow(buf.baseY + buf.cursorY);
        } else {
          dirtyAll = true;
          if (backend.kind === '2d') forceClear2D = true;
        }
      } else if (!forceFullRepack && backend.kind === 'webgl2' && lastPaintedViewportY >= 0
        && lastBufferType === buf.type && lastPaintedBaseY >= 0 && buf.baseY > lastPaintedBaseY
        && delta > 0 && delta < layout.rows) {
        // Streaming output fast-path: rotate GPU ring buffer by scroll delta BEFORE diff-packing.
        // Unchanged scrolled-up rows hit byte-for-byte cache equality in cellData and skip VBO upload.
        backend.shiftRows(delta, layout);
        dirtyAll = true;
      } else if (!forceFullRepack && (delta !== 0 || !sameBuffer) && lastPaintedViewportY >= 0) {
        dirtyAll = true;
        if (backend.kind === '2d' && (delta !== 0 || lastBufferType !== buf.type)) forceClear2D = true;
      }

      if (forceFullRepack) dirtyAll = true;

      if (backend.kind === 'webgl2') {
        const cellPxW = layout.cellW * layout.dpr;
        // Clear didReset set by syncAtlas() so we only repack if the atlas grows/wraps mid-frame.
        backend.atlas.didReset = false;
        if (dirtyAll) {
          for (let row = 0; row < layout.rows; row += 1) {
            backend.packRow(buf, row, sel, hoveredLink, metaHeld, curInfo, colorTables, reusableCell, cellPxW);
          }
        } else {
          for (const row of dirtyRows) {
            if (row >= 0 && row < layout.rows) {
              backend.packRow(buf, row, sel, hoveredLink, metaHeld, curInfo, colorTables, reusableCell, cellPxW);
            }
          }
        }
        // If glyph atlas grew (1024 -> 2048) or wrapped mid-frame, re-pack active viewport once into fresh atlas.
        if (backend.atlas.didReset) {
          backend.atlas.didReset = false;
          for (let row = 0; row < layout.rows; row += 1) {
            backend.packRow(buf, row, sel, hoveredLink, metaHeld, curInfo, colorTables, reusableCell, cellPxW);
          }
          backend.markAllDirty();
        }
        backend.commit(layout, fontCache, colorTables, forceFullRepack);
      } else {
        const doFullClear = forceClear2D;
        if (doFullClear) backend.invalidateHashes();
        const paintState = backend.beginFrame(layout, colorTables, doFullClear);
        if (dirtyAll || doFullClear) {
          for (let row = 0; row < layout.rows; row += 1) {
            backend.paintRow(buf, row, sel, hoveredLink, metaHeld, curInfo, layout, fontCache, colorTables, theme, doFullClear, paintState, reusableCell);
          }
        } else {
          for (const row of dirtyRows) {
            if (row >= 0 && row < layout.rows) {
              backend.paintRow(buf, row, sel, hoveredLink, metaHeld, curInfo, layout, fontCache, colorTables, theme, false, paintState, reusableCell);
            }
          }
        }
      }

      lastCursorRow = (curInfo.visible && curInfo.bufY >= buf.viewportY && curInfo.bufY < buf.viewportY + layout.rows)
        ? (curInfo.bufY - buf.viewportY) : -1;
      lastCursorBufY = curInfo.bufY;
      lastCursorCol = curInfo.col;
      lastCursorMode = curInfo.modeCode;
      lastSelKey = selKey;
      lastHoverKey = hoverKey;
      lastPaintedViewportY = buf.viewportY;
      lastPaintedBaseY = buf.baseY;
      lastBufferType = buf.type;
      lastSelRange = sel ? { startY: sel.start.y, endY: sel.end.y } : null;
      dirtyAll = false;
      forceClear2D = false;
      bufferMutated = false;
      dirtyRows.clear();
      updateScrollbarUi();
      if (scrollDirty) revealScrollbarBriefly();
      scrollDirty = false;
    }

    function schedulePaint() {
      if (!isRenderable() || rafId) return;
      rafId = requestAnimationFrame(paintNow);
    }

    function dirtyCursor() {
      const buf = terminal.buffer.active;
      dirtyBufRow(buf.baseY + buf.cursorY);
    }

    function reset() {
      cursorVisible = true;
      cursorStyle = terminal.options?.cursorStyle || 'block';
      lastCursorRow = -1;
      lastSelRange = null;
      lastPaintedViewportY = -1;
      lastPaintedBaseY = -1;
      unreadLines = 0;
      hoveredLink = null;
      updateLinkCursor();
      colorOverrides.palette.clear();
      colorOverrides.foreground = colorOverrides.background = colorOverrides.cursor = null;
      rebuildColorTables();
      dirtyAll = true;
      forceClear2D = true;
      bufferMutated = true;
      scrollUiDirty = true;
      schedulePaint();
    }

    function updateLinkCursor() {
      host.classList.toggle('is-link-hover', Boolean(metaHeld && hoveredLink));
    }

    // Track xterm events using public APIs only.
    const disposers = [
      terminal.onWriteParsed(() => {
        bufferMutated = true;
        scrollUiDirty = true;
      }),
      ...(terminal.buffer?.onBufferChange ? [terminal.buffer.onBufferChange(() => {
        bufferMutated = true;
        dirtyAll = true;
        forceClear2D = true;
        scrollUiDirty = true;
        schedulePaint();
      })] : []),
      terminal.onRender(({ start, end }) => {
        if (start === 0 && end >= layout.rows - 1) {
          dirtyAll = true;
        } else if (!dirtyAll) {
          for (let r = start; r <= end; r += 1) dirtyRows.add(r);
        }
        scrollUiDirty = true;
        if (!isRenderable()) return;
        // xterm 6 already batches onRender inside rAF. Paint synchronously in the same frame
        // so echo latency drops by a full 16.6ms vsync interval.
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        paintNow();
      }),
      terminal.onLineFeed(() => {
        const buf = terminal.buffer.active;
        if (buf.viewportY < buf.baseY) {
          unreadLines += 1;
          scrollUiDirty = true;
          schedulePaint();
        }
      }),
      terminal.onScroll(() => {
        scrollDirty = true;
        scrollUiDirty = true;
        schedulePaint();
      }),
      terminal.onSelectionChange(() => {
        const buf = terminal.buffer.active;
        const sel = terminal.getSelectionPosition();
        const markRange = (range) => {
          if (!range) return;
          const startRow = Math.max(0, range.startY - buf.viewportY);
          const endRow = Math.min(layout.rows - 1, range.endY - buf.viewportY);
          for (let r = startRow; r <= endRow; r += 1) dirtyRows.add(r);
        };
        if (lastSelRange) markRange(lastSelRange);
        if (sel) markRange({ startY: sel.start.y, endY: sel.end.y });
        if (!lastSelRange && !sel) dirtyAll = true;
        schedulePaint();
      }),
      terminal.onCursorMove(() => {
        if (lastCursorRow >= 0) dirtyRows.add(lastCursorRow);
        dirtyCursor();
        queueMicrotask(schedulePaint);
      }),
      terminal.onResize(() => {
        sizeDirty = true;
        dirtyAll = true;
        forceClear2D = true;
        bufferMutated = true;
        lastPaintedViewportY = -1;
        scrollUiDirty = true;
        schedulePaint();
      }),
      terminal.parser.registerEscHandler({ final: 'c' }, () => {
        reset();
        return false;
      }),
      // Track DECTCEM cursor visibility (?25h / ?25l) without consuming.
      terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
        if (params.includes(25)) {
          cursorVisible = true;
          dirtyCursor();
          schedulePaint();
        }
        return false;
      }),
      terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
        if (params.includes(25)) {
          cursorVisible = false;
          dirtyCursor();
          schedulePaint();
        }
        return false;
      }),
      // Track DECSCUSR cursor shape (CSI Ps SP q) without consuming.
      terminal.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, (params) => {
        const p = Number(params[0] ?? 0);
        if (p === 0 || p === 1 || p === 2) cursorStyle = 'block';
        else if (p === 3 || p === 4) cursorStyle = 'underline';
        else if (p === 5 || p === 6) cursorStyle = 'bar';
        dirtyCursor();
        schedulePaint();
        return false;
      }),
      // Track dynamic OSC 4/10/11/12 color changes & OSC 104/110/111/112 resets (Section 7.3).
      terminal.parser.registerOscHandler(4, (data) => {
        if (data === '?' || data.endsWith(';?')) return false;
        const parts = data.split(';');
        let changed = false;
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const idx = Number(parts[i]);
          const parsed = parseOscColorValue(parts[i + 1]);
          if (Number.isInteger(idx) && idx >= 0 && idx < 256 && parsed) {
            colorOverrides.palette.set(idx, parsed);
            changed = true;
          }
        }
        if (changed) {
          rebuildColorTables();
          dirtyAll = true;
          forceClear2D = true;
          schedulePaint();
        }
        return false;
      }),
      terminal.parser.registerOscHandler(104, (data) => {
        if (!data) {
          colorOverrides.palette.clear();
        } else {
          for (const part of data.split(';')) {
            const idx = Number(part);
            if (Number.isInteger(idx)) colorOverrides.palette.delete(idx);
          }
        }
        rebuildColorTables();
        dirtyAll = true;
        forceClear2D = true;
        schedulePaint();
        return false;
      }),
      ...[[10, 'foreground', 110], [11, 'background', 111], [12, 'cursor', 112]].flatMap(([setOsc, key, resetOsc]) => [
        terminal.parser.registerOscHandler(setOsc, (data) => {
          if (data === '?') return false;
          const parsed = parseOscColorValue(data);
          if (parsed) {
            colorOverrides[key] = parsed;
            rebuildColorTables();
            dirtyAll = true;
            forceClear2D = true;
            schedulePaint();
          }
          return false;
        }),
        terminal.parser.registerOscHandler(resetOsc, () => {
          colorOverrides[key] = null;
          rebuildColorTables();
          dirtyAll = true;
          forceClear2D = true;
          schedulePaint();
          return false;
        }),
      ]),
      // Register http/https link provider (Cmd/Ctrl hover underline + click open, Section 8.3).
      terminal.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          const bufY = bufferLineNumber - 1;
          const line = terminal.buffer.active.getLine(bufY);
          if (!line) return callback(undefined);
          const found = findHttpLinksInBufferLine(line, reusableCell);
          if (found.length === 0) return callback(undefined);
          callback(found.map((item) => ({
            range: {
              start: { x: item.start + 1, y: bufferLineNumber },
              end: { x: item.end, y: bufferLineNumber },
            },
            text: item.url,
            decorations: { pointerCursor: metaHeld, underline: false },
            hover() {
              const prevBufY = hoveredLink?.bufY;
              hoveredLink = { bufY, startCol: item.start, endCol: item.end, url: item.url };
              if (prevBufY !== undefined) dirtyBufRow(prevBufY);
              dirtyBufRow(bufY);
              updateLinkCursor();
              schedulePaint();
            },
            leave() {
              if (hoveredLink?.bufY === bufY && hoveredLink?.startCol === item.start) {
                hoveredLink = null;
                dirtyBufRow(bufY);
                updateLinkCursor();
                schedulePaint();
              }
            },
            activate(event, linkText) {
              const mod = isMac ? event.metaKey : event.ctrlKey;
              if (!mod) return;
              try {
                const parsed = new URL(linkText);
                if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                  window.open(parsed.href, '_blank', 'noopener,noreferrer');
                }
              } catch {
                // ignore invalid URL
              }
            },
          })));
        },
      }),
    ];

    const onModKey = (event) => {
      const next = isMac ? event.metaKey : event.ctrlKey;
      if (next !== metaHeld) {
        metaHeld = next;
        updateLinkCursor();
        if (hoveredLink) {
          dirtyBufRow(hoveredLink.bufY);
          schedulePaint();
        }
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        dirtyAll = true;
        forceClear2D = true;
        schedulePaint();
      }
    };
    window.addEventListener('keydown', onModKey);
    window.addEventListener('keyup', onModKey);
    document.addEventListener('visibilitychange', onVisibility);

    // Watch cross-monitor DPR changes.
    let dprMql = null;
    const armDprWatcher = () => {
      if (disposed || typeof window.matchMedia !== 'function') return;
      dprMql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprMql.addEventListener('change', onDprChange, { once: true });
    };
    const onDprChange = () => {
      if (disposed) return;
      sizeDirty = true;
      dirtyAll = true;
      forceClear2D = true;
      lastPaintedViewportY = -1;
      schedulePaint();
      armDprWatcher();
    };
    armDprWatcher();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const cr = entry?.contentRect;
      if (cr && (cr.width <= 0 || cr.height <= 0)) {
        hostVisible = false;
        layoutValid = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        return;
      }
      hostVisible = true;
      sizeDirty = true;
      dirtyAll = true;
      forceClear2D = true;
      lastPaintedViewportY = -1;
      schedulePaint();
    }) : null;
    ro?.observe(host);

    const io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextVis = Boolean(entry.isIntersecting && entry.boundingClientRect.width > 0 && entry.boundingClientRect.height > 0);
      if (nextVis === hostVisible) return;
      hostVisible = nextVis;
      if (!hostVisible) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        sizeDirty = true;
        dirtyAll = true;
        forceClear2D = true;
        schedulePaint();
      }
    }, { threshold: 0 }) : null;
    io?.observe(host);

    schedulePaint();

    return {
      reset,
      getBackendKind: () => backend?.kind || 'none',
      setTheme(nextTheme) {
        if (!nextTheme) return;
        theme = nextTheme;
        host.classList.toggle('is-term-dark', Boolean(theme.dark));
        rebuildColorTables();
        fontCache.key = '';
        sizeDirty = true;
        dirtyAll = true;
        forceClear2D = true;
        lastPaintedViewportY = -1;
        schedulePaint();
      },
      setFocused(nextFocused) {
        const val = Boolean(nextFocused);
        if (val === focused) return;
        focused = val;
        dirtyCursor();
        schedulePaint();
      },
      setLocale(nextLocale) {
        const normalized = nextLocale === 'en' ? 'en' : 'zh';
        if (normalized === locale) return;
        locale = normalized;
        updateScrollbarUi();
      },
      refresh() {
        const buf = terminal.buffer.active;
        if (buf.baseY === 0 || buf.viewportY >= buf.baseY) unreadLines = 0;
        dirtyAll = true;
        scrollUiDirty = true;
        schedulePaint();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (rafId) cancelAnimationFrame(rafId);
        clearTimeout(scrollRevealTimer);
        dprMql?.removeEventListener('change', onDprChange);
        ro?.disconnect();
        io?.disconnect();
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        document.removeEventListener('visibilitychange', onVisibility);
        stopThumbDrag?.();
        thumb.removeEventListener('pointerdown', onThumbPointerDown);
        for (const d of disposers) d.dispose();
        backend?.dispose?.();
        backend = null;
        canvas.remove();
        scrollbar.remove();
        jumpBtn.remove();
        styleEl.remove();
        host.classList.remove('dacw-custom-renderer', 'is-term-dark', 'is-link-hover');
      },
    };
  }

  return {
    createTerminalRenderer,
    ansi256ToHex,
    rgbIntToHex,
    hexToRgb,
    relativeLuminance,
    contrastRatio,
    ensureMinContrast,
    ensureMinContrastInt,
    packAbgr,
    parseOscColorValue,
    resolveCellColors,
    computeCellLayout,
    computeFontBaseline,
    computeMaxBatchCols,
    canBatchAsciiCell,
    computeSelectionColsForRow,
    formatJumpBottomLabel,
    findHttpLinksInLine,
    findHttpLinksInBufferLine,
    classifyBoxDrawing,
    classifyBlockElement,
    classifyBraille,
    classifyPowerline,
    drawGeometricCell,
    drawHorizontalBatchGeo,
    drawUnderline,
    createAtlasAllocator: glyphAtlasMod?.createAtlasAllocator,
    mightBeColorEmoji: glyphAtlasMod?.mightBeColorEmoji,
    packAtlasWord: glyphAtlasMod?.packAtlasWord,
  };
}

export function createTerminalRendererModule(deps) {
  return createTerminalRendererFactory(deps || {
    colorUtils: createRendererColorUtils(),
    glyphAtlasMod: createGlyphAtlasModule(),
    webglBackendMod: createWebGLBackendModule(),
    canvas2dBackendMod: createCanvas2DBackendModule(),
  });
}
