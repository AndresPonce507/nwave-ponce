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
