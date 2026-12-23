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
    let reconnectTimer = null;
    let disposed = false;
    let refCount = 0;
    let lastRoster = { terminals: [], limit: 8 };

    function emit(kind, payload) {
      for (const fn of [...listeners[kind]]) {
        try {
          fn(payload);
        } catch {
          // isolate subscriber failures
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
        emit('connection', { connected: true });
      };
      es.addEventListener('roster', (event) => {
        if (source !== es) return;
        try {
          const data = JSON.parse(event.data);
          lastRoster = data;
          connected = true;
          emit('connection', { connected: true });
          emit('roster', data);
        } catch {
          // ignore malformed frame
        }
      });
      es.addEventListener('snapshot', (event) => {
        if (source !== es) return;
        try {
          emit('snapshot', JSON.parse(event.data));
        } catch {
          // ignore
        }
      });
      es.addEventListener('output', (event) => {
        if (source !== es) return;
        try {
          emit('output', JSON.parse(event.data));
        } catch {
          // ignore
        }
      });
      es.onerror = () => {
        if (source !== es) return;
        es.close();
        source = null;
        if (connected) {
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
  function TerminalView({ stream, terminalId, terminalInfo, visible, theme, onError, onRendererReady }) {
    const container = React.useRef(null);
    const termRef = React.useRef(null);
    const fitRef = React.useRef(null);
    const seqRef = React.useRef(0);
    const attachedIdRef = React.useRef(null);
    const reattachingRef = React.useRef(false);
    const writesRef = React.useRef(Promise.resolve());
    const runningRef = React.useRef(false);

    runningRef.current = terminalInfo?.process === 'running';

    const sendAttach = React.useCallback((id, cols, rows) => {
      if (!stream.isConnected()) return;
      attachedIdRef.current = id;
      seqRef.current = 0;
      const body = { client: stream.clientId, id };
      if (id && Number.isInteger(cols) && Number.isInteger(rows)) {
        body.cols = cols;
        body.rows = rows;
      }
      if (theme) {
        body.colors = {
          background: theme.background,
          foreground: theme.foreground,
          cursor: theme.cursor,
        };
      }
      post('attach', body).catch((error) => {
        if (attachedIdRef.current === id && error.status !== 404) {
          onError?.(error.message);
        }
      });
    }, [stream, theme, onError]);

    React.useEffect(() => {
      const { Terminal, FitAddon } = loadXterm();
      const terminal = new Terminal({
        fontFamily: theme?.fontFamily || 'ui-monospace, "SF Mono", Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace',
        fontSize: theme?.fontSize || 13,
        lineHeight: 1.35,
        scrollback: 2000,
        disableStdin: !runningRef.current,
        cursorBlink: false,
        theme: theme || { background: '#151517', foreground: '#f1f3f7', cursor: '#f1f3f7' },
        allowProposedApi: true,
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container.current);
      const stopSuppress = suppressClientQueries(terminal);
      termRef.current = terminal;
      fitRef.current = fit;

      const sendResize = (cols, rows) => {
        const id = attachedIdRef.current;
        if (!id || !runningRef.current) return;
        writesRef.current = writesRef.current
          .then(() => post('resize', { client: stream.clientId, id, cols, rows }))
          .catch(() => {});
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

      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(doFit) : null;
      if (observer && container.current) observer.observe(container.current);

      const resized = terminal.onResize(({ cols, rows }) => sendResize(cols, rows));
      const input = terminal.onData((text) => {
        const id = attachedIdRef.current;
        if (!id || !runningRef.current) return;
        for (const data of text.match(/[\s\S]{1,4096}/gu) || []) {
          writesRef.current = writesRef.current
            .then(() => post('input', { id, data }))
            .catch((error) => onError?.(error.message));
        }
      });

      const offSnap = stream.on('snapshot', (snap) => {
        if (snap.id !== attachedIdRef.current) return;
        reattachingRef.current = false;
        seqRef.current = snap.seq;
        terminal.reset();
        if (snap.cols && snap.rows && (snap.cols !== terminal.cols || snap.rows !== terminal.rows)) {
          terminal.resize(snap.cols, snap.rows);
        }
        if (snap.screen) terminal.write(snap.screen);
        doFit();
      });

      const offOutput = stream.on('output', (chunk) => {
        if (chunk.id !== attachedIdRef.current) return;
        if (chunk.seq <= seqRef.current) return;
        if (seqRef.current > 0 && chunk.seq > seqRef.current + 1 && !reattachingRef.current) {
          // Gap detected: re-attach to rebuild screen from a fresh snapshot.
          reattachingRef.current = true;
          sendAttach(attachedIdRef.current, terminal.cols, terminal.rows);
          return;
        }
        seqRef.current = chunk.seq;
        if (chunk.data) terminal.write(chunk.data);
      });

      const offConn = stream.on('connection', ({ connected }) => {
        if (connected && attachedIdRef.current) {
          doFit();
          sendAttach(attachedIdRef.current, terminal.cols, terminal.rows);
        }
      });

      doFit();
      const cleanupCustom = onRendererReady?.(terminal, container.current) || null;

      return () => {
        cleanupCustom?.();
        offSnap();
        offOutput();
        offConn();
        observer?.disconnect();
        resized.dispose();
        input.dispose();
        stopSuppress();
        terminal.dispose();
        termRef.current = null;
        fitRef.current = null;
      };
    }, [stream]);

    React.useEffect(() => {
      const terminal = termRef.current;
      if (!terminal) return;
      terminal.options.disableStdin = terminalInfo?.process !== 'running';
    }, [terminalInfo?.process]);

    React.useEffect(() => {
      const terminal = termRef.current;
      if (!terminal || !theme) return;
      terminal.options.theme = theme;
      if (theme.fontFamily) terminal.options.fontFamily = theme.fontFamily;
      if (theme.fontSize) terminal.options.fontSize = theme.fontSize;
      if (stream.isConnected()) {
        post('colors', {
          client: stream.clientId,
          background: theme.background,
          foreground: theme.foreground,
          cursor: theme.cursor,
        }).catch(() => {});
      }
    }, [theme, stream]);

    React.useEffect(() => {
      const terminal = termRef.current;
      const fit = fitRef.current;
      if (!terminal) return;
      if (!terminalId) {
        attachedIdRef.current = null;
        terminal.reset();
        if (stream.isConnected()) post('attach', { client: stream.clientId, id: null }).catch(() => {});
        return;
      }
      if (container.current?.clientWidth && container.current.clientHeight && fit) {
        const proposed = fit.proposeDimensions();
        if (proposed && Number.isFinite(proposed.cols) && Number.isFinite(proposed.rows)) {
          const cols = Math.max(2, Math.min(500, proposed.cols));
          const rows = Math.max(1, Math.min(200, proposed.rows));
          if (cols !== terminal.cols || rows !== terminal.rows) terminal.resize(cols, rows);
        }
      }
      terminal.reset();
      sendAttach(terminalId, terminal.cols, terminal.rows);
    }, [terminalId, stream, sendAttach]);

    React.useEffect(() => {
      if (!visible || !termRef.current) return;
      const fit = fitRef.current;
      if (container.current?.clientWidth && container.current.clientHeight && fit) {
        const proposed = fit.proposeDimensions();
        if (proposed && Number.isFinite(proposed.cols) && Number.isFinite(proposed.rows)) {
          const cols = Math.max(2, Math.min(500, proposed.cols));
          const rows = Math.max(1, Math.min(200, proposed.rows));
          if (cols !== termRef.current.cols || rows !== termRef.current.rows) {
            termRef.current.resize(cols, rows);
          }
        }
      }
      termRef.current.focus();
    }, [visible, terminalId]);

    return h('div', { className: 'dac-terminal-view', ref: container });
  }

  return {
    TerminalView,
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
