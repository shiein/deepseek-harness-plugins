// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createTerminalThemeModule() {
  const STORAGE_KEY = 'dsh-agent-workspace:always-dark';
  const FALLBACK_FONT = 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, "PingFang SC", "Microsoft YaHei", monospace';

  // Exact WCAG-checked ANSI 16-color palettes from workspace-development.md Section 7.3.
  const ANSI_LIGHT = [
    '#24292f', '#c4322b', '#1a7f4b', '#8a6100',
    '#2f62d9', '#8b46c4', '#0f7685', '#6a7280',
    '#59616e', '#a8231d', '#136a3d', '#734f00',
    '#1f4fbd', '#7434ab', '#0a6170', '#3d4450',
  ];

  const ANSI_DARK = [
    '#5c6370', '#f2777a', '#7ccf97', '#e3b965',
    '#7fa7f7', '#c79bf2', '#6cc7d3', '#c9ced8',
    '#8b93a1', '#ff9a9c', '#9be3b2', '#f2cf87',
    '#a3c1ff', '#dab8fa', '#93dde6', '#f1f3f7',
  ];

  // Exact contrast-checked status colors from Section 7.2.
  const STATUS_COLORS = {
    light: {
      blocked: '#8a6100',
      error: '#c4322b',
      done: '#1a7f4b',
      working: '#2f62d9',
      starting: 'var(--dsw-alias-label-tertiary, #6a7280)',
      unknown: 'var(--dsw-alias-label-tertiary, #6a7280)',
      idle: 'var(--dsw-alias-label-tertiary, #6a7280)',
      exited: 'var(--dsw-alias-label-tertiary, #6a7280)',
    },
    dark: {
      blocked: '#e3b965',
      error: '#f2777a',
      done: '#7ccf97',
      working: '#7fa7f7',
      starting: 'var(--dsw-alias-label-tertiary, #8b93a1)',
      unknown: 'var(--dsw-alias-label-tertiary, #8b93a1)',
      idle: 'var(--dsw-alias-label-tertiary, #8b93a1)',
      exited: 'var(--dsw-alias-label-tertiary, #8b93a1)',
    },
  };

  function cssColorToHex(value, fallback) {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trimmed);
    if (hex6) return `#${hex6[1]}${hex6[2]}${hex6[3]}`.toLowerCase();
    const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
    if (hex3) return `#${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`.toLowerCase();
    const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+)%?)?\s*\)$/i.exec(trimmed);
    if (rgb) {
      if (rgb[4] !== undefined && Number(rgb[4]) === 0) return fallback;
      const parts = [rgb[1], rgb[2], rgb[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'));
      return `#${parts.join('')}`;
    }
    return fallback;
  }

  function hexToRgb(hex) {
    const clean = cssColorToHex(hex, '#000000');
    return [
      parseInt(clean.slice(1, 3), 16),
      parseInt(clean.slice(3, 5), 16),
      parseInt(clean.slice(5, 7), 16),
    ];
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

  function readAlwaysDark() {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writeAlwaysDark(value) {
    try {
      if (typeof localStorage !== 'undefined') {
        if (value) localStorage.setItem(STORAGE_KEY, '1');
        else localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore storage restrictions
    }
  }

  function buildXtermTheme({ dark, background, foreground, cursor, selectionBackground, ansi }) {
    return {
      dark,
      background,
      foreground,
      cursor,
      cursorAccent: background,
      selectionBackground,
      ansi,
      black: ansi[0],
      red: ansi[1],
      green: ansi[2],
      yellow: ansi[3],
      blue: ansi[4],
      magenta: ansi[5],
      cyan: ansi[6],
      white: ansi[7],
      brightBlack: ansi[8],
      brightRed: ansi[9],
      brightGreen: ansi[10],
      brightYellow: ansi[11],
      brightBlue: ansi[12],
      brightMagenta: ansi[13],
      brightCyan: ansi[14],
      brightWhite: ansi[15],
    };
  }

  function resolveTerminalTheme({ alwaysDark = false, rootEl = null, dshTheme = null } = {}) {
    let computedDark = false;
    let bgHex = '#ffffff';
    let fgHex = '#24292f';
    let fontSize = 13;
    let dshFont = '';

    if (typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
      const body = document.body;
      const target = rootEl || body || document.documentElement;
      const cs = target ? getComputedStyle(target) : null;
      const bodyCs = body ? getComputedStyle(body) : cs;

      const rawBg = cs?.getPropertyValue('--dsw-alias-bg-base') || bodyCs?.backgroundColor || '';
      const rawFg = cs?.getPropertyValue('--dsw-alias-label-primary') || bodyCs?.color || '';
      // Probe computed colors using an element's style if raw CSS var wasn't a direct hex/rgb.
      const resolvedBg = cssColorToHex(rawBg, cssColorToHex(cs?.backgroundColor, ''));
      const resolvedFg = cssColorToHex(rawFg, cssColorToHex(cs?.color, ''));

      if (body && body.hasAttribute('data-ds-dark-theme')) {
        computedDark = true;
      } else if (resolvedBg) {
        computedDark = relativeLuminance(resolvedBg) < 0.25;
      }

      bgHex = resolvedBg || (computedDark ? '#151517' : '#ffffff');
      fgHex = resolvedFg || (computedDark ? '#f1f3f7' : '#24292f');

      const rawSize = (cs?.getPropertyValue('--dsh-terminal-font-size') || bodyCs?.getPropertyValue('--dsh-terminal-font-size') || '').trim();
      const parsedSize = parseFloat(rawSize);
      if (Number.isFinite(parsedSize) && parsedSize >= 10 && parsedSize <= 28) fontSize = parsedSize;

      const rawFamily = (cs?.getPropertyValue('--dsh-font-family-terminal') || bodyCs?.getPropertyValue('--dsh-font-family-terminal') || '').trim();
      if (rawFamily) dshFont = rawFamily;
    }

    if (dshTheme && typeof dshTheme === 'object') {
      const sz = Number(dshTheme.fontSizes?.terminal);
      if (Number.isFinite(sz) && sz >= 10 && sz <= 28) fontSize = sz;
      if (typeof dshTheme.fontFamilies?.terminal === 'string' && dshTheme.fontFamilies.terminal.trim()) {
        dshFont = dshTheme.fontFamilies.terminal.trim();
      }
    }

    const fontFamily = dshFont ? `${dshFont}, ${FALLBACK_FONT}` : FALLBACK_FONT;
    const isTerminalDark = Boolean(alwaysDark || computedDark);
    const background = alwaysDark ? '#151517' : bgHex;
    const foreground = alwaysDark ? '#f1f3f7' : fgHex;
    const cursor = foreground;
    const ansi = isTerminalDark ? ANSI_DARK : ANSI_LIGHT;
    const selectionBackground = isTerminalDark ? 'rgba(127, 167, 247, 0.28)' : 'rgba(47, 98, 217, 0.20)';

    return {
      uiDark: computedDark,
      statusColors: computedDark ? STATUS_COLORS.dark : STATUS_COLORS.light,
      terminal: {
        ...buildXtermTheme({ dark: isTerminalDark, background, foreground, cursor, selectionBackground, ansi }),
        fontSize,
        fontFamily,
        lineHeight: 1.35,
      },
    };
  }

  return {
    ANSI_LIGHT,
    ANSI_DARK,
    STATUS_COLORS,
    FALLBACK_FONT,
    cssColorToHex,
    hexToRgb,
    relativeLuminance,
    contrastRatio,
    readAlwaysDark,
    writeAlwaysDark,
    resolveTerminalTheme,
  };
}
