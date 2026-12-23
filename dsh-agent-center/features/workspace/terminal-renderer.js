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
  const PALETTE_16_255 = [];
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
   * Find valid http:// and https:// URLs in a line of text.
   * Returns 0-based [startCol, endCol) ranges and verified URLs.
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

  function isGeometricChar(code) {
    return code >= 0x2500 && code <= 0x259F;
  }

  function drawGeometricCell(ctx, code, x, y, w, h, color, dpr) {
    // Snap cell edges to exact device pixels so neighboring box/block cells join with zero seams.
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x0 = snap(x);
    const y0 = snap(y);
    const x1 = snap(x + w);
    const y1 = snap(y + h);
    const cw = x1 - x0;
    const ch = y1 - y0;

    const blocks = classifyBlockElement(code);
    if (blocks) {
      ctx.save();
      ctx.fillStyle = color;
      for (const r of blocks) {
        ctx.globalAlpha = r.a;
        const bx0 = snap(x + r.x * w);
        const by0 = snap(y + r.y * h);
        const bx1 = snap(x + (r.x + r.w) * w);
        const by1 = snap(y + (r.y + r.h) * h);
        ctx.fillRect(bx0, by0, Math.max(1 / dpr, bx1 - bx0), Math.max(1 / dpr, by1 - by0));
      }
      ctx.restore();
      return true;
    }

    const box = classifyBoxDrawing(code);
    if (!box) return false;

    const thin = Math.max(1, Math.round(dpr)) / dpr;
    const thick = Math.max(2, Math.round(2 * dpr)) / dpr;
    const cx = snap(x0 + cw / 2);
    const cy = snap(y0 + ch / 2);
    const gap = Math.max(2 / dpr, Math.min(cw * 0.28, ch * 0.18));

    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;

    if (box.kind === 'arms') {
      const [left, right, up, down] = box.arms;
      const gx = gap;
      const gy = gap;
      const drawH = (fromX, toX, weight, topEnd, botEnd) => {
        if (weight === 3) {
          ctx.fillRect(fromX, snap(cy - gy - thin / 2), (topEnd ?? toX) - fromX, thin);
          ctx.fillRect(fromX, snap(cy + gy - thin / 2), (botEnd ?? toX) - fromX, thin);
        } else {
          const t = weight === 2 ? thick : thin;
          ctx.fillRect(fromX, snap(cy - t / 2), toX - fromX, t);
        }
      };
      const drawHRight = (topStart, botStart, toX, weight) => {
        if (weight === 3) {
          ctx.fillRect(topStart, snap(cy - gy - thin / 2), toX - topStart, thin);
          ctx.fillRect(botStart, snap(cy + gy - thin / 2), toX - botStart, thin);
        } else {
          const t = weight === 2 ? thick : thin;
          ctx.fillRect(topStart, snap(cy - t / 2), toX - topStart, t);
        }
      };
      const drawV = (fromY, toY, weight, leftEnd, rightEnd) => {
        if (weight === 3) {
          ctx.fillRect(snap(cx - gx - thin / 2), fromY, thin, (leftEnd ?? toY) - fromY);
          ctx.fillRect(snap(cx + gx - thin / 2), fromY, thin, (rightEnd ?? toY) - fromY);
        } else {
          const t = weight === 2 ? thick : thin;
          ctx.fillRect(snap(cx - t / 2), fromY, t, toY - fromY);
        }
      };
      const drawVDown = (leftStart, rightStart, toY, weight) => {
        if (weight === 3) {
          ctx.fillRect(snap(cx - gx - thin / 2), leftStart, thin, toY - leftStart);
          ctx.fillRect(snap(cx + gx - thin / 2), rightStart, thin, toY - rightStart);
        } else {
          const t = weight === 2 ? thick : thin;
          ctx.fillRect(snap(cx - t / 2), leftStart, t, toY - leftStart);
        }
      };
      const hOverlap = Math.max(up, down) === 2 ? thick / 2 : thin / 2;
      const vOverlap = Math.max(left, right) === 2 ? thick / 2 : thin / 2;
      if (left) {
        const endT = left === 3 ? snap(up === 3 ? cx - gx + thin / 2 : (right ? cx : cx + (down === 3 ? gx + thin / 2 : hOverlap))) : snap(cx + hOverlap);
        const endB = left === 3 ? snap(down === 3 ? cx - gx + thin / 2 : (right ? cx : cx + (up === 3 ? gx + thin / 2 : hOverlap))) : snap(cx + hOverlap);
        drawH(x0, snap(cx + hOverlap), left, endT, endB);
      }
      if (right) {
        const startT = right === 3 ? snap(up === 3 ? cx + gx - thin / 2 : (left ? cx : cx - (down === 3 ? gx + thin / 2 : hOverlap))) : snap(cx - hOverlap);
        const startB = right === 3 ? snap(down === 3 ? cx + gx - thin / 2 : (left ? cx : cx - (up === 3 ? gx + thin / 2 : hOverlap))) : snap(cx - hOverlap);
        drawHRight(startT, startB, x1, right);
      }
      if (up) {
        const endL = up === 3 ? snap(left === 3 ? cy - gy + thin / 2 : (down ? cy : cy + (right === 3 ? gy + thin / 2 : vOverlap))) : snap(cy + vOverlap);
        const endR = up === 3 ? snap(right === 3 ? cy - gy + thin / 2 : (down ? cy : cy + (left === 3 ? gy + thin / 2 : vOverlap))) : snap(cy + vOverlap);
        drawV(y0, snap(cy + vOverlap), up, endL, endR);
      }
      if (down) {
        const startL = down === 3 ? snap(left === 3 ? cy + gy - thin / 2 : (up ? cy : cy - (right === 3 ? gy + thin / 2 : vOverlap))) : snap(cy - vOverlap);
        const startR = down === 3 ? snap(right === 3 ? cy + gy - thin / 2 : (up ? cy : cy - (left === 3 ? gy + thin / 2 : vOverlap))) : snap(cy - vOverlap);
        drawVDown(startL, startR, y1, down);
      }
      ctx.restore();
      return true;
    }

    if (box.kind === 'dashed') {
      const t = box.weight === 2 ? thick : thin;
      if (box.dir === 'h') {
        const seg = cw / box.count;
        for (let i = 0; i < box.count; i += 1) {
          ctx.fillRect(snap(x0 + i * seg), snap(cy - t / 2), Math.max(thin, snap(seg * 0.65)), t);
        }
      } else {
        const seg = ch / box.count;
        for (let i = 0; i < box.count; i += 1) {
          ctx.fillRect(snap(cx - t / 2), snap(y0 + i * seg), t, Math.max(thin, snap(seg * 0.65)));
        }
      }
      ctx.restore();
      return true;
    }

    if (box.kind === 'arc') {
      const r = Math.min(cw / 2, ch / 2);
      ctx.lineWidth = thin;
      ctx.beginPath();
      if (box.corner === 0) { // ╭ right + down
        ctx.moveTo(x1, cy);
        ctx.arcTo(cx, cy, cx, y1, r);
        ctx.lineTo(cx, y1);
      } else if (box.corner === 1) { // ╮ left + down
        ctx.moveTo(x0, cy);
        ctx.arcTo(cx, cy, cx, y1, r);
        ctx.lineTo(cx, y1);
      } else if (box.corner === 2) { // ╯ left + up
        ctx.moveTo(x0, cy);
        ctx.arcTo(cx, cy, cx, y0, r);
        ctx.lineTo(cx, y0);
      } else { // ╰ right + up
        ctx.moveTo(x1, cy);
        ctx.arcTo(cx, cy, cx, y0, r);
        ctx.lineTo(cx, y0);
      }
      ctx.stroke();
      ctx.restore();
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
      ctx.restore();
      return true;
    }

    ctx.restore();
    return false;
  }

  /**
   * Draw underline in single, double, curly, dotted, or dashed style.
   * Note: xterm.js 6.0 IBufferCell public API only exposes boolean isUnderline(),
   * so cells without tracked sub-style render as 'single'.
   */
  function drawUnderline(ctx, style, x, y, width, color, dpr = 1) {
    const px = Math.max(1, Math.round(dpr)) / dpr;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = px;
    if (style === 'double') {
      ctx.fillRect(x, y, width, px);
      ctx.fillRect(x, y + 2 * px, width, px);
    } else if (style === 'curly') {
      const amp = 1.5;
      const step = 3;
      ctx.beginPath();
      ctx.moveTo(x, y + amp);
      for (let cx = x; cx < x + width; cx += step) {
        const dir = Math.floor((cx - x) / step) % 2 === 0 ? -amp : amp;
        ctx.quadraticCurveTo(cx + step / 2, y + amp + dir, Math.min(x + width, cx + step), y + amp);
      }
      ctx.stroke();
    } else if (style === 'dotted') {
      ctx.setLineDash([px, 2 * px]);
      ctx.beginPath();
      ctx.moveTo(x, y + px / 2);
      ctx.lineTo(x + width, y + px / 2);
      ctx.stroke();
    } else if (style === 'dashed') {
      ctx.setLineDash([4 * px, 2 * px]);
      ctx.beginPath();
      ctx.moveTo(x, y + px / 2);
      ctx.lineTo(x + width, y + px / 2);
      ctx.stroke();
    } else {
      ctx.fillRect(x, y, width, px);
    }
    ctx.restore();
  }

  /**
   * Attach a custom Canvas overlay renderer to an xterm.js instance using ONLY public APIs.
   * Section 8.2 contract: createTerminalRenderer({ terminal, host, theme }) -> { setTheme, setFocused, refresh, dispose }
   */
  function createTerminalRenderer({ terminal, host, theme: initialTheme }) {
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
    let focused = typeof document !== 'undefined' && host.contains(document.activeElement);
    let disposed = false;
    let cursorVisible = true;
    let cursorStyle = terminal.options?.cursorStyle || 'block';
    let lastCursorRow = -1;
    let dirtyAll = true;
    const dirtyRows = new Set();
    let rafId = 0;
    const contrastCache = new Map();
    const colorOverrides = { foreground: null, background: null, cursor: null, palette: new Map() };
    let hoveredLink = null; // { bufY, startCol, endCol, url }
    let metaHeld = false;
    let scrollRevealTimer = null;

    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');

    // Inject scoped styles hiding xterm's DOM text/selection while keeping IME composition visible.
    host.classList.add('dacw-custom-renderer');
    const styleEl = document.createElement('style');
    styleEl.textContent = `
.dacw-custom-renderer { position: relative; }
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
  position: absolute; top: 2px; right: 2px; bottom: 2px; width: 6px; z-index: 7;
  opacity: 0; transition: opacity 120ms ease; border-radius: 3px;
}
.dacw-custom-renderer:hover .dacw-scrollbar.has-scroll,
.dacw-scrollbar.is-active.has-scroll { opacity: 1; }
.dacw-scrollbar-thumb {
  position: absolute; left: 0; width: 6px; border-radius: 3px; cursor: pointer;
  background: rgba(139, 147, 161, 0.45); min-height: 24px;
}
.dacw-scrollbar-thumb:hover { background: rgba(139, 147, 161, 0.72); }
.dacw-jump-bottom {
  position: absolute; right: 14px; bottom: 10px; z-index: 8; display: none;
  appearance: none; border: 1px solid var(--dsw-alias-border-l1, rgba(139,147,161,0.35));
  background: var(--dsw-alias-bg-layer-1, #1e2024); color: var(--dsw-alias-label-primary, #f1f3f7);
  height: 28px; padding: 0 10px; border-radius: 6px; font-size: 12px; cursor: pointer;
  font-family: var(--dsw-font-family, system-ui, sans-serif);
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
    jumpBtn.textContent = '↓ 回到底部';
    jumpBtn.addEventListener('click', () => {
      terminal.scrollToBottom();
      terminal.focus();
    });
    host.appendChild(jumpBtn);

    let layout = computeCellLayout(1, 1, terminal.cols, terminal.rows, window.devicePixelRatio || 1);
    const reusableCell = terminal.buffer.active.getNullCell();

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
      }
      return true;
    }

    function updateScrollbarUi() {
      const buf = terminal.buffer.active;
      const baseY = buf.baseY;
      const viewportY = buf.viewportY;
      const hasScroll = baseY > 0;
      scrollbar.classList.toggle('has-scroll', hasScroll);
      jumpBtn.classList.toggle('is-visible', hasScroll && viewportY < baseY);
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

    function paintRow(buf, row, sel, defaultBg, fontFamily, fontSize) {
      const { cols, cellW, cellH, dpr, width } = layout;
      const y = row * cellH;
      const bufY = buf.viewportY + row;
      const line = buf.getLine(bufY);

      // 1. Background layer
      ctx.fillStyle = defaultBg;
      ctx.fillRect(0, y, width, Math.ceil(cellH) + 1 / dpr);

      if (line) {
        let runBg = null;
        let runStart = 0;
        const flushBg = (endCol) => {
          if (runBg !== null && endCol > runStart) {
            ctx.fillStyle = runBg;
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
          const resolved = resolveCellColors(cell, theme, colorOverrides);
          if (resolved.hasExplicitBg && resolved.bg !== defaultBg) {
            if (runBg !== resolved.bg) {
              flushBg(col);
              runBg = resolved.bg;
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
        ctx.fillStyle = theme.selectionBackground || 'rgba(127, 167, 247, 0.28)';
        ctx.fillRect(selCols.startCol * cellW, y, (selCols.endCol - selCols.startCol) * cellW, cellH);
      }

      // 3 & 4. Text / Geometric Glyphs + Underline & Strikethrough layers
      if (line) {
        const baselineOffset = Math.round((cellH + fontSize * 0.78) / 2);
        const baselineY = y + baselineOffset;
        let activeFont = '';

        for (let col = 0; col < cols; col += 1) {
          const cell = line.getCell(col, reusableCell);
          if (!cell) continue;
          const cellWidth = cell.getWidth();
          if (cellWidth === 0) continue; // trailing half of a wide glyph

          const chars = cell.getChars();
          const code = cell.getCode();
          const hasUnderline = Boolean(cell.isUnderline());
          const hasStrike = Boolean(cell.isStrikethrough());
          const hasOverline = Boolean(cell.isOverline());
          const invisible = Boolean(cell.isInvisible());

          if ((!chars || chars === ' ') && !hasUnderline && !hasStrike && !hasOverline) continue;

          const { fg: rawFg, bg } = resolveCellColors(cell, theme, colorOverrides);
          const geo = chars.length === 1 && isGeometricChar(code);
          const fg = geo ? rawFg : ensureMinContrast(rawFg, bg, 4.5, contrastCache);
          const x = col * cellW;
          const spanW = cellWidth * cellW;

          if (!invisible && chars && chars !== ' ') {
            if (geo && drawGeometricCell(ctx, code, x, y, spanW, cellH, fg, dpr)) {
              // Geometric box-drawing / block element rendered pixel-crisp.
            } else {
              const weight = cell.isBold() ? '700 ' : '';
              const slant = cell.isItalic() ? 'italic ' : '';
              const nextFont = `${slant}${weight}${fontSize}px ${fontFamily}`;
              if (nextFont !== activeFont) {
                ctx.font = nextFont;
                activeFont = nextFont;
              }
              const dim = Boolean(cell.isDim());
              if (dim) ctx.globalAlpha = 0.6;
              ctx.fillStyle = fg;
              if (cellWidth > 1) {
                // Strictly clip wide/CJK/emoji glyphs to 2 cell widths so neighbors are never crowded.
                ctx.save();
                ctx.beginPath();
                ctx.rect(x, y, spanW, cellH);
                ctx.clip();
                ctx.fillText(chars, x, baselineY);
                ctx.restore();
              } else {
                ctx.fillText(chars, x, baselineY);
              }
              if (dim) ctx.globalAlpha = 1;
            }
          }

          if (hasUnderline) {
            drawUnderline(ctx, 'single', x, Math.min(y + cellH - 1, baselineY + 2), spanW, fg, dpr);
          }
          if (hasStrike) {
            ctx.fillStyle = fg;
            ctx.fillRect(x, Math.round(y + cellH * 0.52), spanW, Math.max(1, Math.round(dpr)) / dpr);
          }
          if (hasOverline) {
            ctx.fillStyle = fg;
            ctx.fillRect(x, y + 1, spanW, Math.max(1, Math.round(dpr)) / dpr);
          }
        }
      }

      // Hover link underline when Cmd/Ctrl is held
      if (metaHeld && hoveredLink && hoveredLink.bufY === bufY) {
        const linkX = hoveredLink.startCol * cellW;
        const linkW = (hoveredLink.endCol - hoveredLink.startCol) * cellW;
        drawUnderline(ctx, 'single', linkX, y + cellH - 2, linkW, theme.blue || '#2f62d9', dpr);
      }

      // 5. Cursor layer
      const cursorBufY = buf.baseY + buf.cursorY;
      if (cursorVisible && bufY === cursorBufY) {
        const cx = Math.min(cols - 1, Math.max(0, buf.cursorX));
        const x = cx * cellW;
        const cursorColor = colorOverrides.cursor || theme.cursor || theme.foreground || '#f1f3f7';
        const px = Math.max(1, Math.round(dpr)) / dpr;

        if (!focused) {
          ctx.save();
          ctx.strokeStyle = cursorColor;
          ctx.lineWidth = px;
          ctx.strokeRect(x + px / 2, y + px / 2, cellW - px, cellH - px);
          ctx.restore();
        } else if (cursorStyle === 'bar') {
          ctx.fillStyle = cursorColor;
          ctx.fillRect(x, y + 1, Math.max(2, Math.round(2 * dpr)) / dpr, cellH - 2);
        } else if (cursorStyle === 'underline') {
          const hPx = Math.max(2, Math.round(2 * dpr)) / dpr;
          ctx.fillStyle = cursorColor;
          ctx.fillRect(x, y + cellH - hPx, cellW, hPx);
        } else {
          // Block cursor: draw solid block + inverted glyph on top so character stays readable.
          ctx.fillStyle = cursorColor;
          ctx.fillRect(x, y, cellW, cellH);
          const cell = line?.getCell(cx, reusableCell);
          const ch = cell?.getChars();
          if (cell && ch && ch !== ' ' && !cell.isInvisible()) {
            ctx.fillStyle = defaultBg;
            ctx.font = `${cell.isItalic() ? 'italic ' : ''}${cell.isBold() ? '700 ' : ''}${fontSize}px ${fontFamily}`;
            const baselineOffset = Math.round((cellH + fontSize * 0.78) / 2);
            ctx.fillText(ch, x, y + baselineOffset);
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
      const defaultBg = colorOverrides.background || theme.background || '#151517';
      const fontFamily = theme.fontFamily || terminal.options?.fontFamily || 'monospace';
      const fontSize = theme.fontSize || terminal.options?.fontSize || 13;
      const sel = terminal.getSelectionPosition();

      ctx.save();
      ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
      ctx.textBaseline = 'alphabetic';

      if (dirtyAll) {
        ctx.fillStyle = defaultBg;
        ctx.fillRect(0, 0, layout.width, layout.height);
        for (let row = 0; row < layout.rows; row += 1) {
          paintRow(buf, row, sel, defaultBg, fontFamily, fontSize);
        }
      } else {
        for (const row of dirtyRows) {
          if (row >= 0 && row < layout.rows) {
            paintRow(buf, row, sel, defaultBg, fontFamily, fontSize);
          }
        }
      }
      ctx.restore();

      dirtyAll = false;
      dirtyRows.clear();
      updateScrollbarUi();
    }

    function schedulePaint() {
      if (disposed || rafId) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      rafId = requestAnimationFrame(paintNow);
    }

    // Track xterm events using public APIs only.
    const disposers = [
      terminal.onRender(({ start, end }) => {
        for (let r = start; r <= end; r += 1) dirtyRows.add(r);
        schedulePaint();
      }),
      terminal.onScroll(() => {
        dirtyAll = true;
        revealScrollbarBriefly();
        schedulePaint();
      }),
      terminal.onSelectionChange(() => {
        dirtyAll = true;
        schedulePaint();
      }),
      terminal.onCursorMove(() => {
        if (lastCursorRow >= 0) dirtyRows.add(lastCursorRow);
        dirtyRows.add(terminal.buffer.active.cursorY);
        schedulePaint();
      }),
      terminal.onResize(() => {
        dirtyAll = true;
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
          contrastCache.clear();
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
        contrastCache.clear();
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
            contrastCache.clear();
            dirtyAll = true;
            schedulePaint();
          }
          return false;
        }),
        terminal.parser.registerOscHandler(resetOsc, () => {
          colorOverrides[key] = null;
          contrastCache.clear();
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
              hoveredLink = { bufY, startCol: item.start, endCol: item.end, url: item.url };
              dirtyAll = true;
              schedulePaint();
            },
            leave() {
              if (hoveredLink?.bufY === bufY && hoveredLink?.startCol === item.start) {
                hoveredLink = null;
                dirtyAll = true;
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
        if (hoveredLink) {
          dirtyAll = true;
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
      schedulePaint();
      armDprWatcher();
    };
    armDprWatcher();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      dirtyAll = true;
      schedulePaint();
    }) : null;
    ro?.observe(host);

    schedulePaint();

    return {
      setTheme(nextTheme) {
        if (!nextTheme) return;
        theme = nextTheme;
        contrastCache.clear();
        dirtyAll = true;
        schedulePaint();
      },
      setFocused(nextFocused) {
        const val = Boolean(nextFocused);
        if (val === focused) return;
        focused = val;
        dirtyRows.add(terminal.buffer.active.cursorY);
        schedulePaint();
      },
      refresh() {
        dirtyAll = true;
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
        host.classList.remove('dacw-custom-renderer');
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
    computeSelectionColsForRow,
    findHttpLinksInLine,
    classifyBoxDrawing,
    classifyBlockElement,
    drawUnderline,
  };
}
