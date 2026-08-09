import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { AgentHubStore } from '../src/agent-hub-store.mjs';

const CLI = resolve('bin/agent-hub');

function run(args, env) {
  return JSON.parse(execFileSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  }));
}

test('CLI wake fallback reads and acknowledges durable mail for an explicit terminal identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.sendMessage({ from: 'coordinator', to: 'worker', repoRoot, kind: 'decision', body: 'Use the ranked-list seam.' });
  store.close();

  const first = run(['inbox', 'worker', repoRoot], { AGENT_HUB_DB_PATH: dbPath });
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].body, 'Use the ranked-list seam.');
  assert.equal(first.acknowledged, 1);

  const second = run(['inbox', 'worker', repoRoot], { AGENT_HUB_DB_PATH: dbPath });
  assert.deepEqual(second.messages, []);
});

test('CLI identity remains unique and deterministic when the terminal supplies an id', () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-identity-')), 'hub.sqlite3');
  const identity = run(['identity'], {
    AGENT_HUB_DB_PATH: dbPath,
    AGENT_HUB_AGENT_ID: 'codex-terminal-three',
    AGENT_HUB_KIND: 'codex',
    AGENT_HUB_REPO_ROOT: '/repo',
    AGENT_HUB_TTY: '/dev/ttys003',
  });
  assert.equal(identity.agentId, 'codex-terminal-three');
  assert.equal(identity.repoRoot, '/repo');
});
