// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createGlyphAtlasModule() {
  const MAX_ATLAS_DIM = 2048;
  const INITIAL_ATLAS_DIM = 1024;
  const ASCII_STR = new Array(128);
  for (let i = 0; i < 128; i += 1) ASCII_STR[i] = String.fromCharCode(i);

  /**
   * Pure shelf allocator for 1-column (slotW x slotH) and 2-column (2*slotW x slotH) glyph slots.
   */
  function createAtlasAllocator(slotW, slotH, initialSize = INITIAL_ATLAS_DIM, maxSize = MAX_ATLAS_DIM) {
    let size = Math.max(slotW * 2, slotH, initialSize);
    const limit = Math.max(size, maxSize);
    let nextY = 0;
    let s1x = 0;
    let s1y = -1;
    let s2x = 0;
    let s2y = -1;

    function reset(newSize) {
      if (newSize) size = Math.min(limit, Math.max(slotW * 2, slotH, newSize));
      nextY = 0;
      s1x = 0;
      s1y = -1;
      s2x = 0;
      s2y = -1;
    }

    function alloc(cols) {
      const w = cols === 2 ? slotW * 2 : slotW;
      if (cols === 2) {
        if (s2y < 0 || s2x + w > size) {
          if (nextY + slotH > size) {
            if (size < limit) return { action: 'grow', nextSize: Math.min(limit, size * 2) };
            return { action: 'reset' };
          }
          s2y = nextY;
          s2x = 0;
          nextY += slotH;
        }
        const x = s2x;
        const y = s2y;
        s2x += w;
        return { action: 'ok', x, y };
      }
      if (s1y < 0 || s1x + w > size) {
        if (nextY + slotH > size) {
          if (size < limit) return { action: 'grow', nextSize: Math.min(limit, size * 2) };
          return { action: 'reset' };
        }
        s1y = nextY;
        s1x = 0;
        nextY += slotH;
      }
      const x = s1x;
      const y = s1y;
      s1x += w;
      return { action: 'ok', x, y };
    }

    return {
      alloc,
      reset,
      getSize: () => size,
    };
  }

  /**
   * Fast filter skipping 99.9% of non-emoji glyphs so getImageData color detection
   * runs ONLY for potential color emoji / ZWJ / VS16 sequences on first cache miss.
   */
  function mightBeColorEmoji(code, chars) {
    if (!chars) return false;
    if (chars.length === 1) {
      if (code < 0x203C) return false;
      if (code >= 0x2190 && code <= 0x2319) return false; // Arrows, math, misc technical (non-emoji)
      if (code >= 0x2500 && code <= 0x25FF) return false; // Box, Block, Geometric Shapes (● ■ ▲)
      if (code >= 0x2800 && code <= 0x28FF) return false; // Braille
      if (code >= 0x3000 && code <= 0x30FF) return false; // CJK punct & Kana
      if (code >= 0x4E00 && code <= 0x9FFF) return false; // CJK Unified
      if (code >= 0xE0B0 && code <= 0xE0B3) return false; // Powerline
      if (code >= 0xFF00 && code <= 0xFFEF) return false; // Fullwidth
      return code <= 0x3299;
    }
    if (code >= 0x1F000) return true;
    for (let i = 0; i < chars.length; i += 1) {
      const cu = chars.charCodeAt(i);
      if (cu >= 0xD800 || cu === 0xFE0F || cu === 0x200D || cu === 0x20E3) return true;
    }
    return false;
  }

  function detectColorCanvas(sCtx, w, h) {
    const data = sCtx.getImageData(0, 0, w, h).data;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > 16) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (Math.abs(r - g) > 12 || Math.abs(r - b) > 12 || r < 235) return true;
      }
    }
    return false;
  }

  function packAtlasWord(x, y, isColor) {
    return ((x & 0xfff) | ((y & 0xfff) << 12) | (1 << 24) | (isColor ? (1 << 25) : 0)) >>> 0;
  }

  /**
   * WebGL2 dynamic RGBA8 glyph texture atlas with O(1) typed-array caches for ASCII and geometric glyphs.
   */
  function createGlyphAtlas({ gl, drawGeometricCell, maxTexSize = MAX_ATLAS_DIM }) {
    const tex = gl.createTexture();
    const maxDim = Math.min(MAX_ATLAS_DIM, Math.max(512, maxTexSize || MAX_ATLAS_DIM));
    // Keep scratch1/scratch2 GPU-backed (no willReadFrequently) for fast Windows D3D11/ANGLE texSubImage2D.
    // Use a separate lazy CPU probe canvas ONLY for rare potential color emoji detection.
    const scratch1 = document.createElement('canvas');
    const scratch2 = document.createElement('canvas');
    const sCtx1 = scratch1.getContext('2d');
    const sCtx2 = scratch2.getContext('2d');
    let probeCanvas = null;
    let probeCtx = null;

    function detectEmojiColor(sourceCanvas, pw, ph) {
      if (!probeCanvas) {
        probeCanvas = document.createElement('canvas');
        probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!probeCtx) return false;
      if (probeCanvas.width !== pw || probeCanvas.height !== ph) {
        probeCanvas.width = pw;
        probeCanvas.height = ph;
      }
      probeCtx.clearRect(0, 0, pw, ph);
      probeCtx.drawImage(sourceCanvas, 0, 0);
      return detectColorCanvas(probeCtx, pw, ph);
    }

    const asciiCache = new Int32Array(4 * 128);
    const geoBoxCache = new Int32Array(160);      // U+2500..U+259F
    const geoBrailleCache = new Int32Array(256);  // U+2800..U+28FF
    const geoPowerlineCache = new Int32Array(4);  // U+E0B0..U+E0B3
    // 4096-entry open-addressed direct-mapped fast cache for CJK / single-codepoint Unicode (zero Map hash, zero getChars() on hit).
    const FAST_MASK = 4095;
    const fastKeys = new Int32Array(4096);
    const fastVals = new Int32Array(4096);
    const unicodeCache = new Map();               // key: fontIdx * 0x200000 + code + (cols===2 ? 0x10000000 : 0)
    const clusterCache = new Map();               // key: `${fontIdx}|${cols}|${chars}`

    let slotW = 8;
    let slotH = 16;
    let cellW = 8;
    let cellH = 16;
    let dpr = 1;
    let fonts = ['13px monospace', '700 13px monospace', 'italic 13px monospace', 'italic 700 13px monospace'];
    let baselineOffset = 12;
    let allocator = createAtlasAllocator(slotW, slotH, INITIAL_ATLAS_DIM, maxDim);
    let atlasSize = 0;

    function clearCaches() {
      asciiCache.fill(0);
      geoBoxCache.fill(0);
      geoBrailleCache.fill(0);
      geoPowerlineCache.fill(0);
      fastKeys.fill(0);
      fastVals.fill(0);
      unicodeCache.clear();
      clusterCache.clear();
    }

    function allocateTexture(size) {
      atlasSize = size;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    function prewarmRegularAscii() {
      // Pre-rasterize all 94 printable ASCII chars (0x21..0x7E) into one batched strip upload per shelf row.
      const strip = document.createElement('canvas');
      const sCtx = strip.getContext('2d');
      if (!sCtx) return;
      const perRow = Math.floor(atlasSize / slotW);
      if (perRow <= 0) return;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

      let code = 0x21;
      while (code <= 0x7E) {
        const count = Math.min(perRow, 0x7E - code + 1);
        const first = allocator.alloc(1);
        if (first.action !== 'ok') return;
        const startX = first.x;
        const startY = first.y;
        let placed = 1;
        while (placed < count) {
          const next = allocator.alloc(1);
          if (next.action !== 'ok' || next.y !== startY) break;
          placed += 1;
        }
        const stripW = placed * slotW;
        if (strip.width !== stripW || strip.height !== slotH) {
          strip.width = stripW;
          strip.height = slotH;
        }
        sCtx.setTransform(1, 0, 0, 1, 0, 0);
        sCtx.clearRect(0, 0, stripW, slotH);
        sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sCtx.font = fonts[0];
        sCtx.textBaseline = 'alphabetic';
        sCtx.fillStyle = '#ffffff';
        sCtx.globalAlpha = 1;
        for (let i = 0; i < placed; i += 1) {
          const c = code + i;
          sCtx.fillText(ASCII_STR[c], (i * slotW) / dpr, baselineOffset);
          asciiCache[c] = packAtlasWord(startX + i * slotW, startY, false);
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, startX, startY, gl.RGBA, gl.UNSIGNED_BYTE, strip);
        code += placed;
      }
    }

    function configure(params) {
      slotW = Math.max(1, params.slotW);
      slotH = Math.max(1, params.slotH);
      cellW = params.cellW;
      cellH = params.cellH;
      dpr = params.dpr;
      fonts = params.fonts;
      baselineOffset = params.baselineOffset;

      scratch1.width = slotW;
      scratch1.height = slotH;
      scratch2.width = slotW * 2;
      scratch2.height = slotH;

      clearCaches();
      allocator = createAtlasAllocator(slotW, slotH, INITIAL_ATLAS_DIM, maxDim);
      allocateTexture(allocator.getSize());
      prewarmRegularAscii();
      atlas.didReset = true;
    }

    function allocSlot(cols) {
      let res = allocator.alloc(cols);
      if (res.action === 'grow') {
        clearCaches();
        allocator.reset(res.nextSize);
        allocateTexture(allocator.getSize());
        atlas.didReset = true;
        res = allocator.alloc(cols);
      } else if (res.action === 'reset') {
        clearCaches();
        allocator.reset();
        allocateTexture(allocator.getSize());
        atlas.didReset = true;
        res = allocator.alloc(cols);
      }
      return res;
    }

    function uploadScratch(cols, x, y) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, cols === 2 ? scratch2 : scratch1);
    }

    function rasterizeAscii(fontIdx, code) {
      const slot = allocSlot(1);
      if (slot.action !== 'ok') return 0;
      sCtx1.setTransform(1, 0, 0, 1, 0, 0);
      sCtx1.clearRect(0, 0, slotW, slotH);
      sCtx1.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx1.font = fonts[fontIdx];
      sCtx1.textBaseline = 'alphabetic';
      sCtx1.fillStyle = '#ffffff';
      sCtx1.globalAlpha = 1;
      sCtx1.fillText(ASCII_STR[code], 0, baselineOffset);
      uploadScratch(1, slot.x, slot.y);
      const word = packAtlasWord(slot.x, slot.y, false);
      asciiCache[(fontIdx << 7) | code] = word;
      return word;
    }

    function getAscii(fontIdx, code) {
      const hit = asciiCache[(fontIdx << 7) | code];
      return hit !== 0 ? hit : rasterizeAscii(fontIdx, code);
    }

    function getGeometric(code) {
      let cacheArr = null;
      let idx = 0;
      if (code >= 0x2500 && code <= 0x259F) {
        cacheArr = geoBoxCache;
        idx = code - 0x2500;
      } else if (code >= 0x2800 && code <= 0x28FF) {
        cacheArr = geoBrailleCache;
        idx = code - 0x2800;
      } else if (code >= 0xE0B0 && code <= 0xE0B3) {
        cacheArr = geoPowerlineCache;
        idx = code - 0xE0B0;
      } else {
        return 0;
      }
      const hit = cacheArr[idx];
      if (hit !== 0) return hit;

      const slot = allocSlot(1);
      if (slot.action !== 'ok') return 0;
      sCtx1.setTransform(1, 0, 0, 1, 0, 0);
      sCtx1.clearRect(0, 0, slotW, slotH);
      sCtx1.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx1.globalAlpha = 1;
      drawGeometricCell(sCtx1, code, 0, 0, slotW / dpr, slotH / dpr, '#ffffff', dpr, 1);
      uploadScratch(1, slot.x, slot.y);
      const word = packAtlasWord(slot.x, slot.y, false);
      cacheArr[idx] = word;
      return word;
    }

    function getUnicodeFast(fontIdx, code, cols) {
      const spanCols = cols === 2 ? 2 : 1;
      const numKey = ((spanCols === 2 ? 0x10000000 : 0) | (fontIdx << 21) | code) | 0;
      const slot = ((numKey ^ (numKey >>> 12)) & FAST_MASK);
      if (fastKeys[slot] === numKey) return fastVals[slot];
      const hit = unicodeCache.get(numKey);
      if (hit !== undefined) {
        fastKeys[slot] = numKey;
        fastVals[slot] = hit;
        return hit;
      }
      return 0;
    }

    function getGlyph(fontIdx, code, chars, cols) {
      const spanCols = cols === 2 ? 2 : 1;
      const isSingleCp = chars.length === 1 || (chars.length === 2 && code >= 0x10000);
      let numKey = 0;
      let strKey = '';
      if (isSingleCp) {
        numKey = ((spanCols === 2 ? 0x10000000 : 0) | (fontIdx << 21) | code) | 0;
        const fastSlot = ((numKey ^ (numKey >>> 12)) & FAST_MASK);
        if (fastKeys[fastSlot] === numKey) return fastVals[fastSlot];
        const hit = unicodeCache.get(numKey);
        if (hit !== undefined) {
          fastKeys[fastSlot] = numKey;
          fastVals[fastSlot] = hit;
          return hit;
        }
      } else {
        strKey = `${fontIdx}|${spanCols}|${chars}`;
        const hit = clusterCache.get(strKey);
        if (hit !== undefined) return hit;
      }

      const slot = allocSlot(spanCols);
      if (slot.action !== 'ok') return 0;
      const sCtx = spanCols === 2 ? sCtx2 : sCtx1;
      const pw = spanCols === 2 ? slotW * 2 : slotW;
      const spanW = spanCols * cellW;

      sCtx.setTransform(1, 0, 0, 1, 0, 0);
      sCtx.clearRect(0, 0, pw, slotH);
      sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx.font = fonts[fontIdx];
      sCtx.textBaseline = 'alphabetic';
      sCtx.fillStyle = '#ffffff';
      sCtx.globalAlpha = 1;

      const measured = sCtx.measureText(chars).width;
      if (measured <= spanW + 0.5) {
        sCtx.fillText(chars, Math.max(0, (spanW - measured) * 0.5), baselineOffset);
      } else {
        const scale = spanW / measured;
        sCtx.save();
        sCtx.translate(0, cellH * 0.5);
        sCtx.scale(scale, scale < 0.75 ? scale : 1);
        sCtx.fillText(chars, 0, baselineOffset - cellH * 0.5);
        sCtx.restore();
      }

      const isColor = mightBeColorEmoji(code, chars) ? detectEmojiColor(spanCols === 2 ? scratch2 : scratch1, pw, slotH) : false;
      uploadScratch(spanCols, slot.x, slot.y);
      const word = packAtlasWord(slot.x, slot.y, isColor);
      if (isSingleCp) {
        unicodeCache.set(numKey, word);
        const fastSlot = ((numKey ^ (numKey >>> 12)) & FAST_MASK);
        fastKeys[fastSlot] = numKey;
        fastVals[fastSlot] = word;
      } else {
        clusterCache.set(strKey, word);
      }
      return word;
    }

    const atlas = {
      didReset: false,
      texture: tex,
      getSlotW: () => slotW,
      getSlotH: () => slotH,
      getSize: () => atlasSize,
      configure,
      getAscii,
      getGeometric,
      getUnicodeFast,
      getGlyph,
      dispose() {
        clearCaches();
        try { gl.deleteTexture(tex); } catch { /* ignore */ }
      },
    };
    return atlas;
  }

  return {
    ASCII_STR,
    createAtlasAllocator,
    mightBeColorEmoji,
    packAtlasWord,
    createGlyphAtlas,
  };
}
