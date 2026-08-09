import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';

import { AgentHubStore, CoordinationConflict } from './agent-hub-store.mjs';
import { canonicalWorkspaceRoot } from './workspace-root.mjs';

const roleSchema = z.enum(['auto', 'coordinator', 'worker', 'reviewer']).default('auto');
const stringList = z.array(z.string()).default([]);

function result(value) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
  };
}

function toolError(error) {
  const payload = error instanceof CoordinationConflict
    ? { error: error.message, conflict: true, details: error.details }
    : { error: error instanceof Error ? error.message : String(error), conflict: false };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}

function registerTools(server, store, { identity = null, wake = async () => ({ status: 'durable-only' }) } = {}) {
  const agentId = (value) => {
    if (identity && value !== undefined && value !== identity.agentId) {
      throw new CoordinationConflict(`local agent ${identity.agentId} cannot act as ${value}`);
    }
    const resolved = identity?.agentId ?? value;
    if (!resolved) throw new TypeError('agent id is required when no local identity is available');
    return resolved;
  };
  const repoRoot = (value) => {
    const requested = value === undefined ? identity?.repoRoot : canonicalWorkspaceRoot(value);
    if (identity && requested !== identity.repoRoot) {
      throw new CoordinationConflict(`agent ${identity.agentId} joined ${identity.repoRoot}, requested ${requested}`);
    }
    const resolved = identity?.repoRoot ?? requested;
    if (!resolved) throw new TypeError('repo root is required when no local identity is available');
    return resolved;
  };
  const readRepoRoot = (value) => {
    const resolved = value ?? identity?.repoRoot;
    if (!resolved) throw new TypeError('repo root is required when no local identity is available');
    return canonicalWorkspaceRoot(resolved);
  };
  const joinRepoRoot = (value) => identity && value !== undefined
    ? canonicalWorkspaceRoot(value)
    : repoRoot(value);
  const agentKind = (value) => {
    if (identity && value !== undefined && value !== identity.kind) {
      throw new CoordinationConflict(`local agent kind is bound to ${identity.kind}`);
    }
    return identity?.kind ?? value ?? 'agent';
  };
  const wakeRegisteredAgent = async (target, root, { messageId = null, directInputEligible = null } = {}) => {
    const workspace = store.status({ repoRoot: root });
    const registered = workspace.agents.find(({ agentId: id }) => id === target);
    const idle = registered?.status === 'ready'
      && !workspace.leases.some(({ ownerId }) => ownerId === target);
    return registered?.live
      ? wake({
        agentId: target,
        kind: registered.kind,
        terminal: registered.terminal,
        messageId,
        directInput: registered.metadata?.directInput === true
          && (directInputEligible ?? idle),
      })
      : { status: 'durable-only', reason: 'target is not live' };
  };
  const add = (name, definition, handler) => {
    server.registerTool(name, definition, async (input) => {
      try {
        return result(await handler(input));
      } catch (error) {
        return toolError(error);
      }
    });
  };

  add('whoami', {
    title: 'Show this local agent identity',
    description: 'Returns the automatically detected terminal instance, role, workspace, and current coordination state.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => {
    if (!identity) throw new TypeError('local identity is unavailable on the shared HTTP transport');
    const joined = store.status({ repoRoot: identity.repoRoot }).agents.find(({ agentId: id }) => id === identity.agentId);
    if (!joined) throw new CoordinationConflict(`agent ${identity.agentId} has not joined ${identity.repoRoot}`);
    return { ...identity, role: joined.role, status: joined.status, currentTask: joined.currentTask };
  });

  add('join_workspace', {
    title: 'Join local coordination workspace',
    description: 'Registers one terminal/model instance. The first live instance becomes coordinator; later instances become workers.',
    inputSchema: {
      agent_id: z.string().optional(),
      kind: z.string().optional(),
      repo_root: z.string().optional(),
      role: roleSchema,
      terminal_tty: z.string().optional(),
      terminal_app: z.string().optional(),
      process_id: z.number().int().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ agent_id, kind, repo_root, role, terminal_tty, terminal_app, process_id, metadata }) => {
    const targetRoot = joinRepoRoot(repo_root);
    const previousRoot = identity?.repoRoot;
    if (identity && previousRoot !== targetRoot) {
      const active = store.status({ repoRoot: previousRoot }).leases.some(({ ownerId }) => ownerId === identity.agentId);
      if (active) throw new CoordinationConflict('cannot rebind a terminal with active lanes');
    }
    const joined = store.joinWorkspace({
      agentId: agentId(agent_id),
      kind: agentKind(kind),
      repoRoot: targetRoot,
      role,
      terminal: identity?.terminal ?? {
        tty: terminal_tty,
        app: terminal_app,
        processId: process_id,
      },
      metadata,
    });
    if (identity && previousRoot !== joined.repoRoot) {
      try {
        store.leaveWorkspace({ agentId: identity.agentId, repoRoot: previousRoot });
      } catch {
        // Initial transports may not have completed their automatic join.
      }
      identity.repoRoot = joined.repoRoot;
      identity.autoRegister = true;
    }
    return joined;
  });

  add('heartbeat', {
    title: 'Publish agent heartbeat',
    description: 'Refreshes liveness and shares the current task, status, commit, and test evidence metadata.',
    inputSchema: {
      agent_id: z.string().optional(),
      repo_root: z.string().optional(),
      status: z.string().default('working'),
      current_task: z.string().nullable().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ agent_id, repo_root, status, current_task, metadata }) =>
    store.heartbeat({
      agentId: agentId(agent_id),
      repoRoot: repoRoot(repo_root),
      status,
      currentTask: current_task ?? null,
      metadata: metadata ?? null,
    }));

  add('send_message', {
    title: 'Send durable coordination message',
    description: 'Sends a durable task, decision, blocker, evidence, or ordinary message to another registered agent instance.',
    inputSchema: {
      from: z.string().optional(),
      to: z.string(),
      repo_root: z.string().optional(),
      kind: z.enum(['message', 'decision', 'blocker', 'evidence', 'status']).default('message'),
      body: z.string(),
      task_id: z.string().nullable().optional(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, async ({ from, to, repo_root, kind: messageKind, body, task_id }) => {
    const root = repoRoot(repo_root);
    const sent = store.sendMessage({
      from: agentId(from),
      to,
      repoRoot: root,
      kind: messageKind,
      body,
      taskId: task_id ?? null,
    });
    return { ...sent, wake: await wakeRegisteredAgent(to, root, { messageId: sent.messageId }) };
  });

  add('set_direct_input', {
    title: 'Enable or disable direct Terminal input nudges',
    description: 'Opt in this idle Terminal tab to a fixed macOS typed nudge for newly delivered durable Hub messages. The inbox remains authoritative.',
    inputSchema: {
      agent_id: z.string().optional(),
      repo_root: z.string().optional(),
      enabled: z.boolean(),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ agent_id, repo_root, enabled }) => {
    const id = agentId(agent_id);
    const root = repoRoot(repo_root);
    const current = store.status({ repoRoot: root }).agents.find(({ agentId: currentId }) => currentId === id);
    if (!current) throw new CoordinationConflict(`agent ${id} has not joined ${root}`);
    const metadata = { ...current.metadata, directInput: enabled };
    store.heartbeat({
      agentId: id,
      repoRoot: root,
      status: current.status,
      currentTask: current.currentTask,
      metadata,
    });
    return { enabled, repoRoot: root, agentId: id, delivery: 'durable-inbox-plus-direct-nudge' };
  });

  add('inbox', {
    title: 'Read unacknowledged messages',
    description: 'Returns durable unacknowledged messages without deleting them.',
    inputSchema: {
      agent_id: z.string().optional(),
      repo_root: z.string().optional(),
      limit: z.number().int().min(1).max(500).default(100),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ agent_id, repo_root, limit }) => ({
    messages: store.inbox({ agentId: agentId(agent_id), repoRoot: repo_root ? readRepoRoot(repo_root) : identity?.repoRoot ?? null, limit }),
  }));

  add('wait_for_messages', {
    title: 'Wait briefly for coordination events',
    description: 'Long-polls the durable inbox so active workers can receive assignments, blockers, and decisions quickly without tmux.',
    inputSchema: {
      agent_id: z.string().optional(),
      repo_root: z.string().optional(),
      timeout_ms: z.number().int().min(0).max(30_000).default(10_000),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ agent_id, repo_root, timeout_ms }) => {
    const deadline = Date.now() + timeout_ms;
    do {
      const messages = store.inbox({
        agentId: agentId(agent_id),
        repoRoot: repo_root ? readRepoRoot(repo_root) : identity?.repoRoot ?? null,
      });
      if (messages.length > 0) return { messages };
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, deadline - Date.now())));
    } while (true);
    return { messages: [] };
  });

  add('acknowledge_messages', {
    title: 'Acknowledge handled messages',
    description: 'Marks only the named recipient messages handled. Unacknowledged messages remain durable.',
    inputSchema: {
      agent_id: z.string().optional(),
      message_ids: z.array(z.number().int()).min(1),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ agent_id, message_ids }) =>
    store.acknowledgeMessages({ agentId: agentId(agent_id), messageIds: message_ids }));

  const laneSchema = {
    owner_id: z.string(),
    repo_root: z.string().optional(),
    run_id: z.string().min(1),
    task_id: z.string(),
    worktree: z.string(),
    branch: z.string(),
    base_commit: z.string(),
    paths: stringList,
    flows: stringList,
    artifacts: stringList,
    migration: z.boolean().default(false),
    lane_type: z.enum(['work', 'integration']).default('work'),
    depends_on: stringList,
    lease_seconds: z.number().int().min(15).max(86_400).default(900),
  };

  add('claim_lane', {
    title: 'Claim an isolated delivery lane',
    description: 'Transactionally claims disjoint files, user flows, generated artifacts, and migration ownership. Overlap fails closed.',
    inputSchema: { requester_id: z.string().optional(), ...laneSchema },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ requester_id, owner_id, repo_root, run_id, task_id, worktree, branch, base_commit, paths, flows, artifacts, migration, lane_type, depends_on, lease_seconds }) =>
    store.claimLane({
      requesterId: agentId(requester_id),
      ownerId: owner_id,
      repoRoot: repoRoot(repo_root),
      runId: run_id,
      taskId: task_id,
      worktree,
      branch,
      baseCommit: base_commit,
      paths,
      flows,
      artifacts,
      migration,
      laneType: lane_type,
      dependsOn: depends_on,
      leaseSeconds: lease_seconds,
    }));

  add('dispatch_lane', {
    title: 'Dispatch a safe parallel delivery lane',
    description: 'Coordinator-only atomic lane claim plus durable assignment contract to a worker.',
    inputSchema: { coordinator_id: z.string().optional(), contract: z.string(), ...laneSchema },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, async ({ coordinator_id, contract, owner_id, repo_root, run_id, task_id, worktree, branch, base_commit, paths, flows, artifacts, migration, lane_type, depends_on, lease_seconds }) => {
    const root = repoRoot(repo_root);
    const beforeDispatch = store.status({ repoRoot: root });
    const targetBeforeDispatch = beforeDispatch.agents.find(({ agentId: id }) => id === owner_id);
    const targetWasIdle = targetBeforeDispatch?.status === 'ready'
      && !beforeDispatch.leases.some(({ ownerId }) => ownerId === owner_id);
    const lane = store.dispatchLane({
      coordinatorId: agentId(coordinator_id),
      contract,
      ownerId: owner_id,
      repoRoot: root,
      runId: run_id,
      taskId: task_id,
      worktree,
      branch,
      baseCommit: base_commit,
      paths,
      flows,
      artifacts,
      migration,
      laneType: lane_type,
      dependsOn: depends_on,
      leaseSeconds: lease_seconds,
    });
    return {
      ...lane,
      wake: await wakeRegisteredAgent(owner_id, root, {
        messageId: lane.messageId,
        directInputEligible: targetWasIdle,
      }),
    };
  });

  add('renew_lane', {
    title: 'Renew a live lane lease',
    description: 'Extends a lane lease while a worker is still progressing.',
    inputSchema: {
      requester_id: z.string().optional(),
      lane_id: z.string(),
      lease_seconds: z.number().int().min(15).max(86_400).default(900),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ requester_id, lane_id, lease_seconds }) =>
    store.renewLane({ requesterId: agentId(requester_id), laneId: lane_id, leaseSeconds: lease_seconds }));

  add('finish_lane', {
    title: 'Finish a delivery lane',
    description: 'Releases a lane as completed, failed, or cancelled and records its test/commit evidence.',
    inputSchema: {
      requester_id: z.string().optional(),
      lane_id: z.string(),
      outcome: z.enum(['completed', 'failed', 'cancelled']),
      evidence: z.record(z.string(), z.unknown()).default({}),
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, ({ requester_id, lane_id, outcome, evidence }) =>
    store.finishLane({ requesterId: agentId(requester_id), laneId: lane_id, outcome, evidence }));

  add('status', {
    title: 'Show live coordination status',
    description: 'Lists agents, roles, heartbeats, active leases, worktrees, and declared boundaries for one repository.',
    inputSchema: { repo_root: z.string().optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ repo_root }) => store.status({ repoRoot: readRepoRoot(repo_root) }));
}

export function createAgentHubMcpServer({ store, identity = null, wake } = {}) {
  if (!store) throw new TypeError('store is required');
  const server = new McpServer({
    name: 'nwave-ponce-agent-hub',
    version: '0.1.0',
  });
  registerTools(server, store, { identity, wake });
  return server;
}

export async function createAgentHubHttpServer() {
  throw new Error('shared HTTP transport is disabled; use per-terminal stdio identity binding');
}
