// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
// Uses ONLY xterm.js public APIs (never touches terminal._core).
export function createTerminalRendererModule() {
  const DEFAULT_ANSI_DARK = [
    '#5c6370', '#f2777a', '#7ccf97', '#e3b965',
    '#7fa7f7', '#c79bf2', '#6cc7d3', '#c9ced8',
    '#8b93a1', '#ff9a9c', '#9be3b2', '#f2cf87',
    '#a3c1ff', '#dab8fa', '#93dde6', '#f1f3f7',
  ];

  // Build standard xterm 256-color palette (entries 16..255).
  const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];
  const PALETTE_16_255 = new Array(256);
  for (let i = 16; i < 256; i += 1) {
    if (i < 232) {
      const idx = i - 16;
      const r = CUBE_LEVELS[Math.floor(idx / 36)];
      const g = CUBE_LEVELS[Math.floor((idx % 36) / 6)];
      const b = CUBE_LEVELS[idx % 6];
      PALETTE_16_255[i] = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    } else {
      const gray = 8 + (i - 232) * 10;
      const hex = gray.toString(16).padStart(2, '0');
      PALETTE_16_255[i] = `#${hex}${hex}${hex}`;
    }
  }

  function ansi256ToHex(index, ansi16 = DEFAULT_ANSI_DARK, overrides = null) {
    if (overrides && overrides.has(index)) return overrides.get(index);
    if (index >= 0 && index < 16) return ansi16[index] || DEFAULT_ANSI_DARK[index];
    if (index >= 16 && index < 256) return PALETTE_16_255[index];
    return '#f1f3f7';
  }

  function rgbIntToHex(value) {
    const n = (Number(value) >>> 0) & 0xffffff;
    return `#${n.toString(16).padStart(6, '0')}`;
  }

  function hexToRgb(hex) {
    if (typeof hex !== 'string' || hex.length !== 7 || hex[0] !== '#') return [241, 243, 247];
    return [
      parseInt(hex.slice(1, 3), 16) || 0,
      parseInt(hex.slice(3, 5), 16) || 0,
      parseInt(hex.slice(5, 7), 16) || 0,
    ];
  }

  function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
  }

  function relativeLuminance(hex) {
    const [r, g, b] = hexToRgb(hex).map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrastRatio(hexA, hexB) {
    const l1 = relativeLuminance(hexA);
    const l2 = relativeLuminance(hexB);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  /**
   * Adjust foreground hex toward white (dark bg) or black (light bg) when contrast < minRatio (4.5).
   * Results are cached in `cache` (bounded Map) for O(1) cell rendering.
   */
  function ensureMinContrast(fgHex, bgHex, minRatio = 4.5, cache = null) {
    const key = `${fgHex}|${bgHex}`;
    if (cache && cache.has(key)) return cache.get(key);
    let result = fgHex;
    if (contrastRatio(fgHex, bgHex) < minRatio) {
      const bgLum = relativeLuminance(bgHex);
      const target = bgLum < 0.25 ? [255, 255, 255] : [0, 0, 0];
      const [r0, g0, b0] = hexToRgb(fgHex);
      let lo = 0;
      let hi = 1;
      let best = rgbToHex(target[0], target[1], target[2]);
      for (let step = 0; step < 9; step += 1) {
        const mid = (lo + hi) / 2;
        const cand = rgbToHex(
          r0 + (target[0] - r0) * mid,
          g0 + (target[1] - g0) * mid,
          b0 + (target[2] - b0) * mid,
        );
        if (contrastRatio(cand, bgHex) >= minRatio) {
          best = cand;
          hi = mid;
        } else {
          lo = mid;
        }
      }
      result = best;
    }
    if (cache) {
      if (cache.size > 4096) cache.clear();
      cache.set(key, result);
    }
    return result;
  }

  function parseOscColorValue(raw) {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    const hex6 = /^#([0-9a-f]{6})$/i.exec(text);
    if (hex6) return `#${hex6[1].toLowerCase()}`;
    const rgbSpec = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i.exec(text);
    if (rgbSpec) {
      const toByte = (part) => {
        const max = (1 << (part.length * 4)) - 1;
        return Math.round((parseInt(part, 16) / max) * 255);
      };
      return rgbToHex(toByte(rgbSpec[1]), toByte(rgbSpec[2]), toByte(rgbSpec[3]));
    }
    return null;
  }

  /**
   * Resolve effective foreground and background hex colors for one IBufferCell.
   */
  function resolveCellColors(cell, theme, overrides = null) {
    const defaultFg = overrides?.foreground || theme.foreground || '#f1f3f7';
    const defaultBg = overrides?.background || theme.background || '#151517';
    const ansi16 = theme.ansi || DEFAULT_ANSI_DARK;
    const paletteOverrides = overrides?.palette || null;

    let fg = defaultFg;
    if (cell.isFgRGB()) {
      fg = rgbIntToHex(cell.getFgColor());
    } else if (cell.isFgPalette()) {
      let idx = cell.getFgColor();
      if (cell.isBold() && idx >= 0 && idx < 8) idx += 8;
      fg = ansi256ToHex(idx, ansi16, paletteOverrides);
    }

    let bg = defaultBg;
    let hasExplicitBg = false;
    if (cell.isBgRGB()) {
      bg = rgbIntToHex(cell.getBgColor());
      hasExplicitBg = true;
    } else if (cell.isBgPalette()) {
      bg = ansi256ToHex(cell.getBgColor(), ansi16, paletteOverrides);
      hasExplicitBg = true;
    }

    if (cell.isInverse()) {
      const tmp = fg;
      fg = bg;
      bg = tmp;
      hasExplicitBg = true;
    }

    return { fg, bg, hasExplicitBg };
  }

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
      ctx.fillStyle = color;
      if (ctx.globalAlpha !== baseAlpha) ctx.globalAlpha = baseAlpha;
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
      if (pl.filled) {
        ctx.closePath();
        ctx.fillStyle = color;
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
  function createTerminalRenderer({ terminal, host, theme: initialTheme, locale: initialLocale = 'zh' }) {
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
    const dirtyRows = new Set();
    let rafId = 0;
    let lastPaintedViewportY = -1;
    let lastPaintedBaseY = -1;
    let lastSelRange = null; // { startY, endY }
    let unreadLines = 0;

    // Color & contrast caches
    const contrastCache = new Map();
    const colorOverrides = { foreground: null, background: null, cursor: null, palette: new Map() };
    const paletteHex = new Array(256);
    const paletteContrastDefaultBg = new Array(256);
    let cachedDefaultBg = '';
    let cachedDefaultFg = '';
    let cachedDefaultFgLifted = '';

    // Font & width measurement caches
    const fontCache = {
      key: '',
      fonts: ['', '', '', ''],
      maxBatchCols: [1, 1, 1, 1],
      baselineOffset: 12,
      wideWidths: new Map(),
    };

    let hoveredLink = null; // { bufY, startCol, endCol, url }
    let metaHeld = false;
    let scrollRevealTimer = null;

    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');

    function rebuildColorTables() {
      cachedDefaultBg = colorOverrides.background || theme.background || '#151517';
      cachedDefaultFg = colorOverrides.foreground || theme.foreground || '#f1f3f7';
      const ansi16 = theme.ansi || DEFAULT_ANSI_DARK;
      const overrides = colorOverrides.palette;
      for (let i = 0; i < 256; i += 1) {
        paletteHex[i] = overrides.has(i)
          ? overrides.get(i)
          : (i < 16 ? (ansi16[i] || DEFAULT_ANSI_DARK[i]) : PALETTE_16_255[i]);
        paletteContrastDefaultBg[i] = null;
      }
      contrastCache.clear();
      cachedDefaultFgLifted = ensureMinContrast(cachedDefaultFg, cachedDefaultBg, 4.5, contrastCache);
    }

    function getPaletteContrastOnDefaultBg(idx) {
      let cached = paletteContrastDefaultBg[idx];
      if (cached === null) {
        cached = ensureMinContrast(paletteHex[idx], cachedDefaultBg, 4.5, contrastCache);
        paletteContrastDefaultBg[idx] = cached;
      }
      return cached;
    }

    rebuildColorTables();

    // Inject scoped styles hiding xterm's DOM text/selection while keeping IME composition visible.
    host.classList.add('dacw-custom-renderer');
    host.classList.toggle('is-term-dark', Boolean(theme.dark));
    const styleEl = document.createElement('style');
    styleEl.textContent = `
.dacw-custom-renderer { position: relative; }
.dacw-custom-renderer.is-link-hover .xterm-screen { cursor: pointer !important; }
.dacw-custom-renderer .xterm { height: 100%; }
.dacw-custom-renderer .xterm-rows,
.dacw-custom-renderer .xterm-selection { opacity: 0 !important; }
.dacw-custom-renderer .xterm-viewport { background: transparent !important; scrollbar-width: none !important; }
.dacw-custom-renderer .xterm-viewport::-webkit-scrollbar { width: 0 !important; height: 0 !important; display: none !important; }
.dacw-custom-renderer .xterm-scrollable-element > .scrollbar { display: none !important; }
.dacw-custom-renderer .xterm-scrollable-element > .shadow { display: none !important; }
.dacw-custom-renderer .composition-view.active {
  z-index: 6 !important; padding: 0 2px; border-bottom: 1.5px solid currentColor;
}
.dacw-term-canvas {
  position: absolute; top: 0; left: 0; pointer-events: none; z-index: 3; display: block;
}
.dacw-scrollbar {
  position: absolute; top: 4px; right: 2px; bottom: 4px; width: 6px; z-index: 7;
  opacity: 0; transition: opacity 120ms ease; border-radius: 3px;
}
.dacw-custom-renderer:hover .dacw-scrollbar.has-scroll,
.dacw-scrollbar.is-active.has-scroll { opacity: 1; }
.dacw-scrollbar-thumb {
  position: absolute; left: 0; width: 6px; border-radius: 3px; cursor: pointer;
  background: rgba(36, 41, 47, 0.24); min-height: 24px; transition: background-color 120ms ease;
}
.dacw-scrollbar-thumb:hover { background: rgba(36, 41, 47, 0.44); }
.dacw-custom-renderer.is-term-dark .dacw-scrollbar-thumb { background: rgba(201, 206, 216, 0.28); }
.dacw-custom-renderer.is-term-dark .dacw-scrollbar-thumb:hover { background: rgba(201, 206, 216, 0.50); }
.dacw-jump-bottom {
  position: absolute; right: 16px; bottom: 12px; z-index: 8; display: none;
  appearance: none; border: 1px solid rgba(36, 41, 47, 0.16);
  background: rgba(255, 255, 255, 0.94); color: #24292f;
  height: 28px; padding: 0 12px; border-radius: 6px; font-size: 12px; font-weight: 500;
  font-variant-numeric: tabular-nums; cursor: pointer;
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

    const canvas = document.createElement('canvas');
    canvas.className = 'dacw-term-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    const screenTarget = host.querySelector('.xterm-screen') || host;
    screenTarget.style.position = 'relative';
    screenTarget.appendChild(canvas);
    const ctx = canvas.getContext('2d', { alpha: false });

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
      fontCache.fonts[0] = `${fontSize}px ${fontFamily}`;
      fontCache.fonts[1] = `700 ${fontSize}px ${fontFamily}`;
      fontCache.fonts[2] = `italic ${fontSize}px ${fontFamily}`;
      fontCache.fonts[3] = `italic 700 ${fontSize}px ${fontFamily}`;
      fontCache.wideWidths.clear();

      if (ctx) {
        ctx.font = fontCache.fonts[0];
        const sampleMetrics = ctx.measureText('Mg');
        fontCache.baselineOffset = computeFontBaseline(layout.cellH, fontSize, layout.dpr, sampleMetrics);
        for (let i = 0; i < 4; i += 1) {
          ctx.font = fontCache.fonts[i];
          const avgW = ctx.measureText('MMMMMMMMMM').width / 10;
          fontCache.maxBatchCols[i] = computeMaxBatchCols(avgW, layout.cellW, layout.dpr);
        }
      } else {
        fontCache.baselineOffset = computeFontBaseline(layout.cellH, fontSize, layout.dpr, null);
        fontCache.maxBatchCols.fill(1);
      }
    }

    function measureWideGlyph(fontIdx, chars) {
      const key = `${fontIdx}|${chars}`;
      const hit = fontCache.wideWidths.get(key);
      if (hit !== undefined) return hit;
      const width = ctx.measureText(chars).width;
      if (fontCache.wideWidths.size > 1024) fontCache.wideWidths.clear();
      fontCache.wideWidths.set(key, width);
      return width;
    }

    function syncCanvasSize() {
      const screenEl = host.querySelector('.xterm-screen');
      if (!screenEl) return false;
      const rect = screenEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const dpr = window.devicePixelRatio || 1;
      const next = computeCellLayout(rect.width, rect.height, terminal.cols, terminal.rows, dpr);
      const changed = next.pixelWidth !== layout.pixelWidth
        || next.pixelHeight !== layout.pixelHeight
        || next.cols !== layout.cols
        || next.rows !== layout.rows
        || next.dpr !== layout.dpr;
      layout = next;
      if (changed || canvas.width !== next.pixelWidth || canvas.height !== next.pixelHeight) {
        canvas.width = next.pixelWidth;
        canvas.height = next.pixelHeight;
        canvas.style.width = `${next.width}px`;
        canvas.style.height = `${next.height}px`;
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

    function updateScrollbarUi() {
      const buf = terminal.buffer.active;
      const baseY = buf.baseY;
      const viewportY = buf.viewportY;
      const hasScroll = baseY > 0;
      const scrolledUp = hasScroll && viewportY < baseY;
      if (!scrolledUp) unreadLines = 0;

      scrollbar.classList.toggle('has-scroll', hasScroll);
      jumpBtn.classList.toggle('is-visible', scrolledUp);
      if (scrolledUp) {
        const nextLabel = formatJumpBottomLabel(locale, unreadLines);
        if (jumpBtn.textContent !== nextLabel) jumpBtn.textContent = nextLabel;
      }
      if (!hasScroll) return;
      const trackH = scrollbar.clientHeight || layout.height;
      const totalLines = baseY + terminal.rows;
      const thumbH = Math.max(24, Math.round((terminal.rows / totalLines) * trackH));
      const maxTop = Math.max(0, trackH - thumbH);
      const thumbTop = Math.round((viewportY / baseY) * maxTop);
      thumb.style.height = `${thumbH}px`;
      thumb.style.top = `${thumbTop}px`;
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
      const startY = event.clientY;
      const startTop = parseFloat(thumb.style.top) || 0;
      const trackH = scrollbar.clientHeight || layout.height;
      const thumbH = thumb.clientHeight || 24;
      const maxTop = Math.max(1, trackH - thumbH);
      scrollbar.classList.add('is-active');
      const onMove = (e) => {
        const nextTop = Math.max(0, Math.min(maxTop, startTop + (e.clientY - startY)));
        const baseY = terminal.buffer.active.baseY;
        if (baseY > 0) terminal.scrollToLine(Math.round((nextTop / maxTop) * baseY));
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        revealScrollbarBriefly();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }
    thumb.addEventListener('pointerdown', onThumbPointerDown);

    function paintRow(buf, row, sel, fullCleared, state) {
      const { cols, cellW, cellH, dpr, width } = layout;
      const y = row * cellH;
      const bufY = buf.viewportY + row;
      const line = buf.getLine(bufY);
      const defaultBg = cachedDefaultBg;
      const px = Math.max(1, Math.round(dpr)) / dpr;

      // 1. Background layer (skip full row clear if dirtyAll already cleared the whole canvas)
      if (!fullCleared) {
        if (state.fill !== defaultBg) {
          ctx.fillStyle = defaultBg;
          state.fill = defaultBg;
        }
        ctx.fillRect(0, y, width, Math.ceil(cellH) + 1 / dpr);
      }

      let lastActiveCol = -1;
      if (line) {
        let runBg = null;
        let runStart = 0;
        const flushBg = (endCol) => {
          if (runBg !== null && endCol > runStart) {
            if (state.fill !== runBg) {
              ctx.fillStyle = runBg;
              state.fill = runBg;
            }
            ctx.fillRect(runStart * cellW, y, (endCol - runStart) * cellW + 0.5 / dpr, cellH + 0.5 / dpr);
          }
          runBg = null;
        };

        for (let col = 0; col < cols; col += 1) {
          const cell = line.getCell(col, reusableCell);
          if (!cell) {
            flushBg(col);
            continue;
          }
          const isDef = typeof cell.isAttributeDefault === 'function' && cell.isAttributeDefault();
          const code = cell.getCode();
          if (code !== 0 && (code !== 0x20 || cell.getChars().length > 1)) lastActiveCol = col;

          if (isDef) {
            flushBg(col);
            continue;
          }

          if (cell.isUnderline() || cell.isStrikethrough() || cell.isOverline()) {
            lastActiveCol = col;
          }

          let cellBg = defaultBg;
          let hasExplicitBg = false;
          const inverse = Boolean(cell.isInverse());
          if (inverse) {
            if (cell.isFgRGB()) {
              cellBg = rgbIntToHex(cell.getFgColor());
            } else if (cell.isFgPalette()) {
              let idx = cell.getFgColor();
              if (cell.isBold() && idx >= 0 && idx < 8) idx += 8;
              cellBg = paletteHex[idx] || cachedDefaultFg;
            } else {
              cellBg = cachedDefaultFg;
            }
            hasExplicitBg = true;
          } else if (cell.isBgRGB()) {
            cellBg = rgbIntToHex(cell.getBgColor());
            hasExplicitBg = true;
          } else if (cell.isBgPalette()) {
            cellBg = paletteHex[cell.getBgColor()] || defaultBg;
            hasExplicitBg = true;
          }

          if (hasExplicitBg && cellBg !== defaultBg) {
            if (runBg !== cellBg) {
              flushBg(col);
              runBg = cellBg;
              runStart = col;
            }
          } else {
            flushBg(col);
          }
        }
        flushBg(cols);
      }

      // 2. Selection layer
      const selCols = computeSelectionColsForRow(sel, bufY, cols);
      if (selCols) {
        const selBg = theme.selectionBackground || 'rgba(127, 167, 247, 0.28)';
        if (state.fill !== selBg) {
          ctx.fillStyle = selBg;
          state.fill = selBg;
        }
        ctx.fillRect(selCols.startCol * cellW, y, (selCols.endCol - selCols.startCol) * cellW, cellH);
      }

      // 3 & 4. Batched Text / Geometric Glyphs + Batched Underline, Strikethrough, Overline
      if (line && lastActiveCol >= 0) {
        const baselineY = y + fontCache.baselineOffset;
        const underlineY = Math.min(y + cellH - px, baselineY + Math.max(1, Math.round(1.5 * dpr) / dpr));
        const strikeY = Math.round((y + cellH * 0.52) * dpr) / dpr;
        const overlineY = Math.round((y + px) * dpr) / dpr;

        // Contiguous ASCII text batch state
        let textStr = '';
        let textStartCol = -1;
        let textFontIdx = 0;
        let textFg = '';
        let textAlpha = 1;
        let textSpaceRun = 0;

        // Contiguous horizontal box/block batch state
        let geoCode = 0;
        let geoStartCol = -1;
        let geoEndCol = -1;
        let geoFg = '';
        let geoAlpha = 1;

        // Contiguous decoration batch states
        let ulStart = -1;
        let ulEnd = -1;
        let ulFg = '';
        let stStart = -1;
        let stEnd = -1;
        let stFg = '';
        let olStart = -1;
        let olEnd = -1;
        let olFg = '';

        const setPaintState = (fontIdx, fg, alpha) => {
          if (fontIdx >= 0 && state.fontIdx !== fontIdx) {
            ctx.font = fontCache.fonts[fontIdx];
            state.fontIdx = fontIdx;
          }
          if (state.fill !== fg) {
            ctx.fillStyle = fg;
            state.fill = fg;
          }
          if (state.alpha !== alpha) {
            ctx.globalAlpha = alpha;
            state.alpha = alpha;
          }
        };

        const flushTextRun = () => {
          if (!textStr) return;
          // Trim trailing spaces accumulated inside the run before drawing.
          const trimmed = textSpaceRun > 0 ? textStr.slice(0, textStr.length - textSpaceRun) : textStr;
          if (trimmed) {
            setPaintState(textFontIdx, textFg, textAlpha);
            ctx.fillText(trimmed, textStartCol * cellW, baselineY);
          }
          textStr = '';
          textStartCol = -1;
          textSpaceRun = 0;
        };

        const flushGeoRun = () => {
          if (geoCode === 0) return;
          drawHorizontalBatchGeo(ctx, geoCode, geoStartCol * cellW, y, (geoEndCol - geoStartCol) * cellW, cellH, cellW, geoFg, dpr, geoAlpha);
          state.fill = geoFg;
          state.alpha = geoAlpha;
          geoCode = 0;
          geoStartCol = -1;
          geoEndCol = -1;
        };

        const flushDecorations = () => {
          if (state.alpha !== 1) {
            ctx.globalAlpha = 1;
            state.alpha = 1;
          }
          if (ulStart >= 0) {
            drawUnderline(ctx, 'single', ulStart * cellW, underlineY, (ulEnd - ulStart) * cellW, ulFg, dpr);
            state.fill = ulFg;
            ulStart = -1;
          }
          if (stStart >= 0) {
            if (state.fill !== stFg) { ctx.fillStyle = stFg; state.fill = stFg; }
            ctx.fillRect(stStart * cellW, strikeY, (stEnd - stStart) * cellW, px);
            stStart = -1;
          }
          if (olStart >= 0) {
            if (state.fill !== olFg) { ctx.fillStyle = olFg; state.fill = olFg; }
            ctx.fillRect(olStart * cellW, overlineY, (olEnd - olStart) * cellW, px);
            olStart = -1;
          }
        };

        const drawWideGlyph = (fontIdx, chars, x, spanW) => {
          const measuredW = measureWideGlyph(fontIdx, chars);
          if (measuredW > spanW + 0.5) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, spanW, cellH);
            ctx.clip();
            const scaleX = Math.max(0.65, spanW / measuredW);
            ctx.translate(x, baselineY);
            ctx.scale(scaleX, 1);
            ctx.fillText(chars, 0, 0);
            ctx.restore();
          } else {
            ctx.fillText(chars, x, baselineY);
          }
        };

        const maxCol = Math.min(cols - 1, lastActiveCol);
        for (let col = 0; col <= maxCol; col += 1) {
          const cell = line.getCell(col, reusableCell);
          if (!cell) {
            flushTextRun();
            flushGeoRun();
            continue;
          }
          const cellWidth = cell.getWidth();
          if (cellWidth === 0) continue; // trailing half of a wide glyph

          const isDef = typeof cell.isAttributeDefault === 'function' && cell.isAttributeDefault();
          const code = cell.getCode();
          const chars = cell.getChars();

          if (isDef) {
            if (ulStart >= 0 || stStart >= 0 || olStart >= 0) flushDecorations();
            if (!chars || code === 0 || code === 0x20) {
              flushGeoRun();
              if (textStr && textFontIdx === 0 && textFg === cachedDefaultFgLifted && textAlpha === 1
                && textSpaceRun < 3 && textStr.length < fontCache.maxBatchCols[0]) {
                textStr += ' ';
                textSpaceRun += 1;
              } else {
                flushTextRun();
              }
              continue;
            }
            if (canBatchAsciiCell(code, chars, cellWidth)) {
              flushGeoRun();
              if (textStr && textFontIdx === 0 && textFg === cachedDefaultFgLifted && textAlpha === 1
                && textStr.length < fontCache.maxBatchCols[0]) {
                textStr += chars;
                textSpaceRun = 0;
              } else {
                flushTextRun();
                textStr = chars;
                textStartCol = col;
                textFontIdx = 0;
                textFg = cachedDefaultFgLifted;
                textAlpha = 1;
                textSpaceRun = 0;
              }
              continue;
            }
            // Non-ASCII default-attribute glyph (CJK, emoji, box drawing, Braille, Powerline)
            flushTextRun();
            const geo = chars.length === 1 && isGeometricChar(code);
            if (geo && isHorizontalBatchGeo(code)) {
              if (geoCode === code && geoEndCol === col && geoFg === cachedDefaultFg && geoAlpha === 1) {
                geoEndCol = col + 1;
              } else {
                flushGeoRun();
                geoCode = code;
                geoStartCol = col;
                geoEndCol = col + 1;
                geoFg = cachedDefaultFg;
                geoAlpha = 1;
              }
              continue;
            }
            flushGeoRun();
            const x = col * cellW;
            const spanW = cellWidth * cellW;
            if (geo && drawGeometricCell(ctx, code, x, y, spanW, cellH, cachedDefaultFg, dpr, 1)) {
              state.fill = cachedDefaultFg;
              state.alpha = 1;
              continue;
            }
            setPaintState(0, cachedDefaultFgLifted, 1);
            if (cellWidth > 1) {
              drawWideGlyph(0, chars, x, spanW);
            } else {
              ctx.fillText(chars, x, baselineY);
            }
            continue;
          }

          // Styled (non-default attribute) cell
          const hasUnderline = Boolean(cell.isUnderline());
          const hasStrike = Boolean(cell.isStrikethrough());
          const hasOverline = Boolean(cell.isOverline());
          const invisible = Boolean(cell.isInvisible());
          const isBlank = !chars || code === 0 || code === 0x20;

          if (isBlank && !hasUnderline && !hasStrike && !hasOverline) {
            flushGeoRun();
            flushDecorations();
            // Allow spaces inside a styled ASCII batch to avoid splitting words with the same fg/font
            if (textStr && textSpaceRun < 3 && textStr.length < fontCache.maxBatchCols[textFontIdx]) {
              const bold = cell.isBold() ? 1 : 0;
              const italic = cell.isItalic() ? 2 : 0;
              const fIdx = bold | italic;
              const alpha = cell.isDim() ? 0.6 : 1;
              if (fIdx === textFontIdx && alpha === textAlpha) {
                textStr += ' ';
                textSpaceRun += 1;
                continue;
              }
            }
            flushTextRun();
            continue;
          }

          // Resolve styled fg & bg without allocating objects
          const bold = Boolean(cell.isBold());
          const italic = Boolean(cell.isItalic());
          const inverse = Boolean(cell.isInverse());
          let rawFg = cachedDefaultFg;
          let fgPaletteIdx = -1;
          if (cell.isFgRGB()) {
            rawFg = rgbIntToHex(cell.getFgColor());
          } else if (cell.isFgPalette()) {
            fgPaletteIdx = cell.getFgColor();
            if (bold && fgPaletteIdx >= 0 && fgPaletteIdx < 8) fgPaletteIdx += 8;
            rawFg = paletteHex[fgPaletteIdx] || cachedDefaultFg;
          }
          let bg = defaultBg;
          let hasExplicitBg = false;
          if (cell.isBgRGB()) {
            bg = rgbIntToHex(cell.getBgColor());
            hasExplicitBg = true;
          } else if (cell.isBgPalette()) {
            bg = paletteHex[cell.getBgColor()] || defaultBg;
            hasExplicitBg = true;
          }
          if (inverse) {
            const tmp = rawFg;
            rawFg = bg;
            bg = tmp;
            hasExplicitBg = true;
            fgPaletteIdx = -1;
          }

          const geo = !isBlank && chars.length === 1 && isGeometricChar(code);
          let fg;
          if (geo) {
            fg = rawFg;
          } else if (!hasExplicitBg) {
            fg = fgPaletteIdx >= 0 ? getPaletteContrastOnDefaultBg(fgPaletteIdx)
              : (rawFg === cachedDefaultFg ? cachedDefaultFgLifted : ensureMinContrast(rawFg, defaultBg, 4.5, contrastCache));
          } else {
            fg = ensureMinContrast(rawFg, bg, 4.5, contrastCache);
          }

          // Update batched decoration runs
          const spanEnd = col + cellWidth;
          if (hasUnderline) {
            if (ulStart >= 0 && ulEnd === col && ulFg === fg) ulEnd = spanEnd;
            else {
              if (ulStart >= 0) {
                if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
                drawUnderline(ctx, 'single', ulStart * cellW, underlineY, (ulEnd - ulStart) * cellW, ulFg, dpr);
                state.fill = ulFg;
              }
              ulStart = col; ulEnd = spanEnd; ulFg = fg;
            }
          } else if (ulStart >= 0) {
            if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
            drawUnderline(ctx, 'single', ulStart * cellW, underlineY, (ulEnd - ulStart) * cellW, ulFg, dpr);
            state.fill = ulFg;
            ulStart = -1;
          }

          if (hasStrike) {
            if (stStart >= 0 && stEnd === col && stFg === fg) stEnd = spanEnd;
            else {
              if (stStart >= 0) {
                if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
                if (state.fill !== stFg) { ctx.fillStyle = stFg; state.fill = stFg; }
                ctx.fillRect(stStart * cellW, strikeY, (stEnd - stStart) * cellW, px);
              }
              stStart = col; stEnd = spanEnd; stFg = fg;
            }
          } else if (stStart >= 0) {
            if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
            if (state.fill !== stFg) { ctx.fillStyle = stFg; state.fill = stFg; }
            ctx.fillRect(stStart * cellW, strikeY, (stEnd - stStart) * cellW, px);
            stStart = -1;
          }

          if (hasOverline) {
            if (olStart >= 0 && olEnd === col && olFg === fg) olEnd = spanEnd;
            else {
              if (olStart >= 0) {
                if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
                if (state.fill !== olFg) { ctx.fillStyle = olFg; state.fill = olFg; }
                ctx.fillRect(olStart * cellW, overlineY, (olEnd - olStart) * cellW, px);
              }
              olStart = col; olEnd = spanEnd; olFg = fg;
            }
          } else if (olStart >= 0) {
            if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
            if (state.fill !== olFg) { ctx.fillStyle = olFg; state.fill = olFg; }
            ctx.fillRect(olStart * cellW, overlineY, (olEnd - olStart) * cellW, px);
            olStart = -1;
          }

          if (invisible || isBlank) {
            flushTextRun();
            flushGeoRun();
            continue;
          }

          const alpha = cell.isDim() ? 0.6 : 1;
          const fontIdx = (bold ? 1 : 0) | (italic ? 2 : 0);

          if (canBatchAsciiCell(code, chars, cellWidth)) {
            flushGeoRun();
            if (textStr && textFontIdx === fontIdx && textFg === fg && textAlpha === alpha
              && textStr.length < fontCache.maxBatchCols[fontIdx]) {
              textStr += chars;
              textSpaceRun = 0;
            } else {
              flushTextRun();
              textStr = chars;
              textStartCol = col;
              textFontIdx = fontIdx;
              textFg = fg;
              textAlpha = alpha;
              textSpaceRun = 0;
            }
            continue;
          }

          flushTextRun();
          if (geo && isHorizontalBatchGeo(code)) {
            if (geoCode === code && geoEndCol === col && geoFg === fg && geoAlpha === alpha) {
              geoEndCol = col + 1;
            } else {
              flushGeoRun();
              geoCode = code;
              geoStartCol = col;
              geoEndCol = col + 1;
              geoFg = fg;
              geoAlpha = alpha;
            }
            continue;
          }

          flushGeoRun();
          const x = col * cellW;
          const spanW = cellWidth * cellW;
          if (geo && drawGeometricCell(ctx, code, x, y, spanW, cellH, fg, dpr, alpha)) {
            state.fill = fg;
            state.alpha = alpha;
            continue;
          }

          setPaintState(fontIdx, fg, alpha);
          if (cellWidth > 1) {
            drawWideGlyph(fontIdx, chars, x, spanW);
          } else {
            ctx.fillText(chars, x, baselineY);
          }
        }

        flushTextRun();
        flushGeoRun();
        flushDecorations();
        if (state.alpha !== 1) {
          ctx.globalAlpha = 1;
          state.alpha = 1;
        }
      }

      // Hover link underline when Cmd/Ctrl is held
      if (metaHeld && hoveredLink && hoveredLink.bufY === bufY) {
        const linkX = hoveredLink.startCol * cellW;
        const linkW = (hoveredLink.endCol - hoveredLink.startCol) * cellW;
        const linkColor = theme.blue || '#2f62d9';
        drawUnderline(ctx, 'single', linkX, y + cellH - 2, linkW, linkColor, dpr);
        state.fill = linkColor;
      }

      // 5. Cursor layer (wide-char aware + contrast-safe inverted glyph)
      const cursorBufY = buf.baseY + buf.cursorY;
      if (cursorVisible && bufY === cursorBufY) {
        const cx = Math.min(cols - 1, Math.max(0, buf.cursorX));
        const cursorCell = line?.getCell(cx, reusableCell);
        const cursorCols = cursorCell?.getWidth() === 2 ? Math.min(2, cols - cx) : 1;
        const cursorW = cursorCols * cellW;
        const x = cx * cellW;
        const cursorColor = colorOverrides.cursor || theme.cursor || theme.foreground || '#f1f3f7';

        if (!focused) {
          ctx.strokeStyle = cursorColor;
          ctx.lineWidth = px;
          ctx.strokeRect(x + px / 2, y + px / 2, cursorW - px, cellH - px);
        } else if (cursorStyle === 'bar') {
          ctx.fillStyle = cursorColor;
          state.fill = cursorColor;
          ctx.fillRect(x, y + 1, Math.max(2, Math.round(2 * dpr)) / dpr, cellH - 2);
        } else if (cursorStyle === 'underline') {
          const hPx = Math.max(2, Math.round(2 * dpr)) / dpr;
          ctx.fillStyle = cursorColor;
          state.fill = cursorColor;
          ctx.fillRect(x, y + cellH - hPx, cursorW, hPx);
        } else {
          // Block cursor: draw solid block + guaranteed-legible inverted glyph on top.
          ctx.fillStyle = cursorColor;
          state.fill = cursorColor;
          ctx.fillRect(x, y, cursorW, cellH);
          const ch = cursorCell?.getChars();
          const code = cursorCell?.getCode() || 0;
          if (cursorCell && ch && ch !== ' ' && !cursorCell.isInvisible()) {
            const invFg = contrastRatio(defaultBg, cursorColor) >= 4.5
              ? defaultBg
              : (relativeLuminance(cursorColor) > 0.35 ? '#000000' : '#ffffff');
            if (ch.length === 1 && isGeometricChar(code) && drawGeometricCell(ctx, code, x, y, cursorW, cellH, invFg, dpr, 1)) {
              state.fill = invFg;
            } else {
              const fIdx = (cursorCell.isBold() ? 1 : 0) | (cursorCell.isItalic() ? 2 : 0);
              ctx.fillStyle = invFg;
              state.fill = invFg;
              if (state.fontIdx !== fIdx) {
                ctx.font = fontCache.fonts[fIdx];
                state.fontIdx = fIdx;
              }
              const baselineY = y + fontCache.baselineOffset;
              if (cursorCols > 1) {
                const measuredW = measureWideGlyph(fIdx, ch);
                if (measuredW > cursorW + 0.5) {
                  ctx.save();
                  ctx.beginPath();
                  ctx.rect(x, y, cursorW, cellH);
                  ctx.clip();
                  const scaleX = Math.max(0.65, cursorW / measuredW);
                  ctx.translate(x, baselineY);
                  ctx.scale(scaleX, 1);
                  ctx.fillText(ch, 0, 0);
                  ctx.restore();
                } else {
                  ctx.fillText(ch, x, baselineY);
                }
              } else {
                ctx.fillText(ch, x, baselineY);
              }
            }
          }
        }
        lastCursorRow = row;
      }
    }

    function paintNow() {
      rafId = 0;
      if (disposed || !ctx) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (host.clientWidth === 0 || host.clientHeight === 0) return;
      if (!syncCanvasSize()) return;

      const buf = terminal.buffer.active;
      const defaultBg = cachedDefaultBg;
      const fontFamily = theme.fontFamily || terminal.options?.fontFamily || 'monospace';
      const fontSize = theme.fontSize || terminal.options?.fontSize || 13;
      syncFontCache(fontFamily, fontSize);
      const sel = terminal.getSelectionPosition();

      // Try GPU-accelerated canvas blit when user scrolls scrollback history without buffer eviction.
      if (!dirtyAll && scrollDirty) {
        const delta = buf.viewportY - lastPaintedViewportY;
        const rowPx = layout.cellH * layout.dpr;
        const pixelExactRows = Math.abs(rowPx - Math.round(rowPx)) < 0.01;
        const canBlit = pixelExactRows
          && lastPaintedViewportY >= 0
          && lastPaintedBaseY === buf.baseY
          && delta !== 0
          && Math.abs(delta) < Math.floor(layout.rows * 0.65)
          && !sel
          && !lastSelRange
          && !hoveredLink;
        if (canBlit) {
          const shiftPx = Math.round(Math.abs(delta) * layout.cellH * layout.dpr);
          const copyH = layout.pixelHeight - shiftPx;
          if (copyH > 0) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            if (delta > 0) {
              // Scrolled down: move existing content UP and repaint bottom `delta` rows.
              ctx.drawImage(canvas, 0, shiftPx, layout.pixelWidth, copyH, 0, 0, layout.pixelWidth, copyH);
              for (let r = layout.rows - delta; r < layout.rows; r += 1) dirtyRows.add(r);
            } else {
              // Scrolled up: move existing content DOWN and repaint top `|delta|` rows.
              ctx.drawImage(canvas, 0, 0, layout.pixelWidth, copyH, 0, shiftPx, layout.pixelWidth, copyH);
              for (let r = 0; r < -delta; r += 1) dirtyRows.add(r);
            }
            ctx.restore();
            // Repaint shifted old cursor row and current cursor row so cursor artifacts never linger.
            if (lastCursorRow >= 0) {
              const shiftedOld = lastCursorRow - delta;
              if (shiftedOld >= 0 && shiftedOld < layout.rows) dirtyRows.add(shiftedOld);
            }
            dirtyBufRow(buf.baseY + buf.cursorY);
          } else {
            dirtyAll = true;
          }
        } else if (delta !== 0 || lastPaintedBaseY !== buf.baseY) {
          dirtyAll = true;
        }
      }

      ctx.save();
      ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
      ctx.textBaseline = 'alphabetic';
      const paintState = { fontIdx: -1, fill: '', alpha: 1 };

      if (dirtyAll) {
        ctx.fillStyle = defaultBg;
        paintState.fill = defaultBg;
        ctx.fillRect(0, 0, layout.width, layout.height);
        for (let row = 0; row < layout.rows; row += 1) {
          paintRow(buf, row, sel, true, paintState);
        }
      } else {
        for (const row of dirtyRows) {
          if (row >= 0 && row < layout.rows) {
            paintRow(buf, row, sel, false, paintState);
          }
        }
      }
      ctx.restore();

      lastPaintedViewportY = buf.viewportY;
      lastPaintedBaseY = buf.baseY;
      lastSelRange = sel ? { startY: sel.start.y, endY: sel.end.y } : null;
      dirtyAll = false;
      scrollDirty = false;
      dirtyRows.clear();
      updateScrollbarUi();
    }

    function schedulePaint() {
      if (disposed || rafId) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      rafId = requestAnimationFrame(paintNow);
    }

    function updateLinkCursor() {
      host.classList.toggle('is-link-hover', Boolean(metaHeld && hoveredLink));
    }

    // Track xterm events using public APIs only.
    const disposers = [
      terminal.onRender(({ start, end }) => {
        for (let r = start; r <= end; r += 1) dirtyRows.add(r);
        schedulePaint();
      }),
      terminal.onLineFeed(() => {
        const buf = terminal.buffer.active;
        if (buf.viewportY < buf.baseY) {
          unreadLines += 1;
          updateScrollbarUi();
        }
      }),
      terminal.onScroll(() => {
        scrollDirty = true;
        revealScrollbarBriefly();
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
        dirtyRows.add(terminal.buffer.active.cursorY);
        schedulePaint();
      }),
      terminal.onResize(() => {
        dirtyAll = true;
        lastPaintedViewportY = -1;
        schedulePaint();
      }),
      // Track DECTCEM cursor visibility (?25h / ?25l) without consuming.
      terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
        if (params.includes(25)) {
          cursorVisible = true;
          dirtyRows.add(terminal.buffer.active.cursorY);
          schedulePaint();
        }
        return false;
      }),
      terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
        if (params.includes(25)) {
          cursorVisible = false;
          dirtyRows.add(terminal.buffer.active.cursorY);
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
        dirtyRows.add(terminal.buffer.active.cursorY);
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
            schedulePaint();
          }
          return false;
        }),
        terminal.parser.registerOscHandler(resetOsc, () => {
          colorOverrides[key] = null;
          rebuildColorTables();
          dirtyAll = true;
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
          const text = line.translateToString(true);
          const found = findHttpLinksInLine(text);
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
      if (!document.hidden) {
        dirtyAll = true;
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
      dirtyAll = true;
      lastPaintedViewportY = -1;
      schedulePaint();
      armDprWatcher();
    };
    armDprWatcher();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      dirtyAll = true;
      lastPaintedViewportY = -1;
      schedulePaint();
    }) : null;
    ro?.observe(host);

    schedulePaint();

    return {
      setTheme(nextTheme) {
        if (!nextTheme) return;
        theme = nextTheme;
        host.classList.toggle('is-term-dark', Boolean(theme.dark));
        rebuildColorTables();
        fontCache.key = '';
        dirtyAll = true;
        lastPaintedViewportY = -1;
        schedulePaint();
      },
      setFocused(nextFocused) {
        const val = Boolean(nextFocused);
        if (val === focused) return;
        focused = val;
        dirtyRows.add(terminal.buffer.active.cursorY);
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
        lastPaintedViewportY = -1;
        schedulePaint();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (rafId) cancelAnimationFrame(rafId);
        clearTimeout(scrollRevealTimer);
        dprMql?.removeEventListener('change', onDprChange);
        ro?.disconnect();
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        document.removeEventListener('visibilitychange', onVisibility);
        thumb.removeEventListener('pointerdown', onThumbPointerDown);
        for (const d of disposers) d.dispose();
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
    parseOscColorValue,
    resolveCellColors,
    computeCellLayout,
    computeFontBaseline,
    computeMaxBatchCols,
    canBatchAsciiCell,
    computeSelectionColsForRow,
    formatJumpBottomLabel,
    findHttpLinksInLine,
    classifyBoxDrawing,
    classifyBlockElement,
    classifyBraille,
    classifyPowerline,
    drawGeometricCell,
    drawHorizontalBatchGeo,
    drawUnderline,
  };
}
