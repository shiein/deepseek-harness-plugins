import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTerminalView } from '../terminal-view.js';

const view = createTerminalView({}, null);

test('roster changes never trigger reattachment, a new stream connects exactly once', (t) => {
  const previous = globalThis.EventSource;
  let source;
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); source = this; }
    close() {}
  };
  t.after(() => {
    if (previous) globalThis.EventSource = previous;
    else delete globalThis.EventSource;
  });
  const stream = view.createWorkspaceStream();
  const connections = [];
  let rosters = 0;
  stream.on('connection', ({ connected }) => connections.push(connected));
  stream.on('roster', () => rosters++);
  const release = stream.acquire();
  t.after(release);
  const roster = () => source.dispatchEvent(new MessageEvent('roster', { data: '{"terminals":[]}' }));
  source.onopen();
  roster();
  roster();
  source.onerror();
  stream.reconnectNow();
  source.onopen();
  roster();
  assert.equal(rosters, 3);
  assert.deepEqual(connections, [true, false, true]);
});

test('output continuity distinguishes coalescing, duplicates, missing frames and snapshot wait', () => {
  assert.equal(view.outputAction(3, { startSeq: 4, seq: 8 }), 'write');
  assert.equal(view.outputAction(8, { startSeq: 4, seq: 8 }), 'ignore');
  assert.equal(view.outputAction(8, { startSeq: 10, seq: 12 }), 'attach');
  assert.equal(view.outputAction(0, { seq: 2 }), 'attach');
  assert.equal(view.outputAction(null, { seq: 1 }), 'ignore');
  assert.equal(view.outputAction(8, { seq: 9 }), 'write');
});
