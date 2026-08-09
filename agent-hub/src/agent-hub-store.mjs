import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, posix, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { isAgentHubRuntimeRelease } from './local-identity.mjs';
import { canonicalWorkspaceRoot } from './workspace-root.mjs';

const DEFAULT_LEASE_SECONDS = 15 * 60;
const AGENT_TTL_MS = 15 * 60 * 1000;

function wait(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function acquireInitializationLock(lockPath, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      mkdirSync(lockPath, { mode: 0o700 });
      return () => {
        try {
          rmdirSync(lockPath);
        } catch {
          // A concurrently recovered stale lock may already be gone.
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 30_000) rmdirSync(lockPath);
      } catch (staleError) {
        if (staleError?.code !== 'ENOENT' && staleError?.code !== 'ENOTEMPTY') throw staleError;
      }
      if (Date.now() >= deadline) throw new Error(`timed out initializing agent hub database ${lockPath}`);
      wait(10);
    }
  }
}

export class CoordinationConflict extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'CoordinationConflict';
    this.details = details;
  }
}

function json(value) {
  return JSON.stringify(value ?? null);
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  return JSON.parse(value);
}

function canonicalRepoRoot(repoRoot) {
  if (typeof repoRoot !== 'string' || repoRoot.trim() === '') {
    throw new TypeError('repoRoot is required');
  }
  return canonicalWorkspaceRoot(repoRoot);
}

function normalizeFilesystemCase(value) {
  const unicodeNormalized = value.normalize('NFC');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? unicodeNormalized.toLowerCase()
    : unicodeNormalized;
}

function canonicalWorktree(value, repoRoot = null) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError('worktree is required');
  const resolved = resolve(value);
  if (!existsSync(resolved)) {
    if (repoRoot && existsSync(repoRoot)) throw new TypeError(`worktree must exist: ${resolved}`);
    return resolved;
  }
  const existing = realpathSync(resolved);
  try {
    const topLevel = realpathSync(execFileSync('/usr/bin/git', ['-C', existing, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim());
    if (repoRoot && canonicalWorkspaceRoot(topLevel) !== repoRoot) {
      throw new TypeError(`worktree ${topLevel} does not belong to ${repoRoot}`);
    }
    return topLevel;
  } catch (error) {
    if (error instanceof TypeError) throw error;
    if (repoRoot && existsSync(repoRoot)) throw new TypeError(`worktree is not a Git worktree: ${existing}`);
    return existing;
  }
}

function worktreesEqual(left, right) {
  return normalizeFilesystemCase(canonicalWorktree(left)) === normalizeFilesystemCase(canonicalWorktree(right));
}

function validateWorktreeContract({ worktree, repoRoot, branch, baseCommit }) {
  if (!existsSync(repoRoot)) return;
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', worktree, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const actualBranch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (actualBranch !== branch) throw new TypeError(`worktree branch is ${actualBranch}, not ${branch}`);
  const actualHead = git('rev-parse', 'HEAD');
  let declaredBase;
  try {
    declaredBase = git('rev-parse', `${baseCommit}^{commit}`);
  } catch {
    throw new TypeError(`baseCommit is not a commit in the worktree: ${baseCommit}`);
  }
  if (actualHead !== declaredBase) throw new TypeError(`worktree HEAD ${actualHead} does not equal baseCommit ${declaredBase}`);
  if (git('status', '--porcelain') !== '') throw new TypeError(`worktree must be clean before leasing: ${worktree}`);
  const worktreeList = execFileSync('/usr/bin/git', [
    '-C', repoRoot, 'worktree', 'list', '--porcelain',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const primary = worktreeList.match(/^worktree (.+)$/m)?.[1];
  if (primary && worktreesEqual(worktree, primary)) {
    throw new TypeError('delivery lanes require an isolated linked worktree, not the primary checkout');
  }
}

function canonicalScopePath(value, worktree) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('scope paths must be non-empty strings');
  }
  const slashPath = value.replaceAll('\\', '/');
  if (isAbsolute(slashPath)) {
    throw new TypeError(`scope path must be relative: ${value}`);
  }
  const normalized = posix.normalize(slashPath.normalize('NFC')).replace(/^\.\//, '');
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new TypeError(`scope path escapes the repository: ${value}`);
  }
  const relativePath = normalized === '' ? '.' : normalized;
  let component = worktree;
  for (const segment of relativePath.split('/')) {
    if (segment === '.') continue;
    component = resolve(component, segment);
    try {
      const componentStatus = lstatSync(component);
      if (!componentStatus.isSymbolicLink()) continue;
      let linkedTarget;
      try {
        linkedTarget = realpathSync(component);
      } catch {
        throw new TypeError(`scope path contains a dangling symlink: ${value}`);
      }
      const linkedRelative = relative(worktree, linkedTarget).replaceAll('\\', '/');
      if (linkedRelative === '..' || linkedRelative.startsWith('../')) {
        throw new TypeError(`scope path escapes the worktree through a symlink: ${value}`);
      }
      component = linkedTarget;
    } catch (error) {
      if (error?.code === 'ENOENT') break;
      throw error;
    }
  }
  const candidate = resolve(worktree, relativePath);
  let existingAncestor = candidate;
  const missingSegments = [];
  while (!existsSync(existingAncestor)) {
    const parent = dirname(existingAncestor);
    if (parent === existingAncestor) break;
    missingSegments.unshift(basename(existingAncestor));
    existingAncestor = parent;
  }
  const resolvedTarget = resolve(realpathSync(existingAncestor), ...missingSegments);
  const canonicalRelative = relative(worktree, resolvedTarget).replaceAll('\\', '/');
  if (canonicalRelative === '..' || canonicalRelative.startsWith('../')) {
    throw new TypeError(`scope path escapes the worktree through a symlink: ${value}`);
  }
  return normalizeFilesystemCase(canonicalRelative === '' ? '.' : canonicalRelative);
}

function uniqueStrings(values, label, map = (value) => value.trim()) {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be an array`);
  const normalized = values.map((value) => {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new TypeError(`${label} must contain non-empty strings`);
    }
    return map(value);
  });
  return [...new Set(normalized)].sort();
}

function pathsOverlap(left, right) {
  if (left === '.' || right === '.') return true;
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function firstIntersection(left, right, comparator = (a, b) => a === b) {
  for (const a of left) {
    for (const b of right) {
      if (comparator(a, b)) return [a, b];
    }
  }
  return null;
}

function requireId(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new TypeError(`${label} must match [A-Za-z0-9][A-Za-z0-9._:-]{0,127}`);
  }
  return value;
}

function validateCompletionEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new TypeError('completed lanes require evidence');
  }
  if (typeof evidence.commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(evidence.commit)) {
    throw new TypeError('completed lanes require a 7-64 character commit hash');
  }
  if (
    !Array.isArray(evidence.tests)
    || evidence.tests.length === 0
    || evidence.tests.some((test) => (
      !test
      || typeof test.command !== 'string'
      || test.command.trim() === ''
      || test.status !== 'PASS'
    ))
  ) {
    throw new TypeError('completed lanes require one or more passing test command records');
  }
}

function completionGit(worktree, ...args) {
  return execFileSync('/usr/bin/git', ['-C', worktree, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function verifyCompletionCommit(evidence, lane) {
  if (!existsSync(lane.worktree)) return;
  let resolvedCommit;
  try {
    resolvedCommit = completionGit(lane.worktree, 'rev-parse', `${evidence.commit}^{commit}`);
  } catch {
    throw new CoordinationConflict(`completion commit does not exist in lane worktree: ${evidence.commit}`);
  }
  const head = completionGit(lane.worktree, 'rev-parse', 'HEAD');
  if (resolvedCommit !== head) {
    throw new CoordinationConflict(`completion commit ${resolvedCommit} is not lane HEAD ${head}`);
  }
  const branch = completionGit(lane.worktree, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== lane.branch) {
    throw new CoordinationConflict(`completion branch is ${branch}, not leased branch ${lane.branch}`);
  }
  try {
    execFileSync('/usr/bin/git', [
      '-C', lane.worktree, 'merge-base', '--is-ancestor', lane.base_commit, resolvedCommit,
    ], { stdio: 'ignore' });
  } catch {
    throw new CoordinationConflict(
      `completion commit ${resolvedCommit} does not descend from leased base ${lane.base_commit}`,
    );
  }
  if (completionGit(lane.worktree, 'status', '--porcelain') !== '') {
    throw new CoordinationConflict('lane worktree must be clean and fully committed before completion');
  }
}

function rerunCompletionTests(evidence, lane) {
  if (!existsSync(lane.worktree)) return;
  for (const test of evidence.tests) {
    try {
      execFileSync('/bin/zsh', ['-lc', test.command], {
        cwd: lane.worktree,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15 * 60 * 1000,
        maxBuffer: 10 * 1024 * 1024,
      });
    } catch (error) {
      throw new CoordinationConflict(`completion test failed: ${test.command}`, {
        exitCode: error?.status ?? null,
      });
    }
  }
}

export class AgentHubStore {
  constructor({ dbPath, clock = () => Date.now(), runtimeHome = undefined }) {
    if (typeof dbPath !== 'string' || dbPath.trim() === '') {
      throw new TypeError('dbPath is required');
    }
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.clock = clock;
    this.runtimeHome = runtimeHome;
    const releaseInitializationLock = acquireInitializationLock(`${dbPath}.init-lock`);
    try {
      this.db = new DatabaseSync(dbPath);
      chmodSync(dbPath, 0o600);
      this.db.exec('PRAGMA busy_timeout = 10000;');
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      this.#createSchema();
    } finally {
      releaseInitializationLock();
    }
  }

  #createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        agent_id TEXT NOT NULL,
        repo_root TEXT NOT NULL,
        kind TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('coordinator', 'worker', 'reviewer')),
        terminal_tty TEXT,
        terminal_app TEXT,
        process_id INTEGER,
        status TEXT NOT NULL DEFAULT 'ready',
        current_task TEXT,
        last_seen_at INTEGER NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (agent_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        message_id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        repo_root TEXT NOT NULL,
        kind TEXT NOT NULL,
        body TEXT NOT NULL,
        task_id TEXT,
        created_at INTEGER NOT NULL,
        acknowledged_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS messages_recipient_unread
        ON messages (recipient, acknowledged_at, message_id);

      CREATE TABLE IF NOT EXISTS leases (
        lane_id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        run_id TEXT NOT NULL DEFAULT 'legacy',
        task_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        lane_type TEXT NOT NULL CHECK (lane_type IN ('work', 'integration')),
        worktree TEXT NOT NULL,
        branch TEXT NOT NULL,
        base_commit TEXT NOT NULL,
        paths_json TEXT NOT NULL,
        flows_json TEXT NOT NULL,
        artifacts_json TEXT NOT NULL,
        migration INTEGER NOT NULL CHECK (migration IN (0, 1)),
        depends_on_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'failed', 'cancelled', 'expired')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        completed_at INTEGER,
        evidence_json TEXT
      );
      CREATE INDEX IF NOT EXISTS leases_repo_status
        ON leases (repo_root, status, expires_at);
      CREATE INDEX IF NOT EXISTS leases_repo_task
        ON leases (repo_root, task_id, created_at);

      CREATE TABLE IF NOT EXISTS events (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_root TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        task_id TEXT,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    const leaseColumns = this.db.prepare('PRAGMA table_info(leases)').all().map(({ name }) => name);
    if (!leaseColumns.includes('run_id')) {
      this.db.exec("ALTER TABLE leases ADD COLUMN run_id TEXT NOT NULL DEFAULT 'legacy';");
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS leases_repo_run ON leases (repo_root, run_id, status);');
    this.#migrateLegacyRepoRoots();
  }

  #migrateLegacyRepoRoots() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const storedRoots = this.db.prepare(`
        SELECT repo_root FROM agents
        UNION SELECT repo_root FROM messages
        UNION SELECT repo_root FROM leases
        UNION SELECT repo_root FROM events
      `).all().map(({ repo_root: root }) => root);
      const rootMap = new Map(storedRoots.map((root) => [root, canonicalRepoRoot(root)]));
      const agentPrimaryKey = this.db.prepare('PRAGMA table_info(agents)').all()
        .filter(({ pk }) => Number(pk) > 0)
        .sort((left, right) => Number(left.pk) - Number(right.pk))
        .map(({ name }) => name);
      const requiresGlobalAgentKey = agentPrimaryKey.length !== 1 || agentPrimaryKey[0] !== 'agent_id';
      const rootsChanged = [...rootMap].some(([legacyRoot, canonicalRoot]) => legacyRoot !== canonicalRoot);

      // An older database can bind one terminal identity to multiple checkout paths.
      // Coalescing is transactional: readers never observe a partly-migrated root
      // family, and the most-recent agent binding wins deterministically.
      this.db.exec('DROP INDEX IF EXISTS agents_one_coordinator;');

      const storedAgents = this.db.prepare('SELECT * FROM agents').all();
      const isRuntimeRelease = (root) => (this.runtimeHome === undefined
        ? isAgentHubRuntimeRelease(root)
        : isAgentHubRuntimeRelease(root, { home: this.runtimeHome }));
      const runtimeReleaseBindings = new Map();
      const agents = storedAgents.filter((row) => {
        const canonicalRoot = rootMap.get(row.repo_root) ?? row.repo_root;
        if (!isRuntimeRelease(row.repo_root) && !isRuntimeRelease(canonicalRoot)) return true;
        runtimeReleaseBindings.set(`${row.agent_id}\0${canonicalRoot}`, canonicalRoot);
        return false;
      });
      const mergedAgents = new Map();
      for (const row of agents) {
        const migrated = { ...row, repo_root: rootMap.get(row.repo_root) ?? row.repo_root };
        const key = migrated.agent_id;
        const current = mergedAgents.get(key);
        if (
          !current
          || Number(migrated.last_seen_at) > Number(current.last_seen_at)
          || (
            Number(migrated.last_seen_at) === Number(current.last_seen_at)
            && migrated.repo_root === row.repo_root
            && current.repo_root !== row.repo_root
          )
        ) {
          mergedAgents.set(key, migrated);
        }
      }

      const discardedBindings = new Map();
      for (const row of agents) {
        const discardedRoot = rootMap.get(row.repo_root) ?? row.repo_root;
        const retained = mergedAgents.get(row.agent_id);
        if (retained && retained.repo_root !== discardedRoot) {
          discardedBindings.set(`${row.agent_id}\0${discardedRoot}`, {
            reason: 'discarded-agent-binding',
            retainedRepoRoot: retained.repo_root,
          });
        }
      }
      for (const [bindingKey, runtimeRoot] of runtimeReleaseBindings) {
        const [agentId] = bindingKey.split('\0', 1);
        discardedBindings.set(bindingKey, {
          reason: 'runtime-release-binding',
          retainedRepoRoot: mergedAgents.get(agentId)?.repo_root ?? null,
        });
      }
      if (discardedBindings.size > 0) {
        const migratedAt = this.clock();
        const activeLeases = this.db.prepare(`
          SELECT lane_id, repo_root, task_id, owner_id FROM leases WHERE status = 'active'
        `).all();
        const expireLease = this.db.prepare(`
          UPDATE leases SET status = 'expired', completed_at = ?
          WHERE lane_id = ? AND status = 'active'
        `);
        for (const lease of activeLeases) {
          const leaseRoot = rootMap.get(lease.repo_root) ?? lease.repo_root;
          const discardedBinding = discardedBindings.get(`${lease.owner_id}\0${leaseRoot}`);
          if (!discardedBinding) continue;
          if (expireLease.run(migratedAt, lease.lane_id).changes !== 1) continue;
          this.#event(leaseRoot, 'agent-binding-lease-expired', 'agent-hub', lease.task_id, {
            laneId: lease.lane_id,
            ownerId: lease.owner_id,
            reason: discardedBinding.reason,
            retainedRepoRoot: discardedBinding.retainedRepoRoot,
          }, migratedAt);
        }
      }

      if (
        requiresGlobalAgentKey
        || rootsChanged
        || runtimeReleaseBindings.size > 0
        || mergedAgents.size !== agents.length
      ) {
        this.db.exec(`
          CREATE TABLE agents_replacement (
            agent_id TEXT NOT NULL PRIMARY KEY,
            repo_root TEXT NOT NULL,
            kind TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('coordinator', 'worker', 'reviewer')),
            terminal_tty TEXT,
            terminal_app TEXT,
            process_id INTEGER,
            status TEXT NOT NULL DEFAULT 'ready',
            current_task TEXT,
            last_seen_at INTEGER NOT NULL,
            metadata_json TEXT NOT NULL DEFAULT '{}'
          );
        `);
        const insertAgent = this.db.prepare(`
          INSERT INTO agents_replacement (
            agent_id, repo_root, kind, role, terminal_tty, terminal_app,
            process_id, status, current_task, last_seen_at, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const row of mergedAgents.values()) {
          insertAgent.run(
            row.agent_id,
            row.repo_root,
            row.kind,
            row.role,
            row.terminal_tty,
            row.terminal_app,
            row.process_id,
            row.status,
            row.current_task,
            row.last_seen_at,
            row.metadata_json,
          );
        }
        this.db.exec('DROP TABLE agents; ALTER TABLE agents_replacement RENAME TO agents;');
      }

      for (const [legacyRoot, canonicalRoot] of rootMap) {
        if (legacyRoot === canonicalRoot) continue;
        for (const table of ['messages', 'leases', 'events']) {
          this.db.prepare(`UPDATE ${table} SET repo_root = ? WHERE repo_root = ?`).run(canonicalRoot, legacyRoot);
        }
      }

      this.db.exec(`
        WITH ranked AS (
          SELECT rowid, ROW_NUMBER() OVER (
            PARTITION BY repo_root ORDER BY last_seen_at DESC, agent_id
          ) AS coordinator_rank
          FROM agents WHERE role = 'coordinator'
        )
        UPDATE agents SET role = 'worker'
        WHERE rowid IN (SELECT rowid FROM ranked WHERE coordinator_rank > 1);
        CREATE UNIQUE INDEX agents_one_coordinator
          ON agents (repo_root) WHERE role = 'coordinator';
      `);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  bindingForAgent(agentId) {
    const id = requireId(agentId, 'agentId');
    const row = this.db.prepare('SELECT * FROM agents WHERE agent_id = ?').get(id);
    if (!row) return null;
    return {
      agentId: row.agent_id,
      repoRoot: row.repo_root,
      kind: row.kind,
      role: row.role,
      status: row.status,
      currentTask: row.current_task,
      lastSeenAt: Number(row.last_seen_at),
      terminal: {
        tty: row.terminal_tty,
        app: row.terminal_app,
        processId: row.process_id === null ? null : Number(row.process_id),
      },
      metadata: parseJson(row.metadata_json, {}),
    };
  }

  joinWorkspace({ agentId, kind, repoRoot, role = 'auto', terminal = {}, metadata = {} }) {
    const id = requireId(agentId, 'agentId');
    const root = canonicalRepoRoot(repoRoot);
    if (typeof kind !== 'string' || kind.trim() === '') throw new TypeError('kind is required');
    if (!['auto', 'coordinator', 'worker', 'reviewer'].includes(role)) {
      throw new TypeError('role must be auto, coordinator, worker, or reviewer');
    }
    const now = this.clock();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existingBinding = this.db.prepare('SELECT * FROM agents WHERE agent_id = ?').get(id);
      const previousRoot = existingBinding?.repo_root ?? null;
      if (existingBinding?.repo_root === root && existingBinding.role === 'coordinator' && role !== 'auto' && role !== 'coordinator') {
        throw new CoordinationConflict(`active coordinator ${id} must use handoffCoordinator or leaveWorkspace`);
      }
      if (previousRoot && previousRoot !== root) {
        this.#expireLeases(previousRoot, now);
        const activeLane = this.db.prepare(`
          SELECT lane_id FROM leases
          WHERE repo_root = ? AND owner_id = ? AND status = 'active' AND expires_at > ?
          LIMIT 1
        `).get(previousRoot, id, now);
        if (activeLane) {
          throw new CoordinationConflict(`agent ${id} cannot rebind with active lane ${activeLane.lane_id}`);
        }
      }
      const coordinator = this.db.prepare(`
        SELECT agent_id FROM agents
        WHERE repo_root = ? AND role = 'coordinator' AND last_seen_at > ? AND agent_id <> ?
        LIMIT 1
      `).get(root, now - AGENT_TTL_MS, id);
      let selectedRole = role;
      if (role === 'auto') selectedRole = coordinator ? 'worker' : 'coordinator';
      if (role === 'coordinator' && coordinator) {
        throw new CoordinationConflict(`live coordinator ${coordinator.agent_id} already owns ${root}`);
      }
      if (selectedRole === 'coordinator') {
        this.db.prepare(`
          UPDATE agents SET role = 'worker'
          WHERE repo_root = ? AND role = 'coordinator' AND agent_id <> ?
        `).run(root, id);
      }

      this.db.prepare(`
        INSERT INTO agents (
          agent_id, repo_root, kind, role, terminal_tty, terminal_app,
          process_id, status, current_task, last_seen_at, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', NULL, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          repo_root = excluded.repo_root,
          kind = excluded.kind,
          role = excluded.role,
          terminal_tty = excluded.terminal_tty,
          terminal_app = excluded.terminal_app,
          process_id = excluded.process_id,
          status = 'ready',
          current_task = NULL,
          last_seen_at = excluded.last_seen_at,
          metadata_json = excluded.metadata_json
      `).run(
        id,
        root,
        kind.trim(),
        selectedRole,
        terminal.tty ?? null,
        terminal.app ?? null,
        terminal.processId ?? null,
        now,
        json(metadata),
      );

      if (previousRoot && previousRoot !== root) {
        this.#event(previousRoot, 'agent-rebound', id, null, { repoRoot: root }, now);
        this.#promoteCoordinator(previousRoot, now);
      }
      this.#event(root, 'agent-joined', id, null, { role: selectedRole, kind: kind.trim() }, now);
      this.db.exec('COMMIT');
      return { agentId: id, repoRoot: root, role: selectedRole, lastSeenAt: now };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  handoffCoordinator({ fromAgentId, toAgentId, repoRoot }) {
    const from = requireId(fromAgentId, 'fromAgentId');
    const to = requireId(toAgentId, 'toAgentId');
    if (from === to) throw new TypeError('coordinator handoff requires distinct agents');
    const root = canonicalRepoRoot(repoRoot);
    const now = this.clock();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const source = this.#requireAgent(from, root);
      const target = this.#requireAgent(to, root);
      if (source.role !== 'coordinator' || source.status === 'offline' || Number(source.last_seen_at) <= now - AGENT_TTL_MS) {
        throw new CoordinationConflict(`agent ${from} is not the live coordinator for ${root}`);
      }
      if (target.role !== 'worker' || target.status === 'offline' || Number(target.last_seen_at) <= now - AGENT_TTL_MS) {
        throw new CoordinationConflict(`handoff target ${to} must be a live worker for ${root}`);
      }
      this.db.prepare(`UPDATE agents SET role = 'worker' WHERE agent_id = ? AND repo_root = ? AND role = 'coordinator'`).run(from, root);
      const promoted = this.db.prepare(`UPDATE agents SET role = 'coordinator', last_seen_at = ? WHERE agent_id = ? AND repo_root = ? AND role = 'worker'`).run(now, to, root);
      if (promoted.changes !== 1) throw new CoordinationConflict(`handoff target ${to} changed during transfer`);
      this.db.prepare(`
        INSERT INTO messages (sender, recipient, repo_root, kind, body, task_id, created_at)
        VALUES (?, ?, ?, 'status', ?, NULL, ?)
      `).run('agent-hub', to, root, `Coordinator handoff complete: ${from} transferred delivery coordination to you.`, now);
      this.#event(root, 'coordinator-handed-off', to, null, { from, to }, now);
      this.db.exec('COMMIT');
      return { repoRoot: root, fromAgentId: from, toAgentId: to, coordinator: to };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  heartbeat({ agentId, repoRoot, status = 'working', currentTask = null, metadata = null }) {
    const id = requireId(agentId, 'agentId');
    const root = canonicalRepoRoot(repoRoot);
    const now = this.clock();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`
        UPDATE agents SET status = ?, current_task = ?, last_seen_at = ?,
          metadata_json = CASE WHEN ? IS NULL THEN metadata_json ELSE ? END
        WHERE agent_id = ? AND repo_root = ?
      `).run(status, currentTask, now, metadata === null ? null : json(metadata), json(metadata), id, root);
      if (result.changes !== 1) throw new CoordinationConflict(`agent ${id} has not joined ${root}`);
      const promotedCoordinator = this.#promoteCoordinator(root, now);
      this.db.exec('COMMIT');
      return { agentId: id, repoRoot: root, status, currentTask, lastSeenAt: now, promotedCoordinator };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  touchAgent({ agentId, repoRoot }) {
    const id = requireId(agentId, 'agentId');
    const root = canonicalRepoRoot(repoRoot);
    const now = this.clock();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`
        UPDATE agents SET last_seen_at = ? WHERE agent_id = ? AND repo_root = ?
      `).run(now, id, root);
      if (result.changes !== 1) throw new CoordinationConflict(`agent ${id} has not joined ${root}`);
      const promotedCoordinator = this.#promoteCoordinator(root, now);
      this.db.exec('COMMIT');
      return { agentId: id, repoRoot: root, lastSeenAt: now, promotedCoordinator };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  leaveWorkspace({ agentId, repoRoot }) {
    const id = requireId(agentId, 'agentId');
    const root = canonicalRepoRoot(repoRoot);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`
        UPDATE agents SET role = 'worker', status = 'offline', current_task = NULL, last_seen_at = 0
        WHERE agent_id = ? AND repo_root = ?
      `).run(id, root);
      if (result.changes !== 1) throw new CoordinationConflict(`agent ${id} has not joined ${root}`);
      this.#event(root, 'agent-left', id, null, {});
      const promotedCoordinator = this.#promoteCoordinator(root, this.clock());
      this.db.exec('COMMIT');
      return { agentId: id, repoRoot: root, status: 'offline', promotedCoordinator };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  sendMessage({ from, to, repoRoot, kind = 'message', body, taskId = null }) {
    const sender = requireId(from, 'from');
    const recipient = requireId(to, 'to');
    const root = canonicalRepoRoot(repoRoot);
    if (typeof body !== 'string' || body.trim() === '') throw new TypeError('body is required');
    this.#requireAgent(sender, root);
    this.#requireAgent(recipient, root);
    const now = this.clock();
    const result = this.db.prepare(`
      INSERT INTO messages (sender, recipient, repo_root, kind, body, task_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(sender, recipient, root, kind, body, taskId, now);
    this.#event(root, 'message-sent', sender, taskId, { recipient, kind, messageId: Number(result.lastInsertRowid) }, now);
    return { messageId: Number(result.lastInsertRowid), createdAt: now };
  }

  inbox({ agentId, repoRoot = null, limit = 100 }) {
    const id = requireId(agentId, 'agentId');
    const boundedLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    // Mail follows the terminal identity. Keep repoRoot accepted for compatibility,
    // but never hide an unread message written before this terminal rebound.
    void repoRoot;
    const rows = this.db.prepare(`
      SELECT * FROM messages WHERE recipient = ? AND acknowledged_at IS NULL
      ORDER BY message_id LIMIT ?
    `).all(id, boundedLimit);
    return rows.map((row) => ({
      messageId: Number(row.message_id),
      from: row.sender,
      to: row.recipient,
      repoRoot: row.repo_root,
      kind: row.kind,
      body: row.body,
      taskId: row.task_id,
      createdAt: Number(row.created_at),
    }));
  }

  acknowledgeMessages({ agentId, messageIds }) {
    const id = requireId(agentId, 'agentId');
    if (!Array.isArray(messageIds) || messageIds.length === 0) {
      throw new TypeError('messageIds must be a non-empty array');
    }
    const now = this.clock();
    const acknowledge = this.db.prepare(`
      UPDATE messages SET acknowledged_at = ?
      WHERE message_id = ? AND recipient = ? AND acknowledged_at IS NULL
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const actor = this.db.prepare('SELECT repo_root FROM agents WHERE agent_id = ?').get(id);
      if (!actor) throw new CoordinationConflict(`agent ${id} has not joined a workspace`);
      let acknowledged = 0;
      const rejectedMessageIds = [];
      const readMessage = this.db.prepare('SELECT * FROM messages WHERE message_id = ?');
      for (const requestedMessageId of messageIds) {
        const messageId = Number(requestedMessageId);
        const message = Number.isInteger(messageId) ? readMessage.get(messageId) : null;
        if (!message || message.recipient !== id || message.acknowledged_at !== null) {
          rejectedMessageIds.push(requestedMessageId);
          continue;
        }
        const result = acknowledge.run(now, messageId, id);
        if (result.changes !== 1) {
          rejectedMessageIds.push(requestedMessageId);
          continue;
        }
        acknowledged += 1;
        this.#event(message.repo_root, 'message-acknowledged', id, message.task_id, {
          actor: id,
          messageId,
          timestamp: now,
        }, now);
      }
      if (acknowledged > 0) {
        this.db.prepare('UPDATE agents SET last_seen_at = ? WHERE agent_id = ? AND repo_root = ?')
          .run(now, id, actor.repo_root);
      }
      this.db.exec('COMMIT');
      return { acknowledged, rejectedMessageIds };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claimLane(input) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const lane = this.#claimLane(input);
      this.db.exec('COMMIT');
      return lane;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  dispatchLane({ coordinatorId, contract, ...laneInput }) {
    if (typeof contract !== 'string' || contract.trim() === '') {
      throw new TypeError('contract is required');
    }
    const coordinator = requireId(coordinatorId, 'coordinatorId');
    const root = canonicalRepoRoot(laneInput.repoRoot);
    const agent = this.#requireAgent(coordinator, root);
    if (agent.role !== 'coordinator') {
      throw new CoordinationConflict(`agent ${coordinator} is not the coordinator for ${root}`);
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const lane = this.#claimLane({ ...laneInput, requesterId: coordinator });
      const result = this.db.prepare(`
        INSERT INTO messages (sender, recipient, repo_root, kind, body, task_id, created_at)
        VALUES (?, ?, ?, 'lane-assignment', ?, ?, ?)
      `).run(coordinator, lane.ownerId, root, json({ contract, lane }), lane.taskId, this.clock());
      this.#event(root, 'lane-dispatched', coordinator, lane.taskId, {
        laneId: lane.laneId,
        ownerId: lane.ownerId,
        messageId: Number(result.lastInsertRowid),
      });
      this.db.exec('COMMIT');
      return { ...lane, messageId: Number(result.lastInsertRowid) };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  #claimLane({
    requesterId,
    ownerId,
    repoRoot,
    taskId,
    runId = 'default',
    worktree,
    branch,
    baseCommit,
    paths = [],
    flows = [],
    artifacts = [],
    migration = false,
    laneType = 'work',
    dependsOn = [],
    leaseSeconds = DEFAULT_LEASE_SECONDS,
  }) {
    const requester = requireId(requesterId, 'requesterId');
    const owner = requireId(ownerId, 'ownerId');
    const root = canonicalRepoRoot(repoRoot);
    const task = requireId(taskId, 'taskId');
    const run = requireId(runId, 'runId');
    if (!['work', 'integration'].includes(laneType)) throw new TypeError('laneType must be work or integration');
    const normalizedWorktree = canonicalWorktree(worktree, root);
    if (typeof branch !== 'string' || branch.trim() === '') throw new TypeError('branch is required');
    if (typeof baseCommit !== 'string' || baseCommit.trim() === '') throw new TypeError('baseCommit is required');
    validateWorktreeContract({ worktree: normalizedWorktree, repoRoot: root, branch, baseCommit });
    const normalizedPaths = uniqueStrings(paths, 'paths', (value) => canonicalScopePath(value, normalizedWorktree));
    const normalizedFlows = uniqueStrings(flows, 'flows', (value) => normalizeFilesystemCase(value.trim()));
    const normalizedArtifacts = uniqueStrings(
      artifacts,
      'artifacts',
      (value) => canonicalScopePath(value, normalizedWorktree),
    );
    const dependencies = uniqueStrings(dependsOn, 'dependsOn', (value) => requireId(value.trim(), 'dependency'));
    if (normalizedPaths.length + normalizedFlows.length + normalizedArtifacts.length === 0) {
      throw new TypeError('a lane must declare at least one path, flow, or artifact');
    }
    const seconds = Math.max(15, Math.min(86_400, Number(leaseSeconds) || DEFAULT_LEASE_SECONDS));
    const now = this.clock();
    this.#expireLeases(root, now);
    const requesterAgent = this.#requireAgent(requester, root);
    const ownerAgent = this.#requireAgent(owner, root);
    if (requesterAgent.role !== 'coordinator') {
      throw new CoordinationConflict(`agent ${requester} must receive lanes from the live coordinator`);
    }
    if (requesterAgent.status === 'offline' || Number(requesterAgent.last_seen_at) <= now - AGENT_TTL_MS) {
      throw new CoordinationConflict(`coordinator ${requester} is not live`);
    }
    if (ownerAgent.status === 'offline' || Number(ownerAgent.last_seen_at) <= now - AGENT_TTL_MS) {
      throw new CoordinationConflict(`lane owner ${owner} is not live`);
    }
    const duplicateTask = this.db.prepare(`
      SELECT lane_id FROM leases WHERE repo_root = ? AND run_id = ? AND task_id = ? LIMIT 1
    `).get(root, run, task);
    if (duplicateTask) throw new CoordinationConflict(`task id ${task} already exists in run ${run}`);

    for (const dependency of dependencies) {
      const row = this.db.prepare(`
        SELECT status FROM leases WHERE repo_root = ? AND run_id = ? AND task_id = ?
        ORDER BY created_at DESC LIMIT 1
      `).get(root, run, dependency);
      if (!row || row.status !== 'completed') {
        throw new CoordinationConflict(`dependency ${dependency} is not complete`, { dependency });
      }
    }

    const active = this.db.prepare(`
      SELECT * FROM leases WHERE repo_root = ? AND status = 'active' AND expires_at > ?
      ORDER BY created_at
    `).all(root, now);
    if (laneType === 'integration' && active.length > 0) {
      throw new CoordinationConflict('integration lane requires zero active work lanes');
    }
    if (laneType === 'integration') {
      const runWork = this.db.prepare(`
        SELECT task_id, status FROM leases
        WHERE repo_root = ? AND run_id = ? AND lane_type = 'work'
        ORDER BY created_at
      `).all(root, run);
      if (runWork.length === 0 || runWork.some(({ status }) => status !== 'completed')) {
        throw new CoordinationConflict(`integration run ${run} requires every work lane to complete successfully`);
      }
      const expectedDependencies = runWork.map(({ task_id: id }) => id).sort();
      if (json(dependencies) !== json(expectedDependencies)) {
        throw new CoordinationConflict(`integration run ${run} must depend on every completed work task`, {
          expectedDependencies,
        });
      }
    }

    for (const row of active) {
      if (row.lane_type === 'integration') {
        throw new CoordinationConflict(`integration lane ${row.task_id} is active`);
      }
      if (Boolean(migration) && Boolean(row.migration)) {
        throw new CoordinationConflict(`migration lane ${row.task_id} is already active`);
      }
      if (worktreesEqual(normalizedWorktree, row.worktree)) {
        throw new CoordinationConflict(`worktree ${normalizedWorktree} is already leased by ${row.task_id}`);
      }
      const filesystemConflict = firstIntersection(
        [...normalizedPaths, ...normalizedArtifacts],
        [...parseJson(row.paths_json, []), ...parseJson(row.artifacts_json, [])],
        pathsOverlap,
      );
      if (filesystemConflict) {
        throw new CoordinationConflict(`filesystem scope overlaps active lane ${row.task_id}`, { filesystemConflict });
      }
      const flowConflict = firstIntersection(normalizedFlows, parseJson(row.flows_json, []));
      if (flowConflict) {
        throw new CoordinationConflict(`user flow overlaps active lane ${row.task_id}`, { flowConflict });
      }
    }

    const laneId = randomUUID();
    const expiresAt = now + seconds * 1000;
    this.db.prepare(`
      INSERT INTO leases (
        lane_id, repo_root, run_id, task_id, owner_id, lane_type, worktree, branch,
        base_commit, paths_json, flows_json, artifacts_json, migration,
        depends_on_json, status, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      laneId,
      root,
      run,
      task,
      owner,
      laneType,
      normalizedWorktree,
      branch,
      baseCommit,
      json(normalizedPaths),
      json(normalizedFlows),
      json(normalizedArtifacts),
      migration ? 1 : 0,
      json(dependencies),
      now,
      expiresAt,
    );
    this.db.prepare(`
      UPDATE agents SET status = 'working', current_task = ?, last_seen_at = ?
      WHERE agent_id = ? AND repo_root = ?
    `).run(task, now, owner, root);
    this.#event(root, 'lane-claimed', requester, task, { laneId, ownerId: owner, laneType }, now);
    return {
      laneId,
      repoRoot: root,
      runId: run,
      taskId: task,
      ownerId: owner,
      laneType,
      worktree: normalizedWorktree,
      branch,
      baseCommit,
      paths: normalizedPaths,
      flows: normalizedFlows,
      artifacts: normalizedArtifacts,
      migration: Boolean(migration),
      dependsOn: dependencies,
      status: 'active',
      expiresAt,
    };
  }

  renewLane({ requesterId, laneId, leaseSeconds = DEFAULT_LEASE_SECONDS }) {
    const requester = requireId(requesterId, 'requesterId');
    if (typeof laneId !== 'string' || laneId === '') throw new TypeError('laneId is required');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.clock();
      const existing = this.db.prepare('SELECT repo_root FROM leases WHERE lane_id = ?').get(laneId);
      if (existing) this.#expireLeases(existing.repo_root, now);
      const row = this.db.prepare('SELECT * FROM leases WHERE lane_id = ?').get(laneId);
      if (!row || row.status !== 'active' || Number(row.expires_at) <= now) {
        throw new CoordinationConflict(`lane ${laneId} is not active`);
      }
      const requesterAgent = this.#requireAgent(requester, row.repo_root);
      if (row.owner_id !== requester && requesterAgent.role !== 'coordinator') {
        throw new CoordinationConflict(`agent ${requester} cannot renew lane ${laneId}`);
      }
      const seconds = Math.max(15, Math.min(86_400, Number(leaseSeconds) || DEFAULT_LEASE_SECONDS));
      const expiresAt = now + seconds * 1000;
      const updated = this.db.prepare(`
        UPDATE leases SET expires_at = ?
        WHERE lane_id = ? AND status = 'active' AND expires_at > ?
      `).run(expiresAt, laneId, now);
      if (updated.changes !== 1) throw new CoordinationConflict(`lane ${laneId} expired during renewal`);
      this.db.exec('COMMIT');
      return { laneId, expiresAt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  finishLane({ requesterId, laneId, outcome, evidence = {} }) {
    const requester = requireId(requesterId, 'requesterId');
    if (!['completed', 'failed', 'cancelled'].includes(outcome)) {
      throw new TypeError('outcome must be completed, failed, or cancelled');
    }
    if (outcome === 'completed') validateCompletionEvidence(evidence);
    let authorizedLane;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.clock();
      const existing = this.db.prepare('SELECT repo_root FROM leases WHERE lane_id = ?').get(laneId);
      if (existing) this.#expireLeases(existing.repo_root, now);
      authorizedLane = this.db.prepare('SELECT * FROM leases WHERE lane_id = ?').get(laneId);
      if (!authorizedLane || authorizedLane.status !== 'active' || Number(authorizedLane.expires_at) <= now) {
        throw new CoordinationConflict(`lane ${laneId} is not active`);
      }
      const requesterAgent = this.#requireAgent(requester, authorizedLane.repo_root);
      if (authorizedLane.owner_id !== requester && requesterAgent.role !== 'coordinator') {
        throw new CoordinationConflict(`agent ${requester} cannot finish lane ${laneId}`);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    if (outcome === 'completed') {
      verifyCompletionCommit(evidence, authorizedLane);
      rerunCompletionTests(evidence, authorizedLane);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.clock();
      const existing = this.db.prepare('SELECT repo_root FROM leases WHERE lane_id = ?').get(laneId);
      if (existing) this.#expireLeases(existing.repo_root, now);
      const row = this.db.prepare('SELECT * FROM leases WHERE lane_id = ?').get(laneId);
      if (!row || row.status !== 'active' || Number(row.expires_at) <= now) {
        throw new CoordinationConflict(`lane ${laneId} is not active`);
      }
      const requesterAgent = this.#requireAgent(requester, row.repo_root);
      if (row.owner_id !== requester && requesterAgent.role !== 'coordinator') {
        throw new CoordinationConflict(`agent ${requester} cannot finish lane ${laneId}`);
      }
      if (outcome === 'completed') verifyCompletionCommit(evidence, row);
      const updated = this.db.prepare(`
        UPDATE leases SET status = ?, completed_at = ?, evidence_json = ?
        WHERE lane_id = ? AND status = 'active' AND expires_at > ?
      `).run(outcome, now, json(evidence), laneId, now);
      if (updated.changes !== 1) throw new CoordinationConflict(`lane ${laneId} expired during completion`);
      const remaining = this.db.prepare(`
        SELECT task_id FROM leases
        WHERE repo_root = ? AND owner_id = ? AND status = 'active' AND expires_at > ?
        ORDER BY created_at LIMIT 1
      `).get(row.repo_root, row.owner_id, now);
      this.db.prepare(`
        UPDATE agents SET status = ?, current_task = ?, last_seen_at = ?
        WHERE agent_id = ? AND repo_root = ?
      `).run(
        remaining ? 'working' : outcome === 'completed' ? 'ready' : 'blocked',
        remaining?.task_id ?? null,
        now,
        row.owner_id,
        row.repo_root,
      );
      this.#event(row.repo_root, 'lane-finished', requester, row.task_id, { laneId, outcome, evidence }, now);
      this.db.exec('COMMIT');
      return { laneId, taskId: row.task_id, outcome, completedAt: now };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  status({ repoRoot }) {
    const root = canonicalRepoRoot(repoRoot);
    const now = this.clock();
    const agents = this.db.prepare(`
      SELECT * FROM agents WHERE repo_root = ? ORDER BY agent_id
    `).all(root).map((row) => ({
      agentId: row.agent_id,
      kind: row.kind,
      role: row.role,
      status: row.status,
      currentTask: row.current_task,
      lastSeenAt: Number(row.last_seen_at),
      live: Number(row.last_seen_at) > now - AGENT_TTL_MS,
      terminal: {
        tty: row.terminal_tty,
        app: row.terminal_app,
        processId: row.process_id === null ? null : Number(row.process_id),
      },
      metadata: parseJson(row.metadata_json, {}),
    }));
    const leases = this.db.prepare(`
      SELECT * FROM leases WHERE repo_root = ? AND status = 'active' AND expires_at > ?
      ORDER BY created_at
    `).all(root, now).map((row) => ({
      laneId: row.lane_id,
      runId: row.run_id,
      taskId: row.task_id,
      ownerId: row.owner_id,
      laneType: row.lane_type,
      worktree: row.worktree,
      branch: row.branch,
      baseCommit: row.base_commit,
      paths: parseJson(row.paths_json, []),
      flows: parseJson(row.flows_json, []),
      artifacts: parseJson(row.artifacts_json, []),
      migration: Boolean(row.migration),
      dependsOn: parseJson(row.depends_on_json, []),
      expiresAt: Number(row.expires_at),
    }));
    const history = this.db.prepare(`
      SELECT * FROM leases WHERE repo_root = ? AND status <> 'active'
      ORDER BY created_at DESC LIMIT 100
    `).all(root).map((row) => ({
      laneId: row.lane_id,
      runId: row.run_id,
      taskId: row.task_id,
      ownerId: row.owner_id,
      laneType: row.lane_type,
      status: row.status,
      branch: row.branch,
      baseCommit: row.base_commit,
      dependsOn: parseJson(row.depends_on_json, []),
      evidence: parseJson(row.evidence_json, null),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
    }));
    return { repoRoot: root, agents, leases, history };
  }

  #requireAgent(agentId, repoRoot) {
    const row = this.db.prepare(`
      SELECT * FROM agents WHERE agent_id = ? AND repo_root = ?
    `).get(agentId, repoRoot);
    if (!row) throw new CoordinationConflict(`agent ${agentId} has not joined ${repoRoot}`);
    return row;
  }

  #expireLeases(repoRoot, now) {
    this.db.prepare(`
      UPDATE leases SET status = 'expired', completed_at = ?
      WHERE repo_root = ? AND status = 'active' AND expires_at <= ?
    `).run(now, repoRoot, now);
  }

  #promoteCoordinator(repoRoot, now) {
    const liveCoordinator = this.db.prepare(`
      SELECT agent_id FROM agents
      WHERE repo_root = ? AND role = 'coordinator' AND status <> 'offline' AND last_seen_at > ?
      LIMIT 1
    `).get(repoRoot, now - AGENT_TTL_MS);
    if (liveCoordinator) return null;
    this.db.prepare(`UPDATE agents SET role = 'worker' WHERE repo_root = ? AND role = 'coordinator'`).run(repoRoot);
    const candidate = this.db.prepare(`
      SELECT agent_id FROM agents
      WHERE repo_root = ? AND role = 'worker' AND status <> 'offline' AND last_seen_at > ?
      ORDER BY last_seen_at DESC, agent_id LIMIT 1
    `).get(repoRoot, now - AGENT_TTL_MS);
    if (!candidate) return null;
    this.db.prepare(`UPDATE agents SET role = 'coordinator' WHERE repo_root = ? AND agent_id = ?`).run(
      repoRoot,
      candidate.agent_id,
    );
    this.db.prepare(`
      INSERT INTO messages (sender, recipient, repo_root, kind, body, task_id, created_at)
      VALUES ('agent-hub', ?, ?, 'status', ?, NULL, ?)
    `).run(
      candidate.agent_id,
      repoRoot,
      'Coordinator failover: you are now the live coordinator. Rebuild the ready-lane plan and resume maximum safe scheduling.',
      now,
    );
    this.#event(repoRoot, 'coordinator-promoted', candidate.agent_id, null, {}, now);
    return candidate.agent_id;
  }

  #event(repoRoot, eventType, actor, taskId, payload, createdAt = this.clock()) {
    this.db.prepare(`
      INSERT INTO events (repo_root, event_type, actor, task_id, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(repoRoot, eventType, actor, taskId, json(payload), createdAt);
  }
}
