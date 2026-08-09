import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createAgentHubHttpServer, createAgentHubMcpServer } from '../src/agent-hub-server.mjs';

function text(result) {
  return JSON.parse(result.content[0].text);
}

test('shared HTTP transport is disabled because it cannot bind actor identity', async () => {
  await assert.rejects(
    createAgentHubHttpServer({
      dbPath: '/tmp/agent-hub-http-disabled.sqlite3',
      token: 'test-token-that-is-long-enough-for-local-auth',
    }),
    /HTTP transport is disabled/,
  );
});

test('a terminal may read foreign status and its own foreign inbox but cannot write outside its binding', async (t) => {
  const calls = [];
  const store = {
    status({ repoRoot }) {
      calls.push(['status', repoRoot]);
      return { repoRoot, agents: [], leases: [], history: [] };
    },
    inbox({ agentId, repoRoot, limit }) {
      calls.push(['inbox', agentId, repoRoot, limit]);
      return [];
    },
    heartbeat() {
      throw new Error('foreign heartbeat reached the store');
    },
    sendMessage() {
      throw new Error('foreign send reached the store');
    },
  };
  const identity = {
    agentId: 'codex-terminal-one',
    kind: 'codex',
    repoRoot: '/bound-repo',
    terminal: { tty: '/dev/ttys001', app: 'Terminal', processId: 1 },
  };
  const server = createAgentHubMcpServer({ store, identity });
  const client = new Client({ name: 'server-guard-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const status = await client.callTool({ name: 'status', arguments: { repo_root: '/foreign-repo' } });
  assert.equal(status.isError, undefined);
  assert.equal(text(status).repoRoot, '/foreign-repo');

  const inbox = await client.callTool({
    name: 'inbox',
    arguments: { agent_id: 'codex-terminal-one', repo_root: '/foreign-repo' },
  });
  assert.equal(inbox.isError, undefined);
  assert.deepEqual(text(inbox).messages, []);

  const forgedInbox = await client.callTool({
    name: 'inbox',
    arguments: { agent_id: 'codex-terminal-two', repo_root: '/foreign-repo' },
  });
  assert.equal(forgedInbox.isError, true);

  const foreignHeartbeat = await client.callTool({
    name: 'heartbeat',
    arguments: { repo_root: '/foreign-repo' },
  });
  assert.equal(foreignHeartbeat.isError, true);
  const foreignSend = await client.callTool({
    name: 'send_message',
    arguments: { to: 'codex-terminal-two', repo_root: '/foreign-repo', body: 'forged' },
  });
  assert.equal(foreignSend.isError, true);
  assert.deepEqual(calls, [
    ['status', '/foreign-repo'],
    ['inbox', 'codex-terminal-one', '/foreign-repo', 100],
  ]);
});

test('an idle opted-in Terminal worker receives a direct nudge for a durable message', async (t) => {
  const wakeCalls = [];
  const store = {
    status({ repoRoot }) {
      return {
        repoRoot,
        agents: [
          {
            agentId: 'codex-coordinator', kind: 'codex', live: true, status: 'ready', metadata: {},
            terminal: { tty: '/dev/ttys001', app: 'Terminal', processId: 1 },
          },
          {
            agentId: 'codex-worker', kind: 'codex', live: true, status: 'ready', metadata: { directInput: true },
            terminal: { tty: '/dev/ttys002', app: 'Terminal', processId: 2 },
          },
        ],
        leases: [],
        history: [],
      };
    },
    sendMessage() {
      return { messageId: 73, createdAt: 1 };
    },
  };
  const identity = {
    agentId: 'codex-coordinator',
    kind: 'codex',
    repoRoot: '/repo',
    terminal: { tty: '/dev/ttys001', app: 'Terminal', processId: 1 },
  };
  const server = createAgentHubMcpServer({
    store,
    identity,
    wake: async (input) => {
      wakeCalls.push(input);
      return { status: 'direct-input-sent', delivery: 'durable-inbox', messageId: input.messageId };
    },
  });
  const client = new Client({ name: 'server-direct-input-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const sent = text(await client.callTool({
    name: 'send_message',
    arguments: { to: 'codex-worker', body: 'Durable assignment is in the inbox.' },
  }));
  assert.deepEqual(sent.wake, { status: 'direct-input-sent', delivery: 'durable-inbox', messageId: 73 });
  assert.deepEqual(wakeCalls, [{
    agentId: 'codex-worker',
    kind: 'codex',
    terminal: { tty: '/dev/ttys002', app: 'Terminal', processId: 2 },
    messageId: 73,
    directInput: true,
  }]);
});
