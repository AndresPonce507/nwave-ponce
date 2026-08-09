import { homedir } from 'node:os';
import { join } from 'node:path';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createAgentHubMcpServer } from './agent-hub-server.mjs';
import { AgentHubStore } from './agent-hub-store.mjs';
import { detectLocalIdentity } from './local-identity.mjs';
import { wakeTerminalAgent } from './terminal-wake.mjs';

const identity = detectLocalIdentity();
const dbPath = process.env.AGENT_HUB_DB_PATH || join(homedir(), '.agent-hub', 'hub.sqlite3');
const store = new AgentHubStore({ dbPath });
store.joinWorkspace({
  agentId: identity.agentId,
  kind: identity.kind,
  repoRoot: identity.repoRoot,
  role: 'auto',
  terminal: identity.terminal,
  metadata: { transport: 'stdio' },
});

const server = createAgentHubMcpServer({
  store,
  identity,
  wake: (target) => wakeTerminalAgent({
    ...target,
    disabled: process.env.AGENT_HUB_DISABLE_WAKE === '1',
  }),
});
const transport = new StdioServerTransport();
async function notifyPromotion(promotedCoordinator) {
  if (!promotedCoordinator) return;
  const promoted = store.status({ repoRoot: identity.repoRoot }).agents.find(
    ({ agentId }) => agentId === promotedCoordinator,
  );
  if (!promoted) return;
  await wakeTerminalAgent({
    agentId: promoted.agentId,
    kind: promoted.kind,
    terminal: promoted.terminal,
    disabled: process.env.AGENT_HUB_DISABLE_WAKE === '1',
  });
}

const heartbeatTimer = setInterval(() => {
  try {
    const touched = store.touchAgent({ agentId: identity.agentId, repoRoot: identity.repoRoot });
    void notifyPromotion(touched.promotedCoordinator);
  } catch (error) {
    process.stderr.write(`agent-hub heartbeat: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}, 30_000);
heartbeatTimer.unref();

let closing = false;
let storeOpen = true;
let markedOffline = false;
function markOffline() {
  if (markedOffline || !storeOpen) return null;
  try {
    const departure = store.leaveWorkspace({ agentId: identity.agentId, repoRoot: identity.repoRoot });
    markedOffline = true;
    return departure;
  } catch {
    // The process may be closing after a partially initialized connection.
    return null;
  }
}
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(heartbeatTimer);
  await server.close();
  const departure = markOffline();
  await notifyPromotion(departure?.promotedCoordinator);
  store.close();
  storeOpen = false;
}

process.on('SIGINT', () => void close().finally(() => process.exit(0)));
process.on('SIGTERM', () => void close().finally(() => process.exit(0)));
process.stdin.once('end', () => void close().finally(() => process.exit(0)));
process.stdin.once('close', () => void close().finally(() => process.exit(0)));
process.once('exit', markOffline);
process.on('uncaughtException', (error) => {
  process.stderr.write(`agent-hub: ${error instanceof Error ? error.stack : String(error)}\n`);
  void close().finally(() => process.exit(1));
});

await server.connect(transport);
