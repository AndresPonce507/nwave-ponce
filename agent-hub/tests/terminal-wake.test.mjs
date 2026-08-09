import assert from 'node:assert/strict';
import test from 'node:test';

import { wakeTerminalAgent } from '../src/terminal-wake.mjs';

test('wake uses a notification and never writes or submits terminal input', async () => {
  const calls = [];
  const execFileImpl = async (file, args) => {
    calls.push([file, args]);
    return { stdout: '' };
  };
  const result = await wakeTerminalAgent({
    agentId: 'codex-worker',
    kind: 'codex',
    terminal: { tty: '/dev/ttys009', app: 'Terminal', processId: 123 },
    execFileImpl,
  });
  assert.equal(result.status, 'notified');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/usr/bin/osascript');
  assert.match(calls[0][1].join(' '), /durable mail/);
  assert.doesNotMatch(calls[0][1].join(' '), /do script|key code|keystroke|agent-hub inbox/);
});

test('wake stays durable-only for unsupported agent kinds', async () => {
  const result = await wakeTerminalAgent({
    agentId: 'codex-worker',
    kind: 'shell',
    terminal: { tty: '/dev/ttys009', app: 'Terminal', processId: 123 },
    execFileImpl: async () => { throw new Error('must not execute'); },
  });
  assert.equal(result.status, 'durable-only');
  assert.match(result.reason, /unsupported/);
});

test('an idle terminal that opted in receives a fixed direct inbox nudge', async () => {
  const calls = [];
  const execFileImpl = async (file, args) => {
    calls.push([file, args]);
    return { stdout: '' };
  };
  const result = await wakeTerminalAgent({
    agentId: 'codex-worker',
    kind: 'codex',
    terminal: { tty: '/dev/ttys009', app: 'Terminal', processId: 123 },
    directInput: true,
    messageId: 42,
    execFileImpl,
  });

  assert.deepEqual(result, { status: 'direct-input-sent', delivery: 'durable-inbox', messageId: 42 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/usr/bin/osascript');
  assert.match(calls[0][1].join(' '), /System Events/);
  assert.match(calls[0][1].join(' '), /delay 0\.35/);
  assert.match(calls[0][1].join(' '), /key code 36/);
  assert.match(calls[0][1].join(' '), /\/dev\/ttys009/);
  assert.match(calls[0][1].join(' '), /message #42 is waiting/);
  assert.doesNotMatch(calls[0][1].join(' '), /do script/);
});

test('direct input permission failure falls back to the durable desktop notification', async () => {
  const calls = [];
  const execFileImpl = async (file, args) => {
    calls.push([file, args]);
    if (calls.length === 1) throw new Error('osascript is not allowed to send keystrokes');
    return { stdout: '' };
  };
  const result = await wakeTerminalAgent({
    agentId: 'codex-worker',
    kind: 'codex',
    terminal: { tty: '/dev/ttys009', app: 'Terminal', processId: 123 },
    directInput: true,
    messageId: 42,
    execFileImpl,
  });

  assert.deepEqual(result, { status: 'notified', delivery: 'durable-inbox', directInputFallback: true });
  assert.equal(calls.length, 2);
  assert.match(calls[1][1].join(' '), /display notification/);
});
