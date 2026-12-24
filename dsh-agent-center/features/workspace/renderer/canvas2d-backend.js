// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createCanvas2DBackendModule() {
  const ASCII_STR = new Array(128);
  for (let i = 0; i < 128; i += 1) ASCII_STR[i] = String.fromCharCode(i);

  function createCanvas2DBackend({
    canvas,
    colorUtils,
    canBatchAsciiCell,
    isGeometricChar,
    isHorizontalBatchGeo,
    drawGeometricCell,
    drawHorizontalBatchGeo,
    drawUnderline,
    computeSelectionColsForRow,
  }) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;

    const { ensureMinContrastInt } = colorUtils;
    let cols = 0;
    let rows = 0;
    let rowHashes = new Uint32Array(0);
    let rowHasHash = new Uint8Array(0);
    const wideWidths = new Map();
    let wideWidthKey = '';

    // Pre-allocated single-row scratch arrays (zero per-frame allocations).
    let cellBgHex = [];
    let cellFgHex = [];
    let cellGeoFgHex = [];
    let cellFontIdx = new Uint8Array(0);
    let cellAlpha = new Float32Array(0);
    let cellDeco = new Uint8Array(0);
    let cellCode = new Uint32Array(0);
    let cellWidthArr = new Uint8Array(0);
    let cellChars = [];

    function ensureCapacity(nextCols, nextRows) {
      if (nextCols === cols && nextRows === rows) return false;
      cols = nextCols;
      rows = nextRows;
      rowHashes = new Uint32Array(rows);
      rowHasHash = new Uint8Array(rows);
      cellBgHex = new Array(cols);
      cellFgHex = new Array(cols);
      cellGeoFgHex = new Array(cols);
      cellFontIdx = new Uint8Array(cols);
      cellAlpha = new Float32Array(cols);
      cellDeco = new Uint8Array(cols);
      cellCode = new Uint32Array(cols);
      cellWidthArr = new Uint8Array(cols);
      cellChars = new Array(cols);
      return true;
    }

    function invalidateHashes() {
      rowHasHash.fill(0);
    }

    function shiftRows(delta, layout) {
      if (delta === 0 || Math.abs(delta) >= rows) return false;
      const rowPx = layout.cellH * layout.dpr;
      // Allow up to 0.05px tolerance from DomRenderer CSS height rounding on Windows 1.25/1.5/1.75 DPR.
      if (Math.abs(rowPx - Math.round(rowPx)) >= 0.05) return false;
      const shiftPx = Math.round(Math.abs(delta) * rowPx);
      const copyH = layout.pixelHeight - shiftPx;
      if (copyH <= 0) return false;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (delta > 0) {
        ctx.drawImage(canvas, 0, shiftPx, layout.pixelWidth, copyH, 0, 0, layout.pixelWidth, copyH);
        rowHashes.copyWithin(0, delta, rows);
        rowHasHash.copyWithin(0, delta, rows);
        rowHasHash.fill(0, rows - delta, rows);
      } else {
        ctx.drawImage(canvas, 0, 0, layout.pixelWidth, copyH, 0, shiftPx, layout.pixelWidth, copyH);
        rowHashes.copyWithin(-delta, 0, rows + delta);
        rowHasHash.copyWithin(-delta, 0, rows + delta);
        rowHasHash.fill(0, 0, -delta);
      }
      return true;
    }

    function measureWideGlyph(fontCache, fontIdx, chars) {
      if (wideWidthKey !== fontCache.key) {
        wideWidthKey = fontCache.key;
        wideWidths.clear();
      }
      const key = `${fontIdx}|${chars}`;
      const hit = wideWidths.get(key);
      if (hit !== undefined) return hit;
      const w = ctx.measureText(chars).width;
      if (wideWidths.size > 1024) wideWidths.clear();
      wideWidths.set(key, w);
      return w;
    }

    function drawGlyph(fontCache, layout, fontIdx, chars, x, y, spanW, baselineY) {
      const measured = measureWideGlyph(fontCache, fontIdx, chars);
      if (measured <= spanW + 0.5) {
        ctx.fillText(chars, x + Math.max(0, (spanW - measured) * 0.5), baselineY);
        return;
      }
      const scale = spanW / measured;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, spanW, layout.cellH);
      ctx.clip();
      ctx.translate(x, y + layout.cellH * 0.5);
      ctx.scale(scale, scale < 0.75 ? scale : 1);
      ctx.fillText(chars, 0, baselineY - y - layout.cellH * 0.5);
      ctx.restore();
    }

    function paintRow(buf, row, sel, hoveredLink, metaHeld, cursorInfo, layout, fontCache, colorTables, theme, fullCleared, state, reusableCell) {
      const { cellW, cellH, dpr, width } = layout;
      const bufY = buf.viewportY + row;
      const line = buf.getLine(bufY);
      const defBgHex = colorTables.defaultBgHex;
      const defBgInt = colorTables.defaultBgInt;
      const defFgInt = colorTables.defaultFgInt;
      const defFgLiftedHex = colorTables.defaultFgLiftedHex;
      const defFgRawHex = colorTables.defaultFgHex;
      const palRgb = colorTables.paletteRgbInt;
      const palHex = colorTables.paletteHex;
      const palLiftedHex = colorTables.paletteLiftedHex;
      const contrastCache = colorTables.contrastIntCache;

      const selCols = computeSelectionColsForRow(sel, bufY, cols);
      const hasHover = metaHeld && hoveredLink && hoveredLink.bufY === bufY;
      const hasCursorRow = cursorInfo.visible && bufY === cursorInfo.bufY;

      // Single-pass cell extraction + FNV-1a row hash.
      let hash = 2166136261;
      hash = Math.imul(hash ^ (selCols ? (selCols.startCol * 512 + selCols.endCol) : 0), 16777619);
      hash = Math.imul(hash ^ (hasHover ? (hoveredLink.startCol * 512 + hoveredLink.endCol) : 0), 16777619);
      hash = Math.imul(hash ^ (hasCursorRow ? (cursorInfo.col * 16 + cursorInfo.modeCode) : 0), 16777619);

      let lastActiveCol = -1;
      let hasExplicitAnyBg = false;
      let hasStyle = false;
      let sFgMode = 0;
      let sFgRaw = 0;
      let sBgMode = 0;
      let sBgRaw = 0;
      let sFlags = 0;
      let cBgHex = defBgHex;
      let cFgHex = defFgLiftedHex;
      let cGeoFgHex = defFgRawHex;
      let cFontIdx = 0;
      let cAlpha = 1;
      let cDeco = 0;
      let cHashStyle = 0;

      if (line) {
        for (let col = 0; col < cols; col += 1) {
          const cell = line.getCell(col, reusableCell);
          if (!cell) {
            cellCode[col] = 0;
            cellWidthArr[col] = 1;
            cellBgHex[col] = defBgHex;
            cellDeco[col] = 0;
            continue;
          }
          const w = cell.getWidth();
          const code = cell.getCode();
          const isDef = cell.isAttributeDefault();
          cellWidthArr[col] = w;
          cellCode[col] = code;

          if (isDef) {
            cellBgHex[col] = defBgHex;
            cellFgHex[col] = defFgLiftedHex;
            cellGeoFgHex[col] = defFgRawHex;
            cellFontIdx[col] = 0;
            cellAlpha[col] = 1;
            cellDeco[col] = 0;
            if (code >= 0x21 && code <= 0x7E && w === 1) {
              cellChars[col] = ASCII_STR[code];
              lastActiveCol = col;
              hash = Math.imul(hash ^ code, 16777619);
            } else if (code === 0 || code === 0x20) {
              cellChars[col] = '';
              hash = Math.imul(hash ^ 32, 16777619);
            } else {
              const ch = cell.getChars();
              cellChars[col] = ch;
              if (ch) lastActiveCol = col;
              hash = Math.imul(hash ^ (code + (w << 21)), 16777619);
            }
          } else {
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
              cAlpha = dim ? 0.6 : 1;
              cDeco = (ul ? 1 : 0) | (st ? 2 : 0) | (ol ? 4 : 0) | (invis ? 8 : 0);

              let rawFgInt = defFgInt;
              let fgPalIdx = -1;
              if (cell.isFgRGB()) rawFgInt = fgRaw & 0xffffff;
              else if (cell.isFgPalette()) {
                fgPalIdx = (bold && fgRaw >= 0 && fgRaw < 8) ? fgRaw + 8 : fgRaw;
                rawFgInt = fgPalIdx >= 0 && fgPalIdx < 256 ? palRgb[fgPalIdx] : defFgInt;
              }
              let rawBgInt = defBgInt;
              let hasExpBg = false;
              let bgPalIdx = -1;
              if (cell.isBgRGB()) { rawBgInt = bgRaw & 0xffffff; hasExpBg = true; }
              else if (cell.isBgPalette()) {
                bgPalIdx = bgRaw;
                rawBgInt = bgPalIdx >= 0 && bgPalIdx < 256 ? palRgb[bgPalIdx] : defBgInt;
                hasExpBg = true;
              }
              if (inv) {
                const tmp = rawFgInt; rawFgInt = rawBgInt; rawBgInt = tmp;
                hasExpBg = true; fgPalIdx = -1; bgPalIdx = -1;
              }
              cBgHex = !hasExpBg ? defBgHex : (bgPalIdx >= 0 && bgPalIdx < 256 ? palHex[bgPalIdx] : colorTables.rgbToHexCached(rawBgInt));
              cGeoFgHex = fgPalIdx >= 0 && fgPalIdx < 256 ? palHex[fgPalIdx] : colorTables.rgbToHexCached(rawFgInt);
              if (!hasExpBg) {
                cFgHex = fgPalIdx >= 0 && fgPalIdx < 256 ? palLiftedHex[fgPalIdx]
                  : (rawFgInt === defFgInt ? defFgLiftedHex : colorTables.rgbToHexCached(ensureMinContrastInt(rawFgInt, defBgInt, 4.5, contrastCache)));
              } else {
                cFgHex = colorTables.rgbToHexCached(ensureMinContrastInt(rawFgInt, rawBgInt, 4.5, contrastCache));
              }
              cHashStyle = Math.imul(rawFgInt ^ (rawBgInt * 31) ^ (flags * 131), 2654435761);
            }

            cellBgHex[col] = cBgHex;
            cellFgHex[col] = cFgHex;
            cellGeoFgHex[col] = cGeoFgHex;
            cellFontIdx[col] = cFontIdx;
            cellAlpha[col] = cAlpha;
            cellDeco[col] = cDeco;
            if (cBgHex !== defBgHex) hasExplicitAnyBg = true;
            if (cDeco & 7) lastActiveCol = col;
            if (code >= 0x21 && code <= 0x7E && w === 1) {
              cellChars[col] = ASCII_STR[code];
              lastActiveCol = col;
            } else if (code === 0 || code === 0x20) {
              cellChars[col] = '';
            } else {
              const ch = cell.getChars();
              cellChars[col] = ch;
              if (ch) lastActiveCol = col;
            }
            hash = Math.imul(hash ^ (code ^ cHashStyle), 16777619);
          }
        }
      }

      const finalHash = hash >>> 0;
      if (!fullCleared && rowHasHash[row] && rowHashes[row] === finalHash) return false;
      rowHashes[row] = finalHash;
      rowHasHash[row] = 1;

      const y = Math.round(row * cellH * dpr) / dpr;
      const rowHeight = Math.round((row + 1) * cellH * dpr) / dpr - y;
      const px = Math.max(1, Math.round(dpr)) / dpr;

      // 1. Background
      if (!fullCleared) {
        if (state.fill !== defBgHex) { ctx.fillStyle = defBgHex; state.fill = defBgHex; }
        ctx.fillRect(0, y, width, rowHeight);
      }
      if (hasExplicitAnyBg) {
        let runBg = null;
        let runStart = 0;
        for (let col = 0; col <= cols; col += 1) {
          const bg = col < cols ? cellBgHex[col] : defBgHex;
          if (bg !== defBgHex) {
            if (runBg !== bg) {
              if (runBg !== null) {
                if (state.fill !== runBg) { ctx.fillStyle = runBg; state.fill = runBg; }
                const left = Math.round(runStart * cellW * dpr) / dpr;
                ctx.fillRect(left, y, Math.round(col * cellW * dpr) / dpr - left, rowHeight);
              }
              runBg = bg;
              runStart = col;
            }
          } else if (runBg !== null) {
            if (state.fill !== runBg) { ctx.fillStyle = runBg; state.fill = runBg; }
            const left = Math.round(runStart * cellW * dpr) / dpr;
            ctx.fillRect(left, y, Math.round(col * cellW * dpr) / dpr - left, rowHeight);
            runBg = null;
          }
        }
      }

      // 2. Selection
      if (selCols) {
        const selBg = theme.selectionBackground || 'rgba(127, 167, 247, 0.28)';
        if (state.fill !== selBg) { ctx.fillStyle = selBg; state.fill = selBg; }
        const left = Math.round(selCols.startCol * cellW * dpr) / dpr;
        ctx.fillRect(left, y, Math.round(selCols.endCol * cellW * dpr) / dpr - left, rowHeight);
      }

      // 3 & 4. Batched text, geometric glyphs, and decorations
      if (line && lastActiveCol >= 0) {
        const baselineY = y + fontCache.baselineOffset;
        const underlineY = Math.min(y + cellH - px, baselineY + Math.max(1, Math.round(1.5 * dpr) / dpr));
        const strikeY = Math.round((y + cellH * 0.52) * dpr) / dpr;
        const overlineY = Math.round((y + px) * dpr) / dpr;

        let textStr = '';
        let textStartCol = -1;
        let textFontIdx = 0;
        let textFg = '';
        let textAlpha = 1;
        let textSpaceRun = 0;
        let geoCode = 0;
        let geoStartCol = -1;
        let geoEndCol = -1;
        let geoFg = '';
        let geoAlpha = 1;
        let ulStart = -1; let ulEnd = -1; let ulFg = '';
        let stStart = -1; let stEnd = -1; let stFg = '';
        let olStart = -1; let olEnd = -1; let olFg = '';

        const setPaintState = (fIdx, fg, a) => {
          if (fIdx >= 0 && state.fontIdx !== fIdx) { ctx.font = fontCache.fonts[fIdx]; state.fontIdx = fIdx; }
          if (state.fill !== fg) { ctx.fillStyle = fg; state.fill = fg; }
          if (state.alpha !== a) { ctx.globalAlpha = a; state.alpha = a; }
        };
        const flushText = () => {
          if (!textStr) return;
          const trimmed = textSpaceRun > 0 ? textStr.slice(0, textStr.length - textSpaceRun) : textStr;
          if (trimmed) {
            setPaintState(textFontIdx, textFg, textAlpha);
            ctx.fillText(trimmed, textStartCol * cellW, baselineY);
          }
          textStr = ''; textStartCol = -1; textSpaceRun = 0;
        };
        const flushGeo = () => {
          if (!geoCode) return;
          drawHorizontalBatchGeo(ctx, geoCode, geoStartCol * cellW, y, (geoEndCol - geoStartCol) * cellW, rowHeight, cellW, geoFg, dpr, geoAlpha);
          state.fill = geoFg; state.alpha = geoAlpha;
          geoCode = 0; geoStartCol = -1; geoEndCol = -1;
        };
        const flushDecos = () => {
          if (ulStart < 0 && stStart < 0 && olStart < 0) return;
          if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
          if (ulStart >= 0) {
            drawUnderline(ctx, 'single', ulStart * cellW, underlineY, (ulEnd - ulStart) * cellW, ulFg, dpr);
            state.fill = ulFg; ulStart = -1;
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

        for (let col = 0; col <= lastActiveCol; col += 1) {
          const w = cellWidthArr[col];
          if (w === 0) continue;
          const code = cellCode[col];
          const chars = cellChars[col];
          const deco = cellDeco[col];
          const fg = cellFgHex[col];
          const alpha = cellAlpha[col];
          const fIdx = cellFontIdx[col];
          const spanEnd = col + w;

          if (deco & 1) {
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
            state.fill = ulFg; ulStart = -1;
          }
          if (deco & 2) {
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
          if (deco & 4) {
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

          if ((deco & 8) || !chars || code === 0 || code === 0x20) {
            flushGeo();
            if (textStr && textFontIdx === fIdx && textFg === fg && textAlpha === alpha
              && textSpaceRun < 3 && textStr.length < fontCache.maxBatchCols[fIdx]) {
              textStr += ' '; textSpaceRun += 1;
            } else {
              flushText();
            }
            continue;
          }

          if (canBatchAsciiCell(code, chars, w)) {
            flushGeo();
            if (textStr && textFontIdx === fIdx && textFg === fg && textAlpha === alpha
              && textStr.length < fontCache.maxBatchCols[fIdx]) {
              textStr += chars; textSpaceRun = 0;
            } else {
              flushText();
              textStr = chars; textStartCol = col; textFontIdx = fIdx;
              textFg = fg; textAlpha = alpha; textSpaceRun = 0;
            }
            continue;
          }

          flushText();
          const geo = chars.length === 1 && isGeometricChar(code);
          const geoColor = cellGeoFgHex[col];
          if (geo && isHorizontalBatchGeo(code)) {
            if (geoCode === code && geoEndCol === col && geoFg === geoColor && geoAlpha === alpha) {
              geoEndCol = col + 1;
            } else {
              flushGeo();
              geoCode = code; geoStartCol = col; geoEndCol = col + 1; geoFg = geoColor; geoAlpha = alpha;
            }
            continue;
          }
          flushGeo();
          const x = col * cellW;
          const spanW = w * cellW;
          if (geo && drawGeometricCell(ctx, code, x, y, spanW, rowHeight, geoColor, dpr, alpha)) {
            state.fill = geoColor; state.alpha = alpha;
            continue;
          }
          setPaintState(fIdx, fg, alpha);
          drawGlyph(fontCache, layout, fIdx, chars, x, y, spanW, baselineY);
        }
        flushText();
        flushGeo();
        flushDecos();
        if (state.alpha !== 1) { ctx.globalAlpha = 1; state.alpha = 1; }
      }

      // Hover link underline
      if (hasHover) {
        const linkColor = theme.blue || '#2f62d9';
        drawUnderline(ctx, 'single', hoveredLink.startCol * cellW, y + cellH - 2, (hoveredLink.endCol - hoveredLink.startCol) * cellW, linkColor, dpr);
        state.fill = linkColor;
      }

      // 5. Cursor
      if (hasCursorRow) {
        const cx = cursorInfo.col;
        const cursorW = (cursorInfo.endCol - cx) * cellW;
        const x = cx * cellW;
        const cursorColor = colorTables.cursorHex;
        if (cursorInfo.modeCode === 4) {
          ctx.strokeStyle = cursorColor;
          ctx.lineWidth = px;
          ctx.strokeRect(x + px / 2, y + px / 2, cursorW - px, cellH - px);
        } else if (cursorInfo.modeCode === 2) {
          ctx.fillStyle = cursorColor; state.fill = cursorColor;
          ctx.fillRect(x, y + 1, Math.max(2, Math.round(2 * dpr)) / dpr, cellH - 2);
        } else if (cursorInfo.modeCode === 3) {
          const hPx = Math.max(2, Math.round(2 * dpr)) / dpr;
          ctx.fillStyle = cursorColor; state.fill = cursorColor;
          ctx.fillRect(x, y + cellH - hPx, cursorW, hPx);
        } else if (cursorInfo.modeCode === 1) {
          ctx.fillStyle = cursorColor; state.fill = cursorColor;
          ctx.fillRect(x, y, cursorW, cellH);
          const cursorCell = line?.getCell(cx, reusableCell);
          const ch = cursorCell?.getChars();
          const code = cursorCell?.getCode() || 0;
          if (cursorCell && ch && ch !== ' ' && !cursorCell.isInvisible()) {
            const invFg = colorTables.cursorInvFgHex;
            if (ch.length === 1 && isGeometricChar(code) && drawGeometricCell(ctx, code, x, y, cursorW, cellH, invFg, dpr, 1)) {
              state.fill = invFg;
            } else {
              const fIdx = (cursorCell.isBold() ? 1 : 0) | (cursorCell.isItalic() ? 2 : 0);
              ctx.fillStyle = invFg; state.fill = invFg;
              if (state.fontIdx !== fIdx) { ctx.font = fontCache.fonts[fIdx]; state.fontIdx = fIdx; }
              drawGlyph(fontCache, layout, fIdx, ch, x, y, cursorW, y + fontCache.baselineOffset);
            }
          }
        }
      }
      return true;
    }

    return {
      kind: '2d',
      ctx,
      ensureCapacity,
      invalidateHashes,
      shiftRows,
      beginFrame(layout, colorTables, dirtyAll) {
        ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
        ctx.textBaseline = 'alphabetic';
        ctx.globalAlpha = 1;
        const state = { fontIdx: -1, fill: '', alpha: 1 };
        if (dirtyAll) {
          ctx.fillStyle = colorTables.defaultBgHex;
          state.fill = colorTables.defaultBgHex;
          ctx.fillRect(0, 0, layout.width, layout.height);
        }
        return state;
      },
      paintRow,
      dispose() {
        wideWidths.clear();
      },
    };
  }

  return { createCanvas2DBackend };
}
