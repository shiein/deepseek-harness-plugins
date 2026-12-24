// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createWebGLBackendModule() {
  const VERT_SRC = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec4 aCell;
uniform int uCols;
uniform int uRows;
uniform int uRowOffset;
uniform vec2 uCellSize;
uniform vec2 uCanvasSize;
flat out vec4 vBg;
flat out vec4 vFg;
flat out ivec2 vAtlasOrigin;
flat out int vGlyphFlags;
flat out int vDeco;
flat out vec2 vCellPxSize;
out vec2 vLocalPx;
out float vGlobalX;
vec4 unpackAbgr(uint c) {
  return vec4(
    float(c & 255u),
    float((c >> 8u) & 255u),
    float((c >> 16u) & 255u),
    float((c >> 24u) & 255u)
  ) * (1.0 / 255.0);
}
void main() {
  int col = gl_InstanceID % uCols;
  int vboRow = gl_InstanceID / uCols;
  int row = vboRow - uRowOffset;
  if (row < 0) row += uRows;
  float x0 = floor(float(col) * uCellSize.x + 0.5);
  float x1 = floor(float(col + 1) * uCellSize.x + 0.5);
  float y0 = floor(float(row) * uCellSize.y + 0.5);
  float y1 = floor(float(row + 1) * uCellSize.y + 0.5);
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 px = vec2(mix(x0, x1, corner.x), mix(y0, y1, corner.y));
  vec2 ndc = (px / uCanvasSize) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vBg = unpackAbgr(aCell.x);
  vFg = unpackAbgr(aCell.y);
  uint ap = aCell.z;
  vAtlasOrigin = ivec2(int(ap & 4095u), int((ap >> 12u) & 4095u));
  vGlyphFlags = int((ap >> 24u) & 3u);
  vDeco = int(aCell.w);
  vCellPxSize = vec2(x1 - x0, y1 - y0);
  vLocalPx = corner * vCellPxSize;
  vGlobalX = px.x;
}`;

  const FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;
uniform ivec2 uSlotSize;
uniform vec4 uSelectionBg;
uniform vec4 uCursorColor;
uniform vec4 uCursorInvFg;
uniform vec4 uLinkColor;
uniform float uPx;
uniform float uThickPx;
uniform float uUnderlineY;
uniform float uStrikeY;
uniform float uDpr;
flat in vec4 vBg;
flat in vec4 vFg;
flat in ivec2 vAtlasOrigin;
flat in int vGlyphFlags;
flat in int vDeco;
flat in vec2 vCellPxSize;
in vec2 vLocalPx;
in float vGlobalX;
out vec4 outColor;
void main() {
  int deco = vDeco;
  if ((vGlyphFlags | deco) == 0) {
    outColor = vec4(vBg.rgb, 1.0);
    return;
  }
  vec3 color = vBg.rgb;
  vec3 fgRgb = vFg.rgb;
  float fgAlpha = vFg.a;
  int cursorMode = (deco >> 7) & 7;
  if (deco != 0) {
    if ((deco & 32) != 0) {
      color = mix(color, uSelectionBg.rgb, uSelectionBg.a);
    }
    if (cursorMode == 1) {
      color = uCursorColor.rgb;
      fgRgb = uCursorInvFg.rgb;
      fgAlpha = 1.0;
    }
  }
  if ((vGlyphFlags & 1) != 0) {
    ivec2 lp = clamp(ivec2(floor(vLocalPx)), ivec2(0), uSlotSize - ivec2(1));
    vec4 tex = texelFetch(uAtlas, vAtlasOrigin + lp, 0);
    if (tex.a > 0.001) {
      if ((vGlyphFlags & 2) != 0) {
        color = mix(color, tex.rgb, tex.a * fgAlpha);
      } else {
        color = mix(color, fgRgb, tex.a * fgAlpha);
      }
    }
  }
  if (deco != 0) {
    float lx = vLocalPx.x;
    float ly = vLocalPx.y;
    int ulStyle = deco & 7;
    if (ulStyle != 0) {
      bool hit = false;
      if (ulStyle == 1) {
        hit = (ly >= uUnderlineY && ly < uUnderlineY + uPx);
      } else if (ulStyle == 2) {
        hit = (ly >= uUnderlineY && ly < uUnderlineY + uPx)
           || (ly >= uUnderlineY + 2.0 * uPx && ly < uUnderlineY + 3.0 * uPx);
      } else if (ulStyle == 3) {
        float amp = 1.5 * uDpr;
        float cy = uUnderlineY + amp + sin(vGlobalX * (3.14159265 / (3.0 * uDpr))) * amp;
        hit = abs(ly - cy) <= uPx * 0.65;
      } else if (ulStyle == 4) {
        hit = (ly >= uUnderlineY && ly < uUnderlineY + uPx) && (int(floor(vGlobalX / uPx)) % 3 == 0);
      } else if (ulStyle == 5) {
        hit = (ly >= uUnderlineY && ly < uUnderlineY + uPx) && (int(floor(vGlobalX / uPx)) % 6 < 4);
      }
      if (hit) color = fgRgb;
    }
    if ((deco & 8) != 0 && ly >= uStrikeY && ly < uStrikeY + uPx) color = fgRgb;
    if ((deco & 16) != 0 && ly < uPx) color = fgRgb;
    if ((deco & 64) != 0 && ly >= vCellPxSize.y - 2.0 * uPx && ly < vCellPxSize.y - uPx) color = uLinkColor.rgb;
    if (cursorMode == 2) {
      if (lx < uThickPx && ly >= uPx && ly < vCellPxSize.y - uPx) color = uCursorColor.rgb;
    } else if (cursorMode == 3) {
      if (ly >= vCellPxSize.y - uThickPx) color = uCursorColor.rgb;
    } else if (cursorMode == 4) {
      bool top = ly < uPx;
      bool bot = ly >= vCellPxSize.y - uPx;
      bool left = ((deco & 2048) == 0) && (lx < uPx);
      bool right = ((deco & 1024) == 0) && (lx >= vCellPxSize.x - uPx);
      if (top || bot || left || right) color = uCursorColor.rgb;
    }
  }
  outColor = vec4(color, 1.0);
}`;

  function compileShader(gl, type, source) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  function createWebGLBackend({ canvas, colorUtils, glyphAtlasMod, drawGeometricCell, isGeometricChar, onContextLost }) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'low-power',
        failIfMajorPerformanceCaveat: true,
      });
    } catch {
      return null;
    }
    if (!gl) return null;

    const program = createProgram(gl);
    if (!program) return null;

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, 16, 0);
    gl.vertexAttribDivisor(0, 1);

    const u = {
      cols: gl.getUniformLocation(program, 'uCols'),
      rows: gl.getUniformLocation(program, 'uRows'),
      rowOffset: gl.getUniformLocation(program, 'uRowOffset'),
      cellSize: gl.getUniformLocation(program, 'uCellSize'),
      canvasSize: gl.getUniformLocation(program, 'uCanvasSize'),
      atlas: gl.getUniformLocation(program, 'uAtlas'),
      slotSize: gl.getUniformLocation(program, 'uSlotSize'),
      selectionBg: gl.getUniformLocation(program, 'uSelectionBg'),
      cursorColor: gl.getUniformLocation(program, 'uCursorColor'),
      cursorInvFg: gl.getUniformLocation(program, 'uCursorInvFg'),
      linkColor: gl.getUniformLocation(program, 'uLinkColor'),
      px: gl.getUniformLocation(program, 'uPx'),
      thickPx: gl.getUniformLocation(program, 'uThickPx'),
      underlineY: gl.getUniformLocation(program, 'uUnderlineY'),
      strikeY: gl.getUniformLocation(program, 'uStrikeY'),
      dpr: gl.getUniformLocation(program, 'uDpr'),
    };

    gl.useProgram(program);
    gl.uniform1i(u.atlas, 0);

    const atlas = glyphAtlasMod.createGlyphAtlas({
      gl,
      drawGeometricCell,
      maxTexSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    });

    const { packAbgr, ensureMinContrastInt } = colorUtils;
    let cols = 0;
    let rows = 0;
    let rowRingOffset = 0;
    let rowOffsetDirty = true;
    let cellData = new Uint32Array(0);
    let dirtyVboMask = new Uint8Array(0);
    let anyRowDirty = false;
    let uniformsDirty = true;
    let atlasKey = '';
    let lost = false;

    const handleLost = (event) => {
      event.preventDefault();
      lost = true;
      onContextLost?.();
    };
    canvas.addEventListener('webglcontextlost', handleLost);

    function ensureCapacity(nextCols, nextRows) {
      if (nextCols === cols && nextRows === rows && cellData.length === nextCols * nextRows * 4) return false;
      cols = nextCols;
      rows = nextRows;
      rowRingOffset = 0;
      rowOffsetDirty = true;
      cellData = new Uint32Array(cols * rows * 4);
      dirtyVboMask = new Uint8Array(rows);
      dirtyVboMask.fill(1);
      anyRowDirty = true;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, cellData.byteLength, gl.DYNAMIC_DRAW);
      uniformsDirty = true;
      return true;
    }

    function syncAtlas(layout, fontCache) {
      const slotW = Math.max(1, Math.ceil(layout.cellW * layout.dpr));
      const slotH = Math.max(1, Math.ceil(layout.cellH * layout.dpr));
      // Key by font + physical slot dimensions only (not fractional CSS cellW/cellH),
      // so +/-1 col window resize on Windows fractional DPR (1.25/1.5/1.75) never rebuilds the atlas.
      const key = `${fontCache.atlasFontKey}|${slotW}x${slotH}`;
      if (key === atlasKey) return false;
      atlasKey = key;
      atlas.configure({
        slotW,
        slotH,
        cellW: layout.cellW,
        cellH: layout.cellH,
        dpr: layout.dpr,
        fonts: fontCache.fonts,
        baselineOffset: fontCache.baselineOffset,
      });
      uniformsDirty = true;
      return true;
    }

    function shiftRows(delta) {
      if (delta === 0 || Math.abs(delta) >= rows) return false;
      rowRingOffset = (rowRingOffset + delta) % rows;
      if (rowRingOffset < 0) rowRingOffset += rows;
      rowOffsetDirty = true;
      return true;
    }

    function isUnambiguousBmpCode(code) {
      return (code >= 0x2010 && code <= 0x27BF && code !== 0x200D && code !== 0x20E3)
        || (code >= 0x3000 && code <= 0x9FFF)
        || (code >= 0xAC00 && code <= 0xD7AF)
        || (code >= 0xFF00 && code <= 0xFFEF);
    }

    function packRow(buf, row, sel, hoveredLink, metaHeld, cursorInfo, colorTables, reusableCell, cellPxW = 0) {
      const bufY = buf.viewportY + row;
      const line = buf.getLine(bufY);
      let vboRow = row + rowRingOffset;
      if (vboRow >= rows) vboRow -= rows;
      const rowOffset = vboRow * cols * 4;
      const slotW = atlas.getSlotW();
      const useExactWideStep = cellPxW > 0 && Math.abs(cellPxW - slotW) > 1e-3;

      const defBgAbgr = colorTables.defaultBgAbgr;
      const defBgInt = colorTables.defaultBgInt;
      const defFgInt = colorTables.defaultFgInt;
      const defFgLiftedAbgr = colorTables.defaultFgLiftedAbgr;
      const defFgRawAbgr = colorTables.defaultFgRawAbgr;
      const palRgb = colorTables.paletteRgbInt;
      const palAbgr = colorTables.paletteAbgr;
      const palAbgrDim = colorTables.paletteAbgrDim;
      const palLiftedAbgr = colorTables.paletteLiftedAbgr;
      const palLiftedAbgrDim = colorTables.paletteLiftedAbgrDim;
      const contrastCache = colorTables.contrastIntCache;

      let selStart = -1;
      let selEnd = -1;
      if (sel && sel.start && sel.end && bufY >= sel.start.y && bufY <= sel.end.y) {
        selStart = bufY === sel.start.y ? Math.max(0, sel.start.x) : 0;
        selEnd = bufY === sel.end.y ? Math.min(cols, sel.end.x) : cols;
      }
      const hasHover = metaHeld && hoveredLink && hoveredLink.bufY === bufY;
      const hoverStart = hasHover ? hoveredLink.startCol : -1;
      const hoverEnd = hasHover ? hoveredLink.endCol : -1;

      const hasCursorRow = cursorInfo.visible && bufY === cursorInfo.bufY;
      const cursorCol = hasCursorRow ? cursorInfo.col : -1;
      const cursorEndCol = hasCursorRow ? cursorInfo.endCol : -1;
      const cursorModeCode = hasCursorRow ? cursorInfo.modeCode : 0;
      const cursorIsWide = cursorEndCol > cursorCol + 1;

      let changed = false;
      if (!line) {
        for (let col = 0; col < cols; col += 1) {
          const off = rowOffset + (col << 2);
          let deco = (col >= selStart && col < selEnd) ? 32 : 0;
          if (col >= hoverStart && col < hoverEnd) deco |= 64;
          if (col === cursorCol) deco |= (cursorModeCode << 7);
          if (cellData[off] !== defBgAbgr || cellData[off + 1] !== 0 || cellData[off + 2] !== 0 || cellData[off + 3] !== deco) {
            cellData[off] = defBgAbgr;
            cellData[off + 1] = 0;
            cellData[off + 2] = 0;
            cellData[off + 3] = deco;
            changed = true;
          }
        }
        if (changed) {
          dirtyVboMask[vboRow] = 1;
          anyRowDirty = true;
        }
        return changed;
      }

      // Consecutive styled-cell run cache (skips 95%+ of color & contrast computations).
      let hasStyle = false;
      let sFgMode = 0;
      let sFgRaw = 0;
      let sBgMode = 0;
      let sBgRaw = 0;
      let sFlags = 0;
      let cBgAbgr = defBgAbgr;
      let cFgLiftedAbgr = defFgLiftedAbgr;
      let cFgRawAbgr = defFgRawAbgr;
      let cFontIdx = 0;
      let cDecoBase = 0;
      let cInvisible = false;
      let cDim = false;

      let rightGlyphWord = 0;
      let rightGlyphFg = 0;
      let hasRightHalf = false;

      for (let col = 0; col < cols; col += 1) {
        const off = rowOffset + (col << 2);
        const cell = line.getCell(col, reusableCell);
        let baseDeco = (col >= selStart && col < selEnd) ? 32 : 0;
        if (col >= hoverStart && col < hoverEnd) baseDeco |= 64;
        if (hasCursorRow && col >= cursorCol && col < cursorEndCol) {
          if (cursorModeCode === 2) {
            if (col === cursorCol) baseDeco |= (2 << 7);
          } else {
            baseDeco |= (cursorModeCode << 7);
            if (cursorModeCode === 4 && cursorIsWide) {
              baseDeco |= (col === cursorCol ? 1024 : 2048);
            }
          }
        }

        if (!cell) {
          hasRightHalf = false;
          if (cellData[off] !== defBgAbgr || cellData[off + 1] !== 0 || cellData[off + 2] !== 0 || cellData[off + 3] !== baseDeco) {
            cellData[off] = defBgAbgr;
            cellData[off + 1] = 0;
            cellData[off + 2] = 0;
            cellData[off + 3] = baseDeco;
            changed = true;
          }
          continue;
        }

        const cellWidth = cell.getWidth();
        const isDef = cell.isAttributeDefault();
        let bgAbgr = defBgAbgr;
        let fgAbgr = defFgLiftedAbgr;
        let fgGeoAbgr = defFgRawAbgr;
        let fontIdx = 0;
        let deco = baseDeco;
        let invisible = false;
        let isDim = false;

        if (!isDef) {
          const fgMode = cell.getFgColorMode();
          const bgMode = cell.getBgColorMode();
          const fgRaw = cell.getFgColor();
          const bgRaw = cell.getBgColor();
          const bold = cell.isBold() ? 1 : 0;
          const italic = cell.isItalic() ? 2 : 0;
          const dim = cell.isDim() ? 4 : 0;
          const inv = cell.isInverse() ? 8 : 0;
          const ul = cell.isUnderline() ? 16 : 0;
          const st = cell.isStrikethrough() ? 32 : 0;
          const ol = cell.isOverline() ? 64 : 0;
          const invis = cell.isInvisible() ? 128 : 0;
          const flags = bold | italic | dim | inv | ul | st | ol | invis;

          if (!hasStyle || fgMode !== sFgMode || fgRaw !== sFgRaw || bgMode !== sBgMode || bgRaw !== sBgRaw || flags !== sFlags) {
            hasStyle = true;
            sFgMode = fgMode;
            sFgRaw = fgRaw;
            sBgMode = bgMode;
            sBgRaw = bgRaw;
            sFlags = flags;
            cFontIdx = bold | italic;
            cDim = dim !== 0;
            cInvisible = invis !== 0;
            cDecoBase = (ul ? 1 : 0) | (st ? 8 : 0) | (ol ? 16 : 0);

            const alphaByte = cDim ? 153 : 255;
            let rawFgInt = defFgInt;
            let fgPalIdx = -1;
            if (cell.isFgRGB()) {
              rawFgInt = fgRaw & 0xffffff;
            } else if (cell.isFgPalette()) {
              fgPalIdx = (bold && fgRaw >= 0 && fgRaw < 8) ? fgRaw + 8 : fgRaw;
              rawFgInt = fgPalIdx >= 0 && fgPalIdx < 256 ? palRgb[fgPalIdx] : defFgInt;
            }

            let rawBgInt = defBgInt;
            let hasExpBg = false;
            let bgPalIdx = -1;
            if (cell.isBgRGB()) {
              rawBgInt = bgRaw & 0xffffff;
              hasExpBg = true;
            } else if (cell.isBgPalette()) {
              bgPalIdx = bgRaw;
              rawBgInt = bgPalIdx >= 0 && bgPalIdx < 256 ? palRgb[bgPalIdx] : defBgInt;
              hasExpBg = true;
            }

            if (inv) {
              const tmp = rawFgInt;
              rawFgInt = rawBgInt;
              rawBgInt = tmp;
              hasExpBg = true;
              fgPalIdx = -1;
              bgPalIdx = -1;
            }

            cBgAbgr = !hasExpBg ? defBgAbgr : (bgPalIdx >= 0 && bgPalIdx < 256 ? palAbgr[bgPalIdx] : packAbgr(rawBgInt, 255));
            cFgRawAbgr = fgPalIdx >= 0 && fgPalIdx < 256
              ? (cDim ? palAbgrDim[fgPalIdx] : palAbgr[fgPalIdx])
              : packAbgr(rawFgInt, alphaByte);

            if (!hasExpBg) {
              if (fgPalIdx >= 0 && fgPalIdx < 256) {
                cFgLiftedAbgr = cDim ? palLiftedAbgrDim[fgPalIdx] : palLiftedAbgr[fgPalIdx];
              } else if (rawFgInt === defFgInt) {
                cFgLiftedAbgr = cDim ? colorTables.defaultFgLiftedAbgrDim : defFgLiftedAbgr;
              } else {
                cFgLiftedAbgr = packAbgr(ensureMinContrastInt(rawFgInt, defBgInt, 4.5, contrastCache), alphaByte);
              }
            } else {
              cFgLiftedAbgr = packAbgr(ensureMinContrastInt(rawFgInt, rawBgInt, 4.5, contrastCache), alphaByte);
            }
          }
          bgAbgr = cBgAbgr;
          fgAbgr = cFgLiftedAbgr;
          fgGeoAbgr = cFgRawAbgr;
          fontIdx = cFontIdx;
          deco |= cDecoBase;
          invisible = cInvisible;
          isDim = cDim;
        }

        let atlasWord = 0;
        let outFg = fgAbgr;

        if (cellWidth === 0) {
          // Trailing half of a 2-column wide glyph: sample right half of the wide atlas slot.
          if (hasRightHalf) {
            atlasWord = rightGlyphWord;
            outFg = rightGlyphFg;
            hasRightHalf = false;
          }
        } else {
          hasRightHalf = false;
          if (!invisible) {
            const code = cell.getCode();
            if (code >= 0x21 && code <= 0x7E && cellWidth === 1) {
              // Fast path: printable ASCII without calling cell.getChars()
              atlasWord = atlas.getAscii(fontIdx, code);
            } else if (code !== 0 && code !== 0x20) {
              if (cellWidth === 1 && isGeometricChar(code)) {
                outFg = fgGeoAbgr;
                if (code === 0x2588 && !isDim && !(hasCursorRow && col === cursorCol)) {
                  bgAbgr = fgGeoAbgr;
                  atlasWord = 0;
                } else if (code !== 0x2800) {
                  atlasWord = atlas.getGeometric(code);
                }
              } else {
                let word = isUnambiguousBmpCode(code) ? atlas.getUnicodeFast(fontIdx, code, cellWidth) : 0;
                if (word === 0) {
                  const chars = cell.getChars();
                  if (chars && chars !== ' ') {
                    word = atlas.getGlyph(fontIdx, code, chars, cellWidth);
                  }
                }
                atlasWord = word;
                if (cellWidth === 2 && word !== 0) {
                  // On Windows fractional DPR (e.g. cellPxW = 9.75), match exact snapped left-cell width
                  // so the right half of a CJK/emoji glyph continues seamlessly with zero 1px cut.
                  const leftStep = useExactWideStep
                    ? Math.max(1, Math.min(slotW, Math.round((col + 1) * cellPxW) - Math.round(col * cellPxW)))
                    : slotW;
                  rightGlyphWord = (word + leftStep) >>> 0;
                  rightGlyphFg = outFg;
                  hasRightHalf = true;
                }
              }
            }
          }
        }

        if (cellData[off] !== bgAbgr || cellData[off + 1] !== outFg || cellData[off + 2] !== atlasWord || cellData[off + 3] !== deco) {
          cellData[off] = bgAbgr;
          cellData[off + 1] = outFg;
          cellData[off + 2] = atlasWord;
          cellData[off + 3] = deco;
          changed = true;
        }
      }

      if (changed) {
        dirtyVboMask[vboRow] = 1;
        anyRowDirty = true;
      }
      return changed;
    }

    function commit(layout, fontCache, colorTables, forceDraw) {
      if (lost || cols <= 0 || rows <= 0) return false;
      if (!anyRowDirty && !rowOffsetDirty && !uniformsDirty && !forceDraw) return false;

      if (anyRowDirty) {
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        const rowStrideWords = cols * 4;
        const rowStrideBytes = cols * 16;
        let firstDirty = -1;
        let lastDirty = -1;
        let spanCount = 0;
        let inSpan = false;
        for (let r = 0; r < rows; r += 1) {
          if (dirtyVboMask[r]) {
            if (firstDirty < 0) firstDirty = r;
            lastDirty = r;
            if (!inSpan) { spanCount += 1; inSpan = true; }
          } else {
            inSpan = false;
          }
        }
        if (spanCount === 1 || spanCount > 2) {
          dirtyVboMask.fill(0, firstDirty, lastDirty + 1);
          gl.bufferSubData(
            gl.ARRAY_BUFFER,
            firstDirty * rowStrideBytes,
            cellData.subarray(firstDirty * rowStrideWords, (lastDirty + 1) * rowStrideWords),
          );
        } else if (spanCount === 2) {
          let r = firstDirty;
          while (r <= lastDirty) {
            if (!dirtyVboMask[r]) { r += 1; continue; }
            const start = r;
            while (r <= lastDirty && dirtyVboMask[r]) {
              dirtyVboMask[r] = 0;
              r += 1;
            }
            gl.bufferSubData(
              gl.ARRAY_BUFFER,
              start * rowStrideBytes,
              cellData.subarray(start * rowStrideWords, r * rowStrideWords),
            );
          }
        }
        anyRowDirty = false;
      }

      if (uniformsDirty) {
        gl.viewport(0, 0, layout.pixelWidth, layout.pixelHeight);
        const bg = colorTables.bgFloat3;
        gl.clearColor(bg[0], bg[1], bg[2], 1);
        gl.useProgram(program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, atlas.texture);

        const dpr = layout.dpr;
        const px = Math.max(1, Math.round(dpr));
        const thickPx = Math.max(2, Math.round(2 * dpr));
        const cellPxH = layout.cellH * dpr;
        const baselinePx = fontCache.baselineOffset * dpr;
        const underlineY = Math.min(cellPxH - px, baselinePx + Math.max(px, Math.round(1.5 * dpr)));
        const strikeY = Math.round(cellPxH * 0.52);

        gl.uniform1i(u.cols, cols);
        gl.uniform1i(u.rows, rows);
        gl.uniform2f(u.cellSize, layout.cellW * dpr, cellPxH);
        gl.uniform2f(u.canvasSize, layout.pixelWidth, layout.pixelHeight);
        gl.uniform2i(u.slotSize, atlas.getSlotW(), atlas.getSlotH());
        gl.uniform4fv(u.selectionBg, colorTables.selectionFloat4);
        gl.uniform4fv(u.cursorColor, colorTables.cursorFloat4);
        gl.uniform4fv(u.cursorInvFg, colorTables.cursorInvFgFloat4);
        gl.uniform4fv(u.linkColor, colorTables.linkFloat4);
        gl.uniform1f(u.px, px);
        gl.uniform1f(u.thickPx, thickPx);
        gl.uniform1f(u.underlineY, underlineY);
        gl.uniform1f(u.strikeY, strikeY);
        gl.uniform1f(u.dpr, dpr);
        uniformsDirty = false;
        rowOffsetDirty = true;
      }

      if (rowOffsetDirty) {
        gl.uniform1i(u.rowOffset, rowRingOffset);
        rowOffsetDirty = false;
      }

      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cols * rows);
      return true;
    }

    return {
      kind: 'webgl2',
      atlas,
      ensureCapacity,
      syncAtlas,
      shiftRows,
      packRow,
      commit,
      markUniformsDirty() { uniformsDirty = true; },
      markAllDirty() { dirtyVboMask.fill(1); anyRowDirty = true; },
      isLost: () => lost,
      dispose() {
        canvas.removeEventListener('webglcontextlost', handleLost);
        atlas.dispose();
        try {
          gl.deleteBuffer(vbo);
          gl.deleteVertexArray(vao);
          gl.deleteProgram(program);
        } catch { /* ignore */ }
      },
    };
  }

  return { createWebGLBackend };
}
