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
const priorBinding = store.bindingForAgent(identity.agentId);
if (priorBinding) {
  identity.repoRoot = priorBinding.repoRoot;
  identity.autoRegister = true;
}
if (identity.autoRegister) {
  store.joinWorkspace({
    agentId: identity.agentId,
    kind: identity.kind,
    repoRoot: identity.repoRoot,
    role: 'auto',
    terminal: identity.terminal,
    metadata: {
      ...priorBinding?.metadata,
      transport: 'stdio',
      ...(process.env.AGENT_HUB_DIRECT_INPUT === undefined
        ? {}
        : { directInput: process.env.AGENT_HUB_DIRECT_INPUT === '1' }),
    },
  });
}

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

const requestedHeartbeatInterval = Number(process.env.AGENT_HUB_HEARTBEAT_MS);
const heartbeatInterval = Number.isFinite(requestedHeartbeatInterval) && requestedHeartbeatInterval >= 10
  ? requestedHeartbeatInterval
  : 30_000;
const heartbeatTimer = setInterval(() => {
  if (!identity.autoRegister) return;
  try {
    const root = identity.repoRoot;
    const touched = store.touchAgent({ agentId: identity.agentId, repoRoot: root });
    for (const lane of store.status({ repoRoot: root }).leases) {
      if (lane.ownerId === identity.agentId) {
        store.renewLane({ requesterId: identity.agentId, laneId: lane.laneId });
      }
    }
    void notifyPromotion(touched.promotedCoordinator);
  } catch (error) {
    process.stderr.write(`agent-hub heartbeat: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}, heartbeatInterval);
heartbeatTimer.unref();

let closing = false;
let storeOpen = true;
let markedOffline = false;
let retainingPresence = false;
function terminalParentIsAlive() {
  const parent = identity.terminal.processId;
  if (!Number.isSafeInteger(parent) || parent <= 1) return false;
  try {
    process.kill(parent, 0);
    return true;
  } catch {
    return false;
  }
}
function markOffline() {
  if (markedOffline || !storeOpen || !identity.autoRegister) return null;
  try {
    const departure = store.leaveWorkspace({ agentId: identity.agentId, repoRoot: identity.repoRoot });
    markedOffline = true;
    return departure;
  } catch {
    // The process may be closing after a partially initialized connection.
    return null;
  }
}
async function close({ retainPresence = false } = {}) {
  if (closing) return;
  closing = true;
  clearInterval(heartbeatTimer);
  await server.close();
  retainingPresence = retainPresence && terminalParentIsAlive();
  const departure = retainingPresence ? null : markOffline();
  await notifyPromotion(departure?.promotedCoordinator);
  store.close();
  storeOpen = false;
}

process.on('SIGINT', () => void close().finally(() => process.exit(0)));
process.on('SIGTERM', () => void close().finally(() => process.exit(0)));
process.stdin.once('end', () => void close({ retainPresence: true }).finally(() => process.exit(0)));
process.stdin.once('close', () => void close({ retainPresence: true }).finally(() => process.exit(0)));
process.once('exit', () => {
  if (!retainingPresence) markOffline();
});
process.on('uncaughtException', (error) => {
  process.stderr.write(`agent-hub: ${error instanceof Error ? error.stack : String(error)}\n`);
  void close().finally(() => process.exit(1));
});

await server.connect(transport);
