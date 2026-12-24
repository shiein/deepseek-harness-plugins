// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createTerminalView(React, loadXterm) {
  const h = React.createElement;
  const API = '/api/dsh-agent-workspace';

  function makeClientId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  async function post(path, body) {
    const response = await fetch(`${API}/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw Object.assign(new Error(result.error || `HTTP ${response.status}`), {
        status: response.status,
        code: result.code,
      });
    }
    return result;
  }

  async function get(path) {
    const response = await fetch(`${API}/${path}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw Object.assign(new Error(result.error || `HTTP ${response.status}`), {
        status: response.status,
        code: result.code,
      });
    }
    return result;
  }

  /**
   * Suppress all terminal query responses on the browser xterm instance.
   * Host's headless xterm alone answers DA1, DA2, DSR, DECRQM, XTVERSION, DECRQSS,
   * OSC 4/10/11/12, and OSC 7501 so the running program never receives duplicate replies.
   */
  function suppressClientQueries(terminal) {
    const disposers = [
      terminal.parser.registerCsiHandler({ final: 'c' }, () => true),
      terminal.parser.registerCsiHandler({ prefix: '>', final: 'c' }, () => true),
      terminal.parser.registerCsiHandler({ final: 'n' }, (params) => params[0] === 5 || params[0] === 6),
      terminal.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, () => true),
      terminal.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => true),
      terminal.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true),
      terminal.parser.registerOscHandler(52, () => true),
    ];
    for (const osc of [4, 10, 11, 12, 7501]) {
      disposers.push(terminal.parser.registerOscHandler(osc, (data) => data === '?' || data.endsWith(';?')));
    }
    return () => {
      for (const d of disposers) d.dispose();
    };
  }

  function outputAction(seq, chunk) {
    if (seq === null || chunk.seq <= seq) return 'ignore';
    // A single SSE frame can contain many consecutive PTY writes.
    return (chunk.startSeq ?? chunk.seq) === seq + 1 ? 'write' : 'attach';
  }

  /**
   * Single shared SSE stream per browser window for roster updates and active terminal I/O.
   */
  function createWorkspaceStream() {
    const clientId = makeClientId();
    const listeners = {
      roster: new Set(),
      snapshot: new Set(),
      output: new Set(),
      connection: new Set(),
    };
    let source = null;
    let connected = false;
    let reportedOffline = false;
    let reconnectTimer = null;
    let disposed = false;
    let refCount = 0;
    let lastRoster = { terminals: [], limit: 8 };

    function emit(kind, payload) {
      for (const fn of [...listeners[kind]]) {
        try {
          fn(payload);
        } catch {
          console.error(`[workspace] ${kind} subscriber failed`);
        }
      }
    }

    function open() {
      if (disposed || source || typeof EventSource === 'undefined') return;
      const es = new EventSource(`${API}/events?client=${encodeURIComponent(clientId)}`);
      source = es;
      es.onopen = () => {
        if (source !== es) return;
        connected = true;
        reportedOffline = false;
        emit('connection', { connected: true });
      };
      es.addEventListener('roster', (event) => {
        if (source !== es) return;
        try {
          const data = JSON.parse(event.data);
          lastRoster = data;
          emit('roster', data);
        } catch {
          console.warn('[workspace] Malformed roster frame');
        }
      });
      es.addEventListener('snapshot', (event) => {
        if (source !== es) return;
        try {
          emit('snapshot', JSON.parse(event.data));
        } catch {
          console.warn('[workspace] Malformed snapshot frame');
        }
      });
      es.addEventListener('output', (event) => {
        if (source !== es) return;
        try {
          emit('output', JSON.parse(event.data));
        } catch {
          console.warn('[workspace] Malformed output frame');
        }
      });
      es.onerror = () => {
        if (source !== es) return;
        es.close();
        source = null;
        if (!reportedOffline) {
          reportedOffline = true;
          connected = false;
          emit('connection', { connected: false });
        }
        if (!disposed && refCount > 0 && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            open();
          }, 1200);
        }
      };
    }

    function reconnectNow() {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (source) {
        source.close();
        source = null;
      }
      open();
    }

    function acquire() {
      refCount += 1;
      disposed = false;
      open();
      return () => {
        refCount = Math.max(0, refCount - 1);
        if (refCount === 0) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
          if (source) {
            source.close();
            source = null;
          }
          connected = false;
          reportedOffline = false;
        }
      };
    }

    return {
      clientId,
      acquire,
      reconnectNow,
      isConnected: () => connected,
      getLastRoster: () => lastRoster,
      on(kind, fn) {
        listeners[kind].add(fn);
        return () => listeners[kind].delete(fn);
      },
    };
  }

  /**
   * Single xterm instance mounted for the currently displayed terminal.
   * Switching terminals resets the emulator and attaches to receive a fresh Host snapshot.
   */
  function TerminalView({ stream, terminalId, terminalInfo, visible, theme, locale, onError, onShortcut, handleRef, createRenderer }) {
    const container = React.useRef(null);
    const termRef = React.useRef(null);
    const doFitRef = React.useRef(null);
    const rendererRef = React.useRef(null);
    const seqRef = React.useRef(null);
    const attachedIdRef = React.useRef(null);
    const writesRef = React.useRef(Promise.resolve());
    const runningRef = React.useRef(false);
    const shortcutRef = React.useRef(onShortcut);
    const themeRef = React.useRef(theme);
    const appliedThemeRef = React.useRef(null);
    const localeRef = React.useRef(locale || 'zh');

    runningRef.current = terminalInfo?.process === 'running';
    shortcutRef.current = onShortcut;
    themeRef.current = theme;
    localeRef.current = locale === 'en' ? 'en' : 'zh';

    const sendAttach = React.useCallback((id, cols, rows) => {
      attachedIdRef.current = id;
      seqRef.current = null;
      if (!stream.isConnected()) return;
      const body = { client: stream.clientId, id };
      if (id && Number.isInteger(cols) && Number.isInteger(rows)) {
        body.cols = cols;
        body.rows = rows;
      }
      const activeTheme = themeRef.current;
      if (activeTheme) {
        body.colors = {
          background: activeTheme.background,
          foreground: activeTheme.foreground,
          cursor: activeTheme.cursor,
        };
      }
      post('attach', body).catch((error) => {
        if (attachedIdRef.current === id && stream.isConnected() && error.status !== 404) {
          onError?.(error.message);
        }
      });
    }, [stream, onError]);

    React.useEffect(() => {
      const { Terminal, FitAddon, Unicode11Addon } = loadXterm();
      const initialTheme = themeRef.current || { background: '#151517', foreground: '#f1f3f7', cursor: '#f1f3f7' };
      const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent || '');
      const terminal = new Terminal({
        fontFamily: initialTheme.fontFamily || 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, "PingFang SC", "Microsoft YaHei", monospace',
        fontSize: initialTheme.fontSize || 13,
        lineHeight: initialTheme.lineHeight || 1.35,
        scrollback: 2000,
        disableStdin: !runningRef.current,
        cursorBlink: false,
        theme: initialTheme,
        allowProposedApi: true,
        ...(isWindows ? { windowsPty: { backend: 'conpty' } } : null),
      });
      terminal.loadAddon(new Unicode11Addon());
      terminal.unicode.activeVersion = '11';
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container.current);
      const stopSuppress = suppressClientQueries(terminal);
      termRef.current = terminal;
      appliedThemeRef.current = initialTheme;

      // Keyboard contract (Section 6.6):
      // Ctrl+C, Esc, Tab always go to terminal; Cmd+C copies only with selection; Cmd+V pastes with bracketed paste;
      // Cmd+Shift+[ / ] / U / E bubble to Workspace navigation.
      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true;
        const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');
        // Always pass Ctrl+C, Esc, Tab directly to terminal.
        if (event.key === 'Escape' || event.key === 'Tab') return true;
        if (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && (event.code === 'KeyC' || event.key === 'c' || event.key === 'C')) {
          return true;
        }
        // Workspace navigation shortcuts (Cmd+Shift on macOS, Ctrl+Shift on Windows/Linux).
        const navMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
        if (navMod && event.shiftKey && !event.altKey) {
          if (event.code === 'BracketLeft' || event.code === 'BracketRight' || event.code === 'KeyU' || event.code === 'KeyE') {
            shortcutRef.current?.(event);
            return false;
          }
        }
        // Copy: Cmd+C (macOS) or Ctrl+Shift+C (Windows/Linux) ONLY when selection exists.
        const isCopy = isMac
          ? (event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyC')
          : (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === 'KeyC');
        if (isCopy && terminal.hasSelection()) {
          const text = terminal.getSelection();
          if (text) navigator?.clipboard?.writeText?.(text).catch(() => {});
          event.preventDefault();
          return false;
        }
        // Paste: Cmd+V (macOS) or Ctrl+Shift+V (Windows/Linux) using terminal.paste() (respects bracketed paste).
        const isPaste = isMac
          ? (event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyV')
          : (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === 'KeyV');
        if (isPaste && navigator?.clipboard?.readText) {
          event.preventDefault();
          navigator.clipboard.readText().then((text) => {
            if (text && runningRef.current) terminal.paste(text);
          }).catch(() => {});
          return false;
        }
        return true;
      });

      let restoringSize = false;
      // Decouple resize from keyboard input chain and debounce latest-wins (80ms)
      // to prevent Windows ConPTY full-screen redraw storms and blocked typing during drags.
      let resizeTimer = null;
      let resizeInFlight = false;
      let pendingResize = null;
      const flushResize = () => {
        if (resizeInFlight || !pendingResize) return;
        const next = pendingResize;
        pendingResize = null;
        if (next.id !== attachedIdRef.current || !runningRef.current) return;
        resizeInFlight = true;
        post('resize', { client: stream.clientId, id: next.id, cols: next.cols, rows: next.rows })
          .catch((error) => onError?.(error.message))
          .finally(() => {
            resizeInFlight = false;
            if (pendingResize) flushResize();
          });
      };
      const sendResize = (cols, rows) => {
        if (restoringSize) return;
        const id = attachedIdRef.current;
        if (!id || !runningRef.current) return;
        pendingResize = { id, cols, rows };
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          resizeTimer = null;
          flushResize();
        }, 80);
      };

      const doFit = () => {
        if (!container.current?.clientWidth || !container.current.clientHeight) return;
        const proposed = fit.proposeDimensions();
        if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
        const cols = Math.max(2, Math.min(500, proposed.cols));
        const rows = Math.max(1, Math.min(200, proposed.rows));
        if (cols !== terminal.cols || rows !== terminal.rows) {
          terminal.resize(cols, rows);
        }
      };

      let fitRafId = 0;
      const scheduleFit = () => {
        if (fitRafId) return;
        if (typeof requestAnimationFrame === 'function') {
          fitRafId = requestAnimationFrame(() => {
            fitRafId = 0;
            doFit();
          });
        } else {
          doFit();
        }
      };

      doFitRef.current = doFit;
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleFit) : null;
      if (observer && container.current) observer.observe(container.current);

      const resized = terminal.onResize(({ cols, rows }) => sendResize(cols, rows));
      let pendingInputId = null;
      let pendingInputText = '';
      let flushingInput = false;
      const flushInput = () => {
        if (flushingInput || !pendingInputText) return;
        const id = pendingInputId;
        if (!id || id !== attachedIdRef.current || !runningRef.current) {
          pendingInputText = '';
          pendingInputId = null;
          return;
        }
        flushingInput = true;
        const text = pendingInputText;
        pendingInputText = '';
        const chunks = text.length <= 4096 ? [text] : (text.match(/[\s\S]{1,4096}/gu) || []);
        for (const data of chunks) {
          writesRef.current = writesRef.current
            .then(() => id === attachedIdRef.current && post('input', { id, data }))
            .catch((error) => onError?.(error.message));
        }
        writesRef.current = writesRef.current.finally(() => {
          flushingInput = false;
          if (pendingInputText) flushInput();
        });
      };
      const input = terminal.onData((text) => {
        const id = attachedIdRef.current;
        if (!id || !runningRef.current || !text) return;
        if (pendingInputId !== id) {
          pendingInputId = id;
          pendingInputText = text;
        } else {
          pendingInputText += text;
        }
        flushInput();
      });

      const offSnap = stream.on('snapshot', (snap) => {
        if (snap.id !== attachedIdRef.current) return;
        seqRef.current = snap.seq;
        // Queue reset behind previous asynchronous writes and before the snapshot.
        // Resetting synchronously can leak the tail of a busy terminal into the next.
        terminal.write('', () => {
          if (terminal !== termRef.current || snap.id !== attachedIdRef.current) return;
          terminal.reset();
          rendererRef.current?.reset?.();
          if (snap.cols && snap.rows && (snap.cols !== terminal.cols || snap.rows !== terminal.rows)) {
            restoringSize = true;
            try {
              terminal.resize(snap.cols, snap.rows);
            } finally {
              restoringSize = false;
            }
          }
        });
        terminal.write(snap.screen || '', () => {
          if (terminal === termRef.current && snap.id === attachedIdRef.current) doFit();
        });
      });

      const offOutput = stream.on('output', (chunk) => {
        if (chunk.id !== attachedIdRef.current) return;
        const action = outputAction(seqRef.current, chunk);
        if (action === 'ignore') return;
        if (action === 'attach') {
          sendAttach(attachedIdRef.current, terminal.cols, terminal.rows);
          return;
        }
        seqRef.current = chunk.seq;
        if (chunk.data) terminal.write(chunk.data);
      });

      const offConn = stream.on('connection', ({ connected }) => {
        if (!connected) seqRef.current = null;
        if (connected && attachedIdRef.current) {
          doFit();
          sendAttach(attachedIdRef.current, terminal.cols, terminal.rows);
        }
      });

      doFit();

      let customRenderer = null;
      if (typeof createRenderer === 'function' && container.current) {
        customRenderer = createRenderer({ terminal, host: container.current, theme: initialTheme, locale: localeRef.current });
        rendererRef.current = customRenderer;
      }

      const onFocusIn = () => rendererRef.current?.setFocused?.(true);
      const onFocusOut = () => rendererRef.current?.setFocused?.(false);
      const hostEl = container.current;
      hostEl?.addEventListener('focusin', onFocusIn);
      hostEl?.addEventListener('focusout', onFocusOut);

      if (handleRef) {
        handleRef.current = {
          focus: () => terminal.focus(),
          getDimensions: () => ({ cols: terminal.cols, rows: terminal.rows }),
        };
      }

      return () => {
        if (handleRef) handleRef.current = null;
        hostEl?.removeEventListener('focusin', onFocusIn);
        hostEl?.removeEventListener('focusout', onFocusOut);
        customRenderer?.dispose?.();
        rendererRef.current = null;
        offSnap();
        offOutput();
        offConn();
        if (attachedIdRef.current && stream.isConnected()) {
          post('attach', { client: stream.clientId, id: null }).catch((error) => {
            if (stream.isConnected()) console.warn('[workspace] Detach failed', error.status);
          });
        }
        attachedIdRef.current = null;
        clearTimeout(resizeTimer);
        resizeTimer = null;
        pendingResize = null;
        if (fitRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(fitRafId);
        fitRafId = 0;
        observer?.disconnect();
        resized.dispose();
        input.dispose();
        stopSuppress();
        terminal.dispose();
        termRef.current = null;
        doFitRef.current = null;
      };
    }, [stream, createRenderer]);

    React.useEffect(() => {
      rendererRef.current?.setLocale?.(locale === 'en' ? 'en' : 'zh');
    }, [locale]);

    React.useEffect(() => {
      const terminal = termRef.current;
      if (!terminal) return;
      terminal.options.disableStdin = terminalInfo?.process !== 'running';
    }, [terminalInfo?.process]);

    React.useEffect(() => {
      const terminal = termRef.current;
      if (!terminal || !theme) return;
      const previous = appliedThemeRef.current;
      const fontChanged = theme.fontFamily !== previous.fontFamily || theme.fontSize !== previous.fontSize;
      const colorsChanged = theme.background !== previous.background || theme.foreground !== previous.foreground
        || theme.cursor !== previous.cursor;
      if (!fontChanged && !colorsChanged && previous.ansi === theme.ansi && previous.selectionBackground === theme.selectionBackground) return;
      appliedThemeRef.current = theme;
      terminal.options.theme = theme;
      if (theme.fontFamily) terminal.options.fontFamily = theme.fontFamily;
      if (theme.fontSize) terminal.options.fontSize = theme.fontSize;
      rendererRef.current?.setTheme?.(theme);
      if (fontChanged) doFitRef.current?.();
      if (colorsChanged && stream.isConnected()) {
        post('colors', {
          client: stream.clientId,
          background: theme.background,
          foreground: theme.foreground,
          cursor: theme.cursor,
        }).catch((error) => onError?.(error.message));
      }
    }, [theme, stream, onError]);

    React.useEffect(() => {
      const terminal = termRef.current;
      if (!terminal) return;
      attachedIdRef.current = null;
      terminal.reset();
      rendererRef.current?.reset?.();
      doFitRef.current?.();
      sendAttach(terminalId || null, terminal.cols, terminal.rows);
    }, [terminalId, stream, sendAttach]);

    React.useEffect(() => {
      if (!visible || !termRef.current) return;
      termRef.current.focus();
    }, [visible, terminalId]);

    return h('div', { className: 'dac-terminal-view', ref: container });
  }

  const MemoTerminalView = typeof React.memo === 'function' ? React.memo(TerminalView) : TerminalView;

  return {
    TerminalView: MemoTerminalView,
    outputAction,
    createWorkspaceStream,
    api: {
      catalog: () => get('catalog'),
      resume: (sessionId, cols = 100, rows = 30) => post('resume', { sessionId, cols, rows }),
      create: (agentId, projectPath, cols = 100, rows = 30) => post('create', { agentId, projectPath, cols, rows }),
      close: (id) => post('close', { id }),
      rename: (id, title) => post('rename', { id, title }),
      seen: (id, revision) => post('seen', { id, revision }),
      colors: (client, colors) => post('colors', { client, ...colors }),
    },
  };
}
