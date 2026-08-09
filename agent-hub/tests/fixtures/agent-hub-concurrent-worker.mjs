import { AgentHubStore } from '../../src/agent-hub-store.mjs';

function waitUntil(epochMilliseconds) {
  const delay = epochMilliseconds - Date.now();
  if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
}

let store;
try {
  waitUntil(Number(process.env.START_AT || 0));
  store = new AgentHubStore({ dbPath: process.env.AGENT_HUB_DB_PATH });
  const action = process.env.AGENT_HUB_ACTION;
  const value = action === 'join'
    ? store.joinWorkspace({
        agentId: process.env.AGENT_HUB_AGENT_ID,
        kind: process.env.AGENT_HUB_KIND || 'codex',
        repoRoot: process.env.AGENT_HUB_REPO_ROOT,
      })
    : store.claimLane(JSON.parse(process.env.AGENT_HUB_INPUT));
  process.stdout.write(`${JSON.stringify({ ok: true, value })}\n`);
} catch (error) {
  process.stdout.write(`${JSON.stringify({
    ok: false,
    name: error instanceof Error ? error.name : 'Error',
    error: error instanceof Error ? error.message : String(error),
  })}\n`);
} finally {
  store?.close();
}
