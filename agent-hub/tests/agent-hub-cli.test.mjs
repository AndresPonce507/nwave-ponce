import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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

function terminalIdentity({ dbPath, agentId, repoRoot }) {
  return {
    AGENT_HUB_DB_PATH: dbPath,
    AGENT_HUB_AGENT_ID: agentId,
    AGENT_HUB_KIND: 'codex',
    AGENT_HUB_REPO_ROOT: repoRoot,
    AGENT_HUB_TTY: `/dev/${agentId}`,
  };
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

test('CLI inbox acknowledges only durable mail addressed to its explicit terminal identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.sendMessage({ from: 'coordinator', to: 'worker', repoRoot, kind: 'decision', body: 'Use the ranked-list seam.' });
  store.close();

  const env = terminalIdentity({ dbPath, agentId: 'worker', repoRoot });
  const first = run(['inbox', 'worker', repoRoot], env);
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].body, 'Use the ranked-list seam.');
  assert.equal(first.acknowledged, 1);
  assert.deepEqual(first.acknowledgedMessageIds, [first.messages[0].messageId]);
  assert.deepEqual(first.rejectedMessageIds, []);

  const second = run(['inbox', 'worker', repoRoot], env);
  assert.deepEqual(second.messages, []);
});

test('CLI inbox rejects attempts to read or acknowledge another recipient mail', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-read-only-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.joinWorkspace({ agentId: 'observer', kind: 'codex', repoRoot, role: 'worker' });
  const sent = store.sendMessage({
    from: 'coordinator', to: 'worker', repoRoot, kind: 'decision', body: 'Only worker may ack this.',
  });
  store.close();

  const observerEnv = terminalIdentity({ dbPath, agentId: 'observer', repoRoot });
  for (const args of [
    ['inbox', 'worker', repoRoot],
    ['inbox', '--read-only', 'worker', repoRoot],
  ]) {
    assert.throws(
      () => run(args, observerEnv),
      /local agent observer cannot access inbox for worker/,
    );
  }

  const verificationStore = new AgentHubStore({ dbPath });
  assert.deepEqual(
    verificationStore.inbox({ agentId: 'worker' }).map(({ messageId }) => messageId),
    [sent.messageId],
  );
  verificationStore.close();
});

test('CLI inbox reads local mail regardless of an explicit foreign repository path', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-foreign-root-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const foreignRepoRoot = join(root, 'foreign-repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  const sent = store.sendMessage({
    from: 'coordinator', to: 'worker', repoRoot, kind: 'decision', body: 'This remains in worker mailbox across a rebind.',
  });
  store.close();

  const result = run(
    ['inbox', '--read-only', 'worker', foreignRepoRoot],
    terminalIdentity({ dbPath, agentId: 'worker', repoRoot }),
  );

  assert.deepEqual(result.messages.map(({ messageId }) => messageId), [sent.messageId]);
  assert.equal(result.acknowledged, 0);
  assert.deepEqual(result.acknowledgedMessageIds, []);
  assert.deepEqual(result.rejectedMessageIds, []);

  const verificationStore = new AgentHubStore({ dbPath });
  assert.deepEqual(
    verificationStore.inbox({ agentId: 'worker' }).map(({ messageId }) => messageId),
    [sent.messageId],
  );
  verificationStore.close();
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

test('CLI send keeps a terminal on its prior joined workspace instead of rebinding to its parent cwd', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-bound-send-'));
  const dbPath = join(root, 'hub.sqlite3');
  const parentRoot = join(root, 'parent');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.close();

  const sent = run(
    ['send', 'worker', 'This must remain on the joined repository.'],
    terminalIdentity({ dbPath, agentId: 'coordinator', repoRoot: parentRoot }),
  );
  assert.equal(sent.messageId > 0, true);

  const verificationStore = new AgentHubStore({ dbPath });
  const coordinator = verificationStore.bindingForAgent('coordinator');
  assert.equal(coordinator.repoRoot, repoRoot);
  assert.equal(verificationStore.status({ repoRoot: parentRoot }).agents.some(({ agentId }) => agentId === 'coordinator'), false);
  assert.deepEqual(
    verificationStore.inbox({ agentId: 'worker' }).map(({ body }) => body),
    ['This must remain on the joined repository.'],
  );
  verificationStore.close();
});

test('CLI watchdog uses a one-pass durable directive instead of claiming work itself', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-watch-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.close();

  const result = run(['watch', '--once', repoRoot], terminalIdentity({ dbPath, agentId: 'worker', repoRoot }));
  assert.equal(result.directives.length, 1);
  assert.equal(result.directives[0].to, 'coordinator');
  assert.equal(result.directives[0].wake.status, 'notified');
  const verificationStore = new AgentHubStore({ dbPath });
  assert.equal(verificationStore.inbox({ agentId: 'coordinator' }).length, 1);
  assert.deepEqual(verificationStore.status({ repoRoot }).leases, []);
  assert.equal(verificationStore.bindingForAgent('worker').role, 'reviewer');
  verificationStore.close();
});

test('CLI watchdog remains alive for recurring 20-second-or-less passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-cli-watch-live-'));
  const dbPath = join(root, 'hub.sqlite3');
  const repoRoot = join(root, 'repo');
  const store = new AgentHubStore({ dbPath });
  store.joinWorkspace({ agentId: 'coordinator', kind: 'codex', repoRoot, role: 'coordinator' });
  store.joinWorkspace({ agentId: 'worker', kind: 'codex', repoRoot, role: 'worker' });
  store.close();

  const child = spawn(process.execPath, [CLI, 'watch', repoRoot], {
    env: {
      ...terminalIdentity({ dbPath, agentId: 'worker', repoRoot }),
      AGENT_HUB_WATCH_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  await delay(1_250);
  assert.equal(child.exitCode, null);
  child.kill('SIGTERM');
  await new Promise((resolveExit) => child.once('exit', resolveExit));
  assert.ok((stdout.match(/"directives"/g) || []).length >= 2, stdout);
});
