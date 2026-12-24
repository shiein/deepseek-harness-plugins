// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createRendererColorUtils() {
  const DEFAULT_ANSI_DARK = [
    '#5c6370', '#f2777a', '#7ccf97', '#e3b965',
    '#7fa7f7', '#c79bf2', '#6cc7d3', '#c9ced8',
    '#8b93a1', '#ff9a9c', '#9be3b2', '#f2cf87',
    '#a3c1ff', '#dab8fa', '#93dde6', '#f1f3f7',
  ];

  // Precomputed sRGB -> linear luminance table (256 entries, eliminates Math.pow on hot paths).
  const SRGB_LINEAR_LUT = new Float32Array(256);
  const HEX_BYTE = new Array(256);
  for (let i = 0; i < 256; i += 1) {
    const s = i / 255;
    SRGB_LINEAR_LUT[i] = s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    HEX_BYTE[i] = i.toString(16).padStart(2, '0');
  }

  // Standard xterm 256-color palette (entries 16..255) in both 24-bit int and hex string form.
  const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];
  const PALETTE_16_255 = new Array(256);
  const PALETTE_16_255_INT = new Uint32Array(256);
  for (let i = 16; i < 256; i += 1) {
    if (i < 232) {
      const idx = i - 16;
      const r = CUBE_LEVELS[Math.floor(idx / 36)];
      const g = CUBE_LEVELS[Math.floor((idx % 36) / 6)];
      const b = CUBE_LEVELS[idx % 6];
      PALETTE_16_255_INT[i] = (r << 16) | (g << 8) | b;
      PALETTE_16_255[i] = `#${HEX_BYTE[r]}${HEX_BYTE[g]}${HEX_BYTE[b]}`;
    } else {
      const gray = 8 + (i - 232) * 10;
      const hx = HEX_BYTE[gray];
      PALETTE_16_255_INT[i] = (gray << 16) | (gray << 8) | gray;
      PALETTE_16_255[i] = `#${hx}${hx}${hx}`;
    }
  }

  function hexNibble(code) {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 65 && code <= 70) return code - 55;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
  }

  function hexToInt(hex, fallback = 0xf1f3f7) {
    if (typeof hex !== 'string' || hex.length !== 7 || hex.charCodeAt(0) !== 35) return fallback;
    const r1 = hexNibble(hex.charCodeAt(1));
    const r0 = hexNibble(hex.charCodeAt(2));
    const g1 = hexNibble(hex.charCodeAt(3));
    const g0 = hexNibble(hex.charCodeAt(4));
    const b1 = hexNibble(hex.charCodeAt(5));
    const b0 = hexNibble(hex.charCodeAt(6));
    if ((r1 | r0 | g1 | g0 | b1 | b0) < 0) return fallback;
    return ((r1 << 20) | (r0 << 16) | (g1 << 12) | (g0 << 8) | (b1 << 4) | b0) >>> 0;
  }

  function rgbIntToHex(value) {
    const n = (Number(value) >>> 0) & 0xffffff;
    return `#${HEX_BYTE[(n >>> 16) & 255]}${HEX_BYTE[(n >>> 8) & 255]}${HEX_BYTE[n & 255]}`;
  }

  function packAbgr(rgbInt, alphaByte = 255) {
    return (((alphaByte & 255) << 24) | ((rgbInt & 255) << 16) | (rgbInt & 0xff00) | ((rgbInt >>> 16) & 255)) >>> 0;
  }

  function parseCssColorToFloat4(css, fallbackRgb = 0x7fa7f7, fallbackA = 1) {
    if (typeof css === 'string') {
      const s = css.trim();
      if (s.length === 7 && s.charCodeAt(0) === 35) {
        const v = hexToInt(s, fallbackRgb);
        return [((v >>> 16) & 255) / 255, ((v >>> 8) & 255) / 255, (v & 255) / 255, 1];
      }
      const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(s);
      if (m) {
        const a = m[4] !== undefined ? Math.max(0, Math.min(1, parseFloat(m[4]))) : 1;
        return [
          Math.min(255, Number(m[1])) / 255,
          Math.min(255, Number(m[2])) / 255,
          Math.min(255, Number(m[3])) / 255,
          a,
        ];
      }
    }
    return [((fallbackRgb >>> 16) & 255) / 255, ((fallbackRgb >>> 8) & 255) / 255, (fallbackRgb & 255) / 255, fallbackA];
  }

  function ansi256ToHex(index, ansi16 = DEFAULT_ANSI_DARK, overrides = null) {
    if (overrides && overrides.has(index)) return overrides.get(index);
    if (index >= 0 && index < 16) return ansi16[index] || DEFAULT_ANSI_DARK[index];
    if (index >= 16 && index < 256) return PALETTE_16_255[index];
    return '#f1f3f7';
  }

  function hexToRgb(hex) {
    const n = hexToInt(hex, 0xf1f3f7);
    return [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  }

  function rgbToHex(r, g, b) {
    const rc = r <= 0 ? 0 : r >= 255 ? 255 : Math.round(r);
    const gc = g <= 0 ? 0 : g >= 255 ? 255 : Math.round(g);
    const bc = b <= 0 ? 0 : b >= 255 ? 255 : Math.round(b);
    return `#${HEX_BYTE[rc]}${HEX_BYTE[gc]}${HEX_BYTE[bc]}`;
  }

  function relativeLuminanceInt(rgbInt) {
    return 0.2126 * SRGB_LINEAR_LUT[(rgbInt >>> 16) & 255]
      + 0.7152 * SRGB_LINEAR_LUT[(rgbInt >>> 8) & 255]
      + 0.0722 * SRGB_LINEAR_LUT[rgbInt & 255];
  }

  function relativeLuminance(hex) {
    return relativeLuminanceInt(hexToInt(hex, 0xf1f3f7));
  }

  function contrastRatioInt(rgbA, rgbB) {
    const l1 = relativeLuminanceInt(rgbA);
    const l2 = relativeLuminanceInt(rgbB);
    return l1 >= l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);
  }

  function contrastRatio(hexA, hexB) {
    return contrastRatioInt(hexToInt(hexA, 0xf1f3f7), hexToInt(hexB, 0xf1f3f7));
  }

  /**
   * Zero-allocation integer contrast adjustment (exact WCAG >= minRatio).
   * Uses numeric 48-bit key (fg * 2^24 + bg) for the common 4.5 ratio.
   */
  function ensureMinContrastInt(fgInt, bgInt, minRatio = 4.5, cache = null) {
    const key = minRatio === 4.5 ? (fgInt * 16777216 + bgInt) : `${fgInt}|${bgInt}|${minRatio}`;
    if (cache) {
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
    }
    const bgLum = relativeLuminanceInt(bgInt);
    const fgLum = relativeLuminanceInt(fgInt);
    const ratio = fgLum >= bgLum ? (fgLum + 0.05) / (bgLum + 0.05) : (bgLum + 0.05) / (fgLum + 0.05);
    let result = fgInt;
    if (ratio < minRatio) {
      const toWhite = 1.05 / (bgLum + 0.05) > (bgLum + 0.05) / 0.05;
      const t = toWhite ? 255 : 0;
      const r0 = (fgInt >>> 16) & 255;
      const g0 = (fgInt >>> 8) & 255;
      const b0 = fgInt & 255;
      let lo = 0;
      let hi = 1;
      let best = toWhite ? 0xffffff : 0x000000;
      for (let step = 0; step < 9; step += 1) {
        const mid = (lo + hi) * 0.5;
        const rc = Math.round(r0 + (t - r0) * mid);
        const gc = Math.round(g0 + (t - g0) * mid);
        const bc = Math.round(b0 + (t - b0) * mid);
        const candLum = 0.2126 * SRGB_LINEAR_LUT[rc] + 0.7152 * SRGB_LINEAR_LUT[gc] + 0.0722 * SRGB_LINEAR_LUT[bc];
        const candRatio = candLum >= bgLum ? (candLum + 0.05) / (bgLum + 0.05) : (bgLum + 0.05) / (candLum + 0.05);
        if (candRatio >= minRatio) {
          best = (rc << 16) | (gc << 8) | bc;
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

  function ensureMinContrast(fgHex, bgHex, minRatio = 4.5, cache = null) {
    const key = `${fgHex}|${bgHex}|${minRatio}`;
    if (cache && cache.has(key)) return cache.get(key);
    const fgInt = hexToInt(fgHex, 0xf1f3f7);
    const bgInt = hexToInt(bgHex, 0x151517);
    const liftedInt = ensureMinContrastInt(fgInt, bgInt, minRatio, null);
    const result = liftedInt === fgInt ? fgHex : rgbIntToHex(liftedInt);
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
   * Precomputed per-renderer color & contrast lookup tables (typed arrays, O(1), zero GC on hot path).
   */
  function createColorTables() {
    const paletteRgbInt = new Uint32Array(256);
    const paletteAbgr = new Uint32Array(256);
    const paletteAbgrDim = new Uint32Array(256);
    const paletteLiftedInt = new Uint32Array(256);
    const paletteLiftedAbgr = new Uint32Array(256);
    const paletteLiftedAbgrDim = new Uint32Array(256);
    const paletteHex = new Array(256);
    const paletteLiftedHex = new Array(256);
    const contrastIntCache = new Map();
    const rgbHexCache = new Map();

    const tables = {
      defaultBgHex: '#151517',
      defaultFgHex: '#f1f3f7',
      defaultFgLiftedHex: '#f1f3f7',
      defaultBgInt: 0x151517,
      defaultFgInt: 0xf1f3f7,
      defaultFgLiftedInt: 0xf1f3f7,
      defaultBgAbgr: packAbgr(0x151517, 255),
      defaultFgRawAbgr: packAbgr(0xf1f3f7, 255),
      defaultFgRawAbgrDim: packAbgr(0xf1f3f7, 153),
      defaultFgLiftedAbgr: packAbgr(0xf1f3f7, 255),
      defaultFgLiftedAbgrDim: packAbgr(0xf1f3f7, 153),
      cursorHex: '#f1f3f7',
      cursorInt: 0xf1f3f7,
      cursorInvFgHex: '#151517',
      cursorInvFgInt: 0x151517,
      selectionFloat4: [127 / 255, 167 / 255, 247 / 255, 0.28],
      cursorFloat4: [241 / 255, 243 / 255, 247 / 255, 1],
      cursorInvFgFloat4: [21 / 255, 21 / 255, 23 / 255, 1],
      linkFloat4: [47 / 255, 98 / 255, 217 / 255, 1],
      bgFloat3: [21 / 255, 21 / 255, 23 / 255],
      paletteRgbInt,
      paletteAbgr,
      paletteAbgrDim,
      paletteLiftedInt,
      paletteLiftedAbgr,
      paletteLiftedAbgrDim,
      paletteHex,
      paletteLiftedHex,
      contrastIntCache,
      rgbToHexCached(rgbInt) {
        const hit = rgbHexCache.get(rgbInt);
        if (hit !== undefined) return hit;
        const hx = rgbIntToHex(rgbInt);
        if (rgbHexCache.size > 4096) rgbHexCache.clear();
        rgbHexCache.set(rgbInt, hx);
        return hx;
      },
      rebuild(theme, overrides) {
        const bgHex = overrides.background || theme.background || '#151517';
        const fgHex = overrides.foreground || theme.foreground || '#f1f3f7';
        const curHex = overrides.cursor || theme.cursor || theme.foreground || '#f1f3f7';
        const ansi16 = theme.ansi || DEFAULT_ANSI_DARK;
        const palOverrides = overrides.palette;

        const bgInt = hexToInt(bgHex, 0x151517);
        const fgInt = hexToInt(fgHex, 0xf1f3f7);
        const curInt = hexToInt(curHex, fgInt);

        contrastIntCache.clear();
        const liftedDefaultInt = ensureMinContrastInt(fgInt, bgInt, 4.5, contrastIntCache);
        const cursorInvInt = ensureMinContrastInt(bgInt, curInt, 4.5, contrastIntCache);

        tables.defaultBgHex = bgHex;
        tables.defaultFgHex = fgHex;
        tables.defaultFgLiftedHex = liftedDefaultInt === fgInt ? fgHex : rgbIntToHex(liftedDefaultInt);
        tables.defaultBgInt = bgInt;
        tables.defaultFgInt = fgInt;
        tables.defaultFgLiftedInt = liftedDefaultInt;
        tables.defaultBgAbgr = packAbgr(bgInt, 255);
        tables.defaultFgRawAbgr = packAbgr(fgInt, 255);
        tables.defaultFgRawAbgrDim = packAbgr(fgInt, 153);
        tables.defaultFgLiftedAbgr = packAbgr(liftedDefaultInt, 255);
        tables.defaultFgLiftedAbgrDim = packAbgr(liftedDefaultInt, 153);
        tables.cursorHex = curHex;
        tables.cursorInt = curInt;
        tables.cursorInvFgInt = cursorInvInt;
        tables.cursorInvFgHex = rgbIntToHex(cursorInvInt);
        tables.selectionFloat4 = parseCssColorToFloat4(theme.selectionBackground, 0x7fa7f7, 0.28);
        tables.cursorFloat4 = parseCssColorToFloat4(curHex, curInt, 1);
        tables.cursorInvFgFloat4 = [
          ((cursorInvInt >>> 16) & 255) / 255,
          ((cursorInvInt >>> 8) & 255) / 255,
          (cursorInvInt & 255) / 255,
          1,
        ];
        tables.linkFloat4 = parseCssColorToFloat4(theme.blue || '#2f62d9', 0x2f62d9, 1);
        tables.bgFloat3 = [
          ((bgInt >>> 16) & 255) / 255,
          ((bgInt >>> 8) & 255) / 255,
          (bgInt & 255) / 255,
        ];

        for (let i = 0; i < 256; i += 1) {
          let hex;
          let rgb;
          if (palOverrides && palOverrides.has(i)) {
            hex = palOverrides.get(i);
            rgb = hexToInt(hex, 0xf1f3f7);
          } else if (i < 16) {
            hex = ansi16[i] || DEFAULT_ANSI_DARK[i];
            rgb = hexToInt(hex, 0xf1f3f7);
          } else {
            hex = PALETTE_16_255[i];
            rgb = PALETTE_16_255_INT[i];
          }
          const lifted = ensureMinContrastInt(rgb, bgInt, 4.5, contrastIntCache);
          paletteHex[i] = hex;
          paletteRgbInt[i] = rgb;
          paletteAbgr[i] = packAbgr(rgb, 255);
          paletteAbgrDim[i] = packAbgr(rgb, 153);
          paletteLiftedInt[i] = lifted;
          paletteLiftedAbgr[i] = packAbgr(lifted, 255);
          paletteLiftedAbgrDim[i] = packAbgr(lifted, 153);
          paletteLiftedHex[i] = lifted === rgb ? hex : rgbIntToHex(lifted);
        }
      },
    };
    return tables;
  }

  return {
    DEFAULT_ANSI_DARK,
    SRGB_LINEAR_LUT,
    PALETTE_16_255,
    PALETTE_16_255_INT,
    hexToInt,
    rgbIntToHex,
    packAbgr,
    parseCssColorToFloat4,
    ansi256ToHex,
    hexToRgb,
    rgbToHex,
    relativeLuminanceInt,
    relativeLuminance,
    contrastRatioInt,
    contrastRatio,
    ensureMinContrastInt,
    ensureMinContrast,
    parseOscColorValue,
    resolveCellColors,
    createColorTables,
  };
}
