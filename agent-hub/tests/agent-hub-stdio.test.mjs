import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { AgentHubStore } from '../src/agent-hub-store.mjs';

const SERVER = resolve('src/agent-hub-stdio.mjs');
const WRAPPER = resolve('bin/agent-hub-mcp');

async function connect(t, dbPath, agentId, {
  command = process.execPath,
  args = [SERVER],
  cleanup = true,
  repoRoot = '/repo',
  heartbeatMs,
  terminalProcessId,
} = {}) {
  const client = new Client({ name: `test-${agentId}`, version: '1.0.0' });
  const transport = new StdioClientTransport({
    command,
    args,
    env: {
      ...process.env,
      AGENT_HUB_DB_PATH: dbPath,
      AGENT_HUB_AGENT_ID: agentId,
      AGENT_HUB_KIND: 'codex',
      AGENT_HUB_REPO_ROOT: repoRoot,
      AGENT_HUB_TTY: `/dev/${agentId}`,
      AGENT_HUB_DISABLE_WAKE: '1',
      ...(heartbeatMs === undefined ? {} : { AGENT_HUB_HEARTBEAT_MS: String(heartbeatMs) }),
      ...(terminalProcessId === undefined ? {} : { AGENT_HUB_PROCESS_ID: String(terminalProcessId) }),
    },
    stderr: 'pipe',
  });
  const stderr = [];
  transport.stderr?.on('data', (chunk) => stderr.push(String(chunk)));
  await client.connect(transport);
  if (cleanup) t.after(async () => client.close());
  client.hubStderr = stderr;
  return client;
}

function payload(result) {
  assert.equal(result.isError, undefined);
  return JSON.parse(result.content[0].text);
}

test('two independently launched MCP processes auto-join and share coordination state', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-stdio-')), 'hub.sqlite3');
  const first = await connect(t, dbPath, 'codex-terminal-one');
  const second = await connect(t, dbPath, 'codex-terminal-two');

  const firstIdentity = payload(await first.callTool({ name: 'whoami', arguments: {} }));
  const secondIdentity = payload(await second.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(firstIdentity.role, 'coordinator');
  assert.equal(secondIdentity.role, 'worker');

  payload(await second.callTool({
    name: 'send_message',
    arguments: { to: 'codex-terminal-one', kind: 'decision', body: 'Worker decision.' },
  }));
  const stolenInbox = await second.callTool({
    name: 'inbox',
    arguments: { agent_id: 'codex-terminal-one' },
  });
  assert.equal(stolenInbox.isError, true);
  const forgedDispatch = await second.callTool({
    name: 'dispatch_lane',
    arguments: {
      coordinator_id: 'codex-terminal-one',
      owner_id: 'codex-terminal-two',
      task_id: 'forged',
      worktree: '/worktrees/forged',
      branch: 'forged',
      base_commit: 'abc123',
      paths: ['src/forged.ts'],
      contract: 'forged',
    },
  });
  assert.equal(forgedDispatch.isError, true);

  payload(await first.callTool({
    name: 'send_message',
    arguments: {
      to: 'codex-terminal-two',
      kind: 'decision',
      body: 'Slice 04 owns RankedList. Slice 06 must stay on the detail route.',
    },
  }));

  const received = payload(await second.callTool({ name: 'wait_for_messages', arguments: { timeout_ms: 100 } }));
  assert.equal(received.messages.length, 1);
  assert.equal(received.messages[0].from, 'codex-terminal-one');

  const sharedStatus = payload(await first.callTool({ name: 'status', arguments: {} }));
  assert.deepEqual(sharedStatus.agents.map(({ agentId }) => agentId), [
    'codex-terminal-one',
    'codex-terminal-two',
  ]);
});

test('five concurrent terminal MCP processes elect one coordinator and four workers', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-five-')), 'hub.sqlite3');
  const clients = await Promise.all(Array.from(
    { length: 5 },
    (_, index) => connect(t, dbPath, `codex-terminal-${index + 1}`),
  ));
  const identities = await Promise.all(clients.map(async (client) =>
    payload(await client.callTool({ name: 'whoami', arguments: {} }))));
  assert.equal(identities.filter(({ role }) => role === 'coordinator').length, 1);
  assert.equal(identities.filter(({ role }) => role === 'worker').length, 4);
  const sharedStatus = payload(await clients[0].callTool({ name: 'status', arguments: {} }));
  assert.equal(sharedStatus.agents.filter(({ live }) => live).length, 5);
});

test('normal MCP client close releases coordinator leadership immediately', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-close-')), 'hub.sqlite3');
  const client = await connect({ after() {} }, dbPath, 'codex-closing', { cleanup: false });
  payload(await client.callTool({ name: 'whoami', arguments: {} }));
  await client.close();

  let agent;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const store = new AgentHubStore({ dbPath });
    agent = store.status({ repoRoot: '/repo' }).agents.find(({ agentId }) => agentId === 'codex-closing');
    store.close();
    if (!agent?.live) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  assert.equal(agent?.live, false);
  assert.equal(agent?.status, 'offline');
});

test('two MCP server processes retain one live terminal identity across separate tool calls', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-presence-')), 'hub.sqlite3');
  const first = await connect({ after() {} }, dbPath, 'codex-persistent-terminal', {
    cleanup: false,
    terminalProcessId: process.pid,
  });
  payload(await first.callTool({ name: 'whoami', arguments: {} }));
  await first.close();

  const firstStore = new AgentHubStore({ dbPath });
  const afterFirstCall = firstStore.status({ repoRoot: '/repo' }).agents
    .find(({ agentId }) => agentId === 'codex-persistent-terminal');
  firstStore.close();
  assert.equal(afterFirstCall?.live, true);
  assert.notEqual(afterFirstCall?.status, 'offline');

  const second = await connect({ after() {} }, dbPath, 'codex-persistent-terminal', {
    cleanup: false,
    terminalProcessId: process.pid,
  });
  const identity = payload(await second.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(identity.agentId, 'codex-persistent-terminal');
  await second.close();

  const secondStore = new AgentHubStore({ dbPath });
  const afterSecondCall = secondStore.status({ repoRoot: '/repo' }).agents
    .find(({ agentId }) => agentId === 'codex-persistent-terminal');
  secondStore.close();
  assert.equal(afterSecondCall?.live, true);
  assert.notEqual(afterSecondCall?.status, 'offline');
});

test('clean coordinator shutdown promotes and durably alerts a live worker', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-failover-')), 'hub.sqlite3');
  const coordinator = await connect(t, dbPath, 'codex-old-coordinator', { cleanup: false });
  const worker = await connect(t, dbPath, 'codex-new-coordinator');
  await coordinator.close();

  let received = { messages: [] };
  for (let attempt = 0; attempt < 40 && received.messages.length === 0; attempt += 1) {
    received = payload(await worker.callTool({ name: 'wait_for_messages', arguments: { timeout_ms: 25 } }));
  }
  assert.equal(received.messages.length, 1);
  assert.equal(received.messages[0].kind, 'status');
  assert.match(received.messages[0].body, /now the live coordinator/);
  const identity = payload(await worker.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(identity.role, 'coordinator');
});

test('a terminal launched above the repository can safely rebind itself', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-rebind-')), 'hub.sqlite3');
  const client = await connect(t, dbPath, 'codex-rebind', { repoRoot: '/home' });
  const joined = payload(await client.callTool({
    name: 'join_workspace',
    arguments: { repo_root: '/repo' },
  }));
  assert.equal(joined.repoRoot, '/repo');
  const identity = payload(await client.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(identity.repoRoot, '/repo');
  const store = new AgentHubStore({ dbPath });
  const old = store.status({ repoRoot: '/home' }).agents.find(({ agentId }) => agentId === 'codex-rebind');
  store.close();
  assert.equal(old, undefined);
});

test('a restarted MCP child restores its explicit joined workspace instead of its parent cwd', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-restored-binding-')), 'hub.sqlite3');
  const coordinator = await connect(t, dbPath, 'codex-coordinator', { repoRoot: '/repo' });
  const first = await connect({ after() {} }, dbPath, 'codex-restarted', {
    cleanup: false,
    repoRoot: '/parent-directory',
  });
  payload(await first.callTool({ name: 'join_workspace', arguments: { repo_root: '/repo' } }));
  await first.close();

  const restarted = await connect(t, dbPath, 'codex-restarted', { repoRoot: '/parent-directory' });
  const identity = payload(await restarted.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(identity.repoRoot, '/repo');
  const sent = await restarted.callTool({
    name: 'send_message',
    arguments: { to: 'codex-coordinator', body: 'The restored binding owns this message.' },
  });
  assert.equal(sent.isError, undefined);
  const received = payload(await coordinator.callTool({ name: 'inbox', arguments: {} }));
  assert.deepEqual(received.messages.map(({ body }) => body), ['The restored binding owns this message.']);
});

test('a terminal may opt in its own idle tab to direct input nudges', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-direct-input-')), 'hub.sqlite3');
  const client = await connect(t, dbPath, 'codex-direct-input');
  const enabled = payload(await client.callTool({
    name: 'set_direct_input',
    arguments: { enabled: true },
  }));
  assert.equal(enabled.enabled, true);
  const status = payload(await client.callTool({ name: 'status', arguments: {} }));
  const agent = status.agents.find(({ agentId }) => agentId === 'codex-direct-input');
  assert.equal(agent.metadata.directInput, true);
});

test('two terminal clients can inspect a foreign workspace without gaining a foreign write binding', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-foreign-read-')), 'hub.sqlite3');
  const bound = await connect(t, dbPath, 'codex-bound', { repoRoot: '/bound-repo' });
  const foreign = await connect(t, dbPath, 'codex-foreign', { repoRoot: '/foreign-repo' });

  const foreignStatus = payload(await bound.callTool({ name: 'status', arguments: { repo_root: '/foreign-repo' } }));
  assert.equal(foreignStatus.repoRoot, '/foreign-repo');
  assert.deepEqual(foreignStatus.agents.map(({ agentId }) => agentId), ['codex-foreign']);
  const foreignInbox = payload(await bound.callTool({ name: 'inbox', arguments: { repo_root: '/foreign-repo' } }));
  assert.deepEqual(foreignInbox.messages, []);

  const forgedHeartbeat = await bound.callTool({ name: 'heartbeat', arguments: { repo_root: '/foreign-repo' } });
  assert.equal(forgedHeartbeat.isError, true);
  const forgedMessage = await bound.callTool({
    name: 'send_message',
    arguments: { to: 'codex-foreign', repo_root: '/foreign-repo', body: 'wrong binding' },
  });
  assert.equal(forgedMessage.isError, true);
  const stillForeign = payload(await foreign.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(stillForeign.repoRoot, '/foreign-repo');
});

test('two terminal clients renew active work during heartbeat and heartbeat follows a later rebind', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-heartbeat-')), 'hub.sqlite3');
  const coordinator = await connect(t, dbPath, 'codex-heartbeat-coordinator', { heartbeatMs: 10 });
  const worker = await connect(t, dbPath, 'codex-heartbeat-worker', { heartbeatMs: 10 });
  const lane = payload(await coordinator.callTool({
    name: 'dispatch_lane',
    arguments: {
      owner_id: 'codex-heartbeat-worker',
      run_id: 'heartbeat-run',
      task_id: 'long-work',
      worktree: '/worktrees/heartbeat-worker',
      branch: 'heartbeat-worker',
      base_commit: 'abc123',
      paths: ['agent-hub/src/agent-hub-stdio.mjs'],
      contract: 'Keep the lease alive while the worker is busy.',
      lease_seconds: 15,
    },
  }));
  const beforeStore = new AgentHubStore({ dbPath });
  const before = beforeStore.status({ repoRoot: '/repo' });
  beforeStore.close();
  const beforeLane = before.leases.find(({ laneId }) => laneId === lane.laneId);
  assert.ok(beforeLane);

  await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  const renewedStore = new AgentHubStore({ dbPath });
  const renewed = renewedStore.status({ repoRoot: '/repo' }).leases
    .find(({ laneId }) => laneId === lane.laneId);
  renewedStore.close();
  assert.ok(renewed && renewed.expiresAt > beforeLane.expiresAt, `heartbeat did not renew the active worker lease: ${worker.hubStderr.join('')}`);

  payload(await worker.callTool({ name: 'finish_lane', arguments: { lane_id: lane.laneId, outcome: 'failed' } }));
  payload(await worker.callTool({ name: 'join_workspace', arguments: { repo_root: '/repo-after-rebind' } }));
  const afterJoin = new AgentHubStore({ dbPath }).status({ repoRoot: '/repo-after-rebind' })
    .agents.find(({ agentId }) => agentId === 'codex-heartbeat-worker');
  assert.ok(afterJoin);
  await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  const reboundStore = new AgentHubStore({ dbPath });
  const afterHeartbeat = reboundStore.status({ repoRoot: '/repo-after-rebind' })
    .agents.find(({ agentId }) => agentId === 'codex-heartbeat-worker');
  reboundStore.close();
  assert.ok(afterHeartbeat && afterHeartbeat.lastSeenAt > afterJoin.lastSeenAt, 'heartbeat did not follow the terminal to its current binding');
});

test('installed shell wrapper serves the stdio MCP protocol', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-wrapper-')), 'hub.sqlite3');
  const client = await connect(t, dbPath, 'codex-wrapper', { command: WRAPPER, args: [] });
  const identity = payload(await client.callTool({ name: 'whoami', arguments: {} }));
  assert.equal(identity.agentId, 'codex-wrapper');
  assert.equal(identity.role, 'coordinator');
});

test('MCP dispatch requires a run id and gives the worker a self-contained executable envelope', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'agent-hub-envelope-')), 'hub.sqlite3');
  const coordinator = await connect(t, dbPath, 'codex-coordinator');
  const worker = await connect(t, dbPath, 'codex-worker');

  const missingRun = await coordinator.callTool({
    name: 'dispatch_lane',
    arguments: {
      owner_id: 'codex-worker',
      task_id: 'slice-04',
      worktree: '/worktrees/slice-04',
      branch: 'slice-04',
      base_commit: 'abc123',
      paths: ['src/slice-04.ts'],
      contract: 'Implement Slice 04.',
    },
  });
  assert.equal(missingRun.isError, true);

  const lane = payload(await coordinator.callTool({
    name: 'dispatch_lane',
    arguments: {
      owner_id: 'codex-worker',
      run_id: 'panama-deliver-20260809',
      task_id: 'slice-04',
      worktree: '/worktrees/slice-04',
      branch: 'slice-04',
      base_commit: 'abc123',
      paths: ['src/slice-04.ts'],
      contract: 'Implement Slice 04.',
    },
  }));
  const received = payload(await worker.callTool({ name: 'wait_for_messages', arguments: { timeout_ms: 100 } }));
  assert.equal(received.messages.length, 1);
  const envelope = JSON.parse(received.messages[0].body);
  assert.equal(envelope.contract, 'Implement Slice 04.');
  assert.equal(envelope.lane.laneId, lane.laneId);
  assert.equal(envelope.lane.runId, 'panama-deliver-20260809');
  assert.deepEqual(envelope.lane.paths, ['src/slice-04.ts']);
  payload(await worker.callTool({
    name: 'acknowledge_messages',
    arguments: { message_ids: [received.messages[0].messageId] },
  }));
  payload(await worker.callTool({
    name: 'finish_lane',
    arguments: {
      lane_id: lane.laneId,
      outcome: 'completed',
      evidence: { commit: 'abcdef1', tests: [{ command: 'npm test', status: 'PASS' }] },
    },
  }));
});
