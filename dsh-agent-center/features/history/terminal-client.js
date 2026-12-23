// Serialized by build.mjs. The emulator stays mounted when its tab is hidden.
export function createTerminalPanel(React, loadXterm) {
  const h = React.createElement;

  async function post(path, body) {
    const response = await fetch(`/api/dsh-agent-history/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw Object.assign(new Error(result.error || `HTTP ${response.status}`), { status: response.status });
    }
    return result;
  }

  function TerminalPanel({ tab, visible, onStatus, onAttach, registerHandle, copy }) {
    const container = React.useRef(null);
    const renderer = React.useRef(null);
    const [issue, setIssue] = React.useState('');
    const [connectionIssue, setConnectionIssue] = React.useState('');
    const [exit, setExit] = React.useState(null);

    React.useEffect(() => {
      const { Terminal, FitAddon } = loadXterm();
      const terminal = new Terminal({
        cols: Number.isInteger(tab.cols) ? tab.cols : 80,
        rows: Number.isInteger(tab.rows) ? tab.rows : 24,
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        fontSize: 13, scrollback: 2000, disableStdin: true, cursorBlink: true,
        theme: { background: '#17191c', foreground: '#e7eaf0', cursor: '#e7eaf0' },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container.current);
      let stopped = false;
      let timer;
      let terminalId = tab.terminalId || null;
      let offset = 0;
      let writes = Promise.resolve();
      let state = 'starting';
      let syncedCols = Number.isInteger(tab.cols) ? tab.cols : null;
      let syncedRows = Number.isInteger(tab.rows) ? tab.rows : null;
      const setStatus = (next) => {
        if (state === next) return;
        state = next;
        terminal.options.disableStdin = next !== 'running';
        onStatus(tab.id, next);
      };
      const control = (action, body) => post('terminal', { id: terminalId, action, ...body });
      const send = (action, body) => {
        writes = writes.then(async () => {
          if (!stopped && state === 'running' && terminalId) await control(action, body);
        }).catch((error) => { if (!stopped) setIssue(error.message); });
      };

      const syncSize = () => {
        if (state !== 'running' || !container.current?.clientWidth || !container.current.clientHeight) return;
        if (syncedCols === terminal.cols && syncedRows === terminal.rows) return;
        syncedCols = terminal.cols;
        syncedRows = terminal.rows;
        send('resize', { cols: terminal.cols, rows: terminal.rows });
      };
      const resize = () => {
        if (!container.current?.clientWidth || !container.current.clientHeight) return;
        const proposed = fit.proposeDimensions();
        if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
        const cols = Math.min(500, proposed.cols);
        const rows = Math.min(200, proposed.rows);
        if (cols !== terminal.cols || rows !== terminal.rows) {
          terminal.resize(cols, rows);
        } else {
          syncSize();
        }
      };
      const observer = new ResizeObserver(resize);
      observer.observe(container.current);
      const resized = terminal.onResize(({ cols, rows }) => {
        syncedCols = cols;
        syncedRows = rows;
        send('resize', { cols, rows });
      });
      const input = terminal.onData((text) => {
        for (const data of text.match(/[\s\S]{1,4096}/gu) || []) send('write', { data });
      });

      async function read() {
        try {
          const result = await control('read', { offset });
          if (stopped) return;
          if (result.truncated) {
            terminal.reset();
            terminal.writeln(copy.truncated);
          }
          if (result.output) terminal.write(result.output);
          offset = result.offset;
          setConnectionIssue('');
          setStatus(result.status);
          if (result.status === 'running') syncSize();
          if (result.status === 'closed') {
            setExit({ code: result.exitCode });
            if (result.error) setIssue(result.error);
            return;
          }
        } catch (error) {
          if (stopped) return;
          if (error.status === 404) {
            setIssue(error.message);
            setStatus('closed');
            return;
          }
          setConnectionIssue(error.message);
          setStatus('unknown');
        }
        timer = setTimeout(read, container.current?.clientWidth ? 120 : 800);
      }

      renderer.current = { terminal, resize };
      if (terminalId) {
        registerHandle?.(tab.id, { terminalId, started: Promise.resolve(terminalId) });
        void read();
      } else {
        resize();
        const started = Promise.resolve().then(async () => {
          if (stopped) return null;
          const size = { cols: terminal.cols, rows: terminal.rows };
          const result = await post('launch', {
            sessionId: tab.sessionId,
            title: tab.title,
            terminal: 'embedded',
            ...size,
          });
          terminalId = result.id;
          syncedCols = size.cols;
          syncedRows = size.rows;
          registerHandle?.(tab.id, { terminalId, started });
          if (stopped) return terminalId;
          onAttach?.(tab.id, terminalId);
          setStatus('running');
          if (size.cols !== terminal.cols || size.rows !== terminal.rows) {
            syncedCols = terminal.cols;
            syncedRows = terminal.rows;
            send('resize', { cols: terminal.cols, rows: terminal.rows });
          }
          void read();
          return terminalId;
        }).catch((error) => {
          if (!stopped) {
            setIssue(error.message);
            setStatus('idle');
          }
          return null;
        });
        registerHandle?.(tab.id, { terminalId: null, started });
      }

      return () => {
        stopped = true;
        clearTimeout(timer);
        observer.disconnect();
        resized.dispose();
        input.dispose();
        terminal.dispose();
        renderer.current = null;
      };
    }, [tab.id, tab.sessionId, onStatus, onAttach, registerHandle]);

    React.useEffect(() => {
      if (!visible) return;
      renderer.current?.resize();
      renderer.current?.terminal.focus();
    }, [visible]);

    return h('div', { className: 'dac-terminal' },
      h('div', { className: 'dac-terminal-view', ref: container }),
      connectionIssue ? h('div', { className: 'dac-terminal-notice', role: 'status' }, `${copy.disconnected} · ${connectionIssue}`) : null,
      issue ? h('div', { className: 'dac-terminal-notice', role: 'alert' }, issue) : null,
      exit ? h('div', { className: 'dac-terminal-notice', role: 'status' },
        exit.code == null ? copy.closed : `${copy.closed} · ${copy.exitCode} ${exit.code}`) : null,
    );
  }

  TerminalPanel.list = () => post('terminal', { action: 'list' });
  TerminalPanel.close = (id) => post('terminal', { id, action: 'close' });
  return TerminalPanel;
}
