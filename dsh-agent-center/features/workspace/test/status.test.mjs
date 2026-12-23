import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OSC_7501_QUERY_REPLY, StatusTracker, parseOsc7501 } from '../host/status.js';

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

test('parseOsc7501 handles queries, valid states, unknown keys, and strict limits', () => {
  assert.deepEqual(parseOsc7501('?'), { query: true });

  const grok = parseOsc7501('state=blocked:kind=permission:app=grok:unknown=123:msg=VHJ1c3QgdGhpcyBmb2xkZXI/');
  assert.equal(grok.state, 'blocked');
  assert.equal(grok.kind, 'permission');
  assert.equal(grok.app, 'grok');
  assert.equal(grok.message, 'Trust this folder?');

  // Missing or unknown state drops entire sequence.
  assert.equal(parseOsc7501('app=grok:msg=SGk='), null);
  assert.equal(parseOsc7501('state=bogus:app=grok'), null);

  // Invalid base64 drops entire sequence.
  assert.equal(parseOsc7501('state=working:msg=!!!not-base64!!!'), null);
  assert.equal(parseOsc7501('state=working:msg=abcde'), null);
  assert.equal(parseOsc7501('state=working:msg=ab=c'), null);
  // Invalid UTF-8 bytes in valid base64 drops entire sequence.
  assert.equal(parseOsc7501(`state=working:msg=${Buffer.from([0xff, 0xfe]).toString('base64')}`), null);

  // Control chars in msg/title drop entire sequence; bidi chars are stripped.
  assert.equal(parseOsc7501(`state=working:msg=${b64('bad\x07bell')}`), null);
  assert.equal(parseOsc7501(`state=working:title=${b64('bad\nnewline')}`), null);
  const bidi = parseOsc7501(`state=working:msg=${b64('safe\u202Etext\u2066ok')}`);
  assert.equal(bidi.message, 'safetextok');

  // Length limits: 4096 total bytes, 2048 msg bytes, 192 title bytes, 32 chars per app/id segment.
  assert.equal(parseOsc7501(`state=working:msg=${'A'.repeat(4100)}`), null);
  assert.equal(parseOsc7501(`state=working:msg=${b64('a'.repeat(2049))}`), null);
  assert.notEqual(parseOsc7501(`state=working:msg=${b64('a'.repeat(2048))}`), null);
  assert.equal(parseOsc7501(`state=working:title=${b64('a'.repeat(193))}`), null);
  assert.notEqual(parseOsc7501(`state=working:title=${b64('a'.repeat(192))}`), null);
  assert.equal(parseOsc7501(`state=working:app=${'a'.repeat(33)}`), null);
  assert.equal(parseOsc7501(`state=working:id=ok/${'b'.repeat(33)}`), null);
  assert.notEqual(parseOsc7501(`state=working:id=ok/${'b'.repeat(32)}`), null);
});

test('StatusTracker enforces replacement, priority, clear hierarchy, exit semantics, seen revision, Enter clear, and 256 cap', () => {
  let now = 1000;
  const tracker = new StatusTracker(() => now);

  assert.equal(tracker.status.state, 'starting');
  tracker.onRunning();
  assert.equal(tracker.status.state, 'unknown');
  assert.equal(tracker.status.source, 'process');

  // Capability query returns exact spec reply without changing state.
  const q = tracker.handleOsc7501('?');
  assert.equal(q.changed, false);
  assert.equal(q.reply, OSC_7501_QUERY_REPLY);

  // Full replacement on same id.
  now = 2000;
  tracker.handleOsc7501(`state=blocked:kind=permission:id=main:msg=${b64('Run npm test')}`);
  assert.equal(tracker.status.state, 'blocked');
  assert.equal(tracker.status.kind, 'permission');
  assert.equal(tracker.status.message, 'Run npm test');

  tracker.handleOsc7501('state=working:id=main');
  assert.equal(tracker.status.state, 'working');
  assert.equal(tracker.status.kind, null);
  assert.equal(tracker.status.message, null);

  // Priority aggregation: blocked > error > working > done > idle.
  tracker.handleOsc7501('state=done:id=sub/1');
  assert.equal(tracker.status.state, 'working');
  tracker.handleOsc7501(`state=error:id=sub/2:msg=${b64('lint failed')}`);
  assert.equal(tracker.status.state, 'error');
  tracker.handleOsc7501('state=blocked:kind=question:id=sub/3');
  assert.equal(tracker.status.state, 'blocked');

  // Clear removes id and all its children.
  tracker.handleOsc7501('state=clear:id=sub');
  assert.equal(tracker.status.state, 'working');

  // Notifications set notified without changing state.
  assert.equal(tracker.notified, false);
  tracker.notify();
  assert.equal(tracker.notified, true);
  assert.equal(tracker.status.state, 'working');

  // Done transitions to idle only when markSeen carries matching revision.
  tracker.handleOsc7501(`state=done:id=main:msg=${b64('Done')}`);
  assert.equal(tracker.status.state, 'done');
  const rev = tracker.status.revision;
  assert.equal(tracker.markSeen(rev - 1), false, 'stale revision must be ignored');
  assert.equal(tracker.status.state, 'done');
  assert.equal(tracker.markSeen(rev), true);
  assert.equal(tracker.status.state, 'idle');
  assert.equal(tracker.notified, false);

  // Error does NOT disappear on seen, only on Enter or new status.
  tracker.handleOsc7501(`state=error:id=main:msg=${b64('boom')}`);
  assert.equal(tracker.status.state, 'error');
  assert.equal(tracker.markSeen(tracker.status.revision), false);
  assert.equal(tracker.status.state, 'error');
  assert.equal(tracker.onUserInput('abc'), false);
  assert.equal(tracker.status.state, 'error');
  assert.equal(tracker.onUserInput('\r'), true);
  assert.equal(tracker.status.state, 'unknown');

  // 256 record cap drops new ids beyond 256.
  for (let i = 0; i < 256; i += 1) {
    tracker.handleOsc7501(`state=idle:id=r${i}`);
  }
  const over = tracker.handleOsc7501('state=blocked:id=r257');
  assert.equal(over.changed, false);
  assert.equal(tracker.status.state, 'idle');

  // Full reset (ESC c) clears all records.
  tracker.reset();
  assert.equal(tracker.status.state, 'unknown');

  // Exit removes working/blocked and keeps done/error; exitCode 0/130 -> exited, non-zero -> error.
  tracker.handleOsc7501('state=working:id=a');
  tracker.handleOsc7501(`state=done:id=b:msg=${b64('All tests passed')}`);
  tracker.onExit(0);
  assert.equal(tracker.status.state, 'done');
  assert.equal(tracker.status.message, 'All tests passed');
  tracker.markSeen(tracker.status.revision);
  assert.equal(tracker.status.state, 'exited');

  const sigint = new StatusTracker();
  sigint.onRunning();
  sigint.onExit(130);
  assert.equal(sigint.status.state, 'exited');

  const crashed = new StatusTracker();
  crashed.onRunning();
  crashed.onExit(1);
  assert.equal(crashed.status.state, 'error');
});
