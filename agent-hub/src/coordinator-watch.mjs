const DEFAULT_STALE_AFTER_MS = 40_000;

/**
 * Selects only safe, durable nudges.  Scheduling remains the coordinator's
 * job: this watchdog never claims a lane, edits a checkout, or invents work.
 */
export function coordinatorWatchDirectives(workspace, {
  now = Date.now(),
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
} = {}) {
  const coordinator = workspace.agents.find((agent) => agent.role === 'coordinator' && agent.live);
  if (!coordinator) return [];

  const directives = [];
  const readyWorkers = workspace.agents.filter((agent) =>
    agent.agentId !== coordinator.agentId && agent.live && agent.status === 'ready');
  if (readyWorkers.length > 0) {
    directives.push({
      to: coordinator.agentId,
      kind: 'watchdog-ready-capacity',
      body: `Watchdog: ${readyWorkers.length} ready worker terminal(s) are available. Recompute legal dependency-ready lanes now, dispatch every safe disjoint lane, or record the concrete serial/JIT gate that prevents dispatch.`,
    });
  }

  for (const lease of workspace.leases) {
    const owner = workspace.agents.find((agent) => agent.agentId === lease.ownerId);
    if (!owner || !owner.live) continue;
    if (owner.status === 'ready') {
      directives.push({
        to: owner.agentId,
        kind: 'watchdog-active-owner-ready',
        taskId: lease.taskId,
        body: `Watchdog: lane ${lease.laneId} is active but you report ready. Read and acknowledge your assignment, begin the leased work, and heartbeat working now.`,
      });
      continue;
    }
    if (now - owner.lastSeenAt <= staleAfterMs) continue;
    directives.push({
      to: owner.agentId,
      kind: 'watchdog-stale-owner',
      taskId: lease.taskId,
      body: `Watchdog: your active lane ${lease.laneId} has no recent heartbeat. Renew it, publish a concrete blocker, or finish it with evidence now.`,
    });
  }
  return directives;
}
