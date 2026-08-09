import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';

import { AgentHubStore, CoordinationConflict } from '../src/agent-hub-store.mjs';

const execFileAsync = promisify(execFile);
const CONCURRENT_WORKER = resolve('tests/fixtures/agent-hub-concurrent-worker.mjs');
const PASS_EVIDENCE = {
  commit: 'abcdef1',
  tests: [{ command: 'npm test', status: 'PASS' }],
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-'));
  let now = Date.parse('2026-08-09T12:00:00Z');
  const dbPath = join(root, 'hub.sqlite3');
  const store = new AgentHubStore({ dbPath, clock: () => now });
  return {
    dbPath,
    store,
    tick(milliseconds) {
      now += milliseconds;
    },
  };
}

function joinAgent(store, agentId, role = 'auto') {
  return store.joinWorkspace({
    agentId,
    kind: 'codex',
    repoRoot: '/repo',
    role,
    terminal: { tty: `/dev/${agentId}`, app: 'Terminal', processId: 100 },
  });
}

function gitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-git-'));
  const primary = join(root, 'primary');
  const worktree = join(root, 'slice-worktree');
  mkdirSync(primary);
  const git = (cwd, ...args) => execFileSync('/usr/bin/git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git(primary, 'init', '-b', 'main');
  git(primary, 'config', 'user.email', 'agent-hub@example.invalid');
  git(primary, 'config', 'user.name', 'Agent Hub Test');
  mkdirSync(join(primary, 'src'));
  writeFileSync(join(primary, 'src', 'base.txt'), 'first\n');
  git(primary, 'add', '.');
  git(primary, 'commit', '-m', 'first');
  const previousCommit = git(primary, 'rev-parse', 'HEAD');
  writeFileSync(join(primary, 'src', 'base.txt'), 'second\n');
  git(primary, 'add', '.');
  git(primary, 'commit', '-m', 'second');
  const baseCommit = git(primary, 'rev-parse', 'HEAD');
  git(primary, 'branch', 'slice-04', baseCommit);
  git(primary, 'worktree', 'add', worktree, 'slice-04');
  return { root, primary, worktree, baseCommit, previousCommit };
}

function createLegacyDatabase({
  dbPath, primary, worktree, discardedBinding = null, runtimeReleaseBinding = null,
}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE agents (
      agent_id TEXT NOT NULL, repo_root TEXT NOT NULL, kind TEXT NOT NULL,
      role TEXT NOT NULL, terminal_tty TEXT, terminal_app TEXT, process_id INTEGER,
      status TEXT NOT NULL DEFAULT 'ready', current_task TEXT, last_seen_at INTEGER NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (agent_id, repo_root)
    );
    CREATE TABLE messages (
      message_id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, recipient TEXT NOT NULL,
      repo_root TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, task_id TEXT,
      created_at INTEGER NOT NULL, acknowledged_at INTEGER
    );
    CREATE TABLE leases (
      lane_id TEXT PRIMARY KEY, repo_root TEXT NOT NULL, task_id TEXT NOT NULL,
      owner_id TEXT NOT NULL, lane_type TEXT NOT NULL, worktree TEXT NOT NULL,
      branch TEXT NOT NULL, base_commit TEXT NOT NULL, paths_json TEXT NOT NULL,
      flows_json TEXT NOT NULL, artifacts_json TEXT NOT NULL, migration INTEGER NOT NULL,
      depends_on_json TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, completed_at INTEGER, evidence_json TEXT
    );
    CREATE TABLE events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT, repo_root TEXT NOT NULL,
      event_type TEXT NOT NULL, actor TEXT NOT NULL, task_id TEXT,
      payload_json TEXT NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  const insertAgent = db.prepare(`
    INSERT INTO agents (
      agent_id, repo_root, kind, role, status, current_task, last_seen_at, metadata_json
    ) VALUES (?, ?, 'codex', ?, ?, ?, ?, ?)
  `);
  insertAgent.run('codex-one', primary, 'worker', 'ready', null, 100, '{"checkout":"primary"}');
  insertAgent.run('codex-one', join(worktree, '.git'), 'worker', 'working', 'slice-04', 200, '{"checkout":"linked"}');
  insertAgent.run('codex-two', join(worktree, '.git'), 'coordinator', 'ready', null, 300, '{}');
  insertAgent.run('codex-three', join(primary, '.git'), 'coordinator', 'ready', null, 250, '{}');
  db.prepare(`
    INSERT INTO messages (sender, recipient, repo_root, kind, body, created_at)
    VALUES ('codex-three', 'codex-one', ?, 'decision', 'primary message', 10)
  `).run(primary);
  db.prepare(`
    INSERT INTO messages (sender, recipient, repo_root, kind, body, created_at)
    VALUES ('codex-two', 'codex-one', ?, 'decision', 'linked message', 11)
  `).run(join(worktree, '.git'));
  const insertLease = db.prepare(`
    INSERT INTO leases (
      lane_id, repo_root, task_id, owner_id, lane_type, worktree, branch,
      base_commit, paths_json, flows_json, artifacts_json, migration,
      depends_on_json, status, created_at, expires_at
    ) VALUES (?, ?, ?, ?, 'work', ?, ?, 'abcdef1', '["src/a.ts"]', '[]', '[]', 0, '[]', 'active', ?, ?)
  `);
  insertLease.run('legacy-primary', primary, 'primary-task', 'codex-three', primary, 'main', 10, 9_999_999_999_999);
  insertLease.run('legacy-linked', join(worktree, '.git'), 'linked-task', 'codex-one', worktree, 'slice-04', 11, 9_999_999_999_999);
  if (discardedBinding) {
    insertAgent.run('codex-one', discardedBinding, 'worker', 'working', 'orphaned-task', 150, '{"checkout":"discarded"}');
    insertLease.run(
      'orphaned-lease', discardedBinding, 'orphaned-task', 'codex-one', discardedBinding,
      'orphaned', 12, 9_999_999_999_999,
    );
  }
  if (runtimeReleaseBinding) {
    insertAgent.run('codex-runtime', runtimeReleaseBinding, 'worker', 'ready', null, 175, '{"runtime":"release"}');
  }
  db.prepare(`
    INSERT INTO events (repo_root, event_type, actor, payload_json, created_at)
    VALUES (?, 'legacy-primary', 'codex-three', '{}', 10),
           (?, 'legacy-linked', 'codex-one', '{}', 11)
  `).run(primary, join(worktree, '.git'));
  db.exec(`
    CREATE UNIQUE INDEX agents_one_coordinator
      ON agents (repo_root) WHERE role = 'coordinator';
  `);
  db.close();
}

test('first live session coordinates and later same-model sessions become workers', () => {
  const { store } = fixture();

  assert.equal(joinAgent(store, 'codex-one').role, 'coordinator');
  assert.equal(joinAgent(store, 'codex-two').role, 'worker');
  assert.equal(joinAgent(store, 'claude-one').role, 'worker');

  const status = store.status({ repoRoot: '/repo' });
  assert.deepEqual(
    status.agents.map(({ agentId, role }) => [agentId, role]),
    [
      ['claude-one', 'worker'],
      ['codex-one', 'coordinator'],
      ['codex-two', 'worker'],
    ],
  );
});

test('a cleanly closed coordinator immediately releases leadership', () => {
  const { store } = fixture();
  assert.equal(joinAgent(store, 'codex-one').role, 'coordinator');
  store.leaveWorkspace({ agentId: 'codex-one', repoRoot: '/repo' });
  assert.equal(joinAgent(store, 'codex-two').role, 'coordinator');
});

test('a live worker is promoted immediately when the coordinator leaves', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  const left = store.leaveWorkspace({ agentId: 'codex-one', repoRoot: '/repo' });
  assert.equal(left.promotedCoordinator, 'codex-two');
  const worker = store.status({ repoRoot: '/repo' }).agents.find(({ agentId }) => agentId === 'codex-two');
  assert.equal(worker.role, 'coordinator');
  const notification = store.inbox({ agentId: 'codex-two', repoRoot: '/repo' });
  assert.equal(notification.length, 1);
  assert.equal(notification[0].from, 'agent-hub');
  assert.equal(notification[0].kind, 'status');
  assert.match(notification[0].body, /now the live coordinator/);
});

test('a live coordinator cannot self-demote and handoff is atomic to one live worker', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  assert.throws(
    () => joinAgent(store, 'codex-one', 'worker'),
    /must use handoffCoordinator/,
  );
  const handoff = store.handoffCoordinator({
    fromAgentId: 'codex-one', toAgentId: 'codex-two', repoRoot: '/repo',
  });
  assert.equal(handoff.coordinator, 'codex-two');
  const roles = store.status({ repoRoot: '/repo' }).agents.map(({ agentId, role }) => [agentId, role]);
  assert.deepEqual(roles, [['codex-one', 'worker'], ['codex-two', 'coordinator']]);
  assert.match(store.inbox({ agentId: 'codex-two' })[0].body, /Coordinator handoff complete/);
  store.close();
});

test('real and symlinked repository paths share one workspace', () => {
  const { store } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-repo-'));
  const realRepo = join(root, 'real');
  const linkedRepo = join(root, 'linked');
  mkdirSync(realRepo);
  symlinkSync(realRepo, linkedRepo);
  const first = store.joinWorkspace({ agentId: 'codex-one', kind: 'codex', repoRoot: realRepo });
  const second = store.joinWorkspace({ agentId: 'codex-two', kind: 'codex', repoRoot: linkedRepo });
  assert.equal(first.role, 'coordinator');
  assert.equal(second.role, 'worker');
});

test('legacy checkout and .git workspace keys migrate transactionally to one primary workspace', () => {
  const { root, primary, worktree } = gitFixture();
  const dbPath = join(root, 'legacy-hub.sqlite3');
  createLegacyDatabase({ dbPath, primary, worktree });

  const store = new AgentHubStore({ dbPath, clock: () => 1_000 });
  const status = store.status({ repoRoot: join(primary, '.git') });
  const canonicalRoot = realpathSync(primary);
  assert.equal(status.repoRoot, canonicalRoot);
  assert.equal(status.agents.length, 3);
  assert.deepEqual(
    status.agents.filter(({ role }) => role === 'coordinator').map(({ agentId }) => agentId),
    ['codex-two'],
  );
  const mergedAgent = status.agents.find(({ agentId }) => agentId === 'codex-one');
  assert.equal(mergedAgent.status, 'working');
  assert.equal(mergedAgent.currentTask, 'slice-04');
  assert.deepEqual(mergedAgent.metadata, { checkout: 'linked' });
  assert.deepEqual(status.leases.map(({ runId, taskId }) => [runId, taskId]), [
    ['legacy', 'primary-task'],
    ['legacy', 'linked-task'],
  ]);
  assert.deepEqual(
    store.inbox({ agentId: 'codex-one', repoRoot: worktree }).map(({ body }) => body),
    ['primary message', 'linked message'],
  );
  store.close();

  const migrated = new DatabaseSync(dbPath);
  for (const table of ['agents', 'messages', 'leases', 'events']) {
    assert.deepEqual(
      migrated.prepare(`SELECT DISTINCT repo_root FROM ${table}`).all().map(({ repo_root: repoRoot }) => repoRoot),
      [canonicalRoot],
    );
  }
  assert.equal(
    migrated.prepare("SELECT COUNT(*) AS count FROM agents WHERE role = 'coordinator'").get().count,
    1,
  );
  migrated.close();
});

test('worktree and .git inputs share one store key on every read and write', () => {
  const { primary, worktree } = gitFixture();
  const { store } = fixture();
  const canonicalRoot = realpathSync(primary);

  const coordinator = store.joinWorkspace({
    agentId: 'codex-one', kind: 'codex', repoRoot: join(primary, '.git'), role: 'auto',
  });
  const worker = store.joinWorkspace({
    agentId: 'codex-two', kind: 'codex', repoRoot: join(worktree, '.git'), role: 'auto',
  });
  assert.equal(coordinator.repoRoot, canonicalRoot);
  assert.equal(worker.repoRoot, canonicalRoot);
  assert.equal(worker.role, 'worker');

  store.touchAgent({ agentId: 'codex-two', repoRoot: worktree });
  store.sendMessage({
    from: 'codex-one', to: 'codex-two', repoRoot: worktree, body: 'One shared workspace.',
  });
  assert.equal(store.status({ repoRoot: join(primary, '.git') }).agents.length, 2);
  assert.deepEqual(
    store.inbox({ agentId: 'codex-two', repoRoot: primary }).map(({ body }) => body),
    ['One shared workspace.'],
  );
});

test('legacy migration expires active leases owned by discarded global agent bindings', () => {
  const { root, primary, worktree } = gitFixture();
  const discardedBinding = join(root, 'discarded-workspace');
  const dbPath = join(root, 'legacy-orphaned-lease.sqlite3');
  createLegacyDatabase({ dbPath, primary, worktree, discardedBinding });

  const store = new AgentHubStore({ dbPath, clock: () => 1_000 });
  const migrated = new DatabaseSync(dbPath);
  const orphanedLease = migrated.prepare(`
    SELECT repo_root, status, completed_at FROM leases WHERE lane_id = 'orphaned-lease'
  `).get();
  assert.deepEqual({ ...orphanedLease }, {
    repo_root: discardedBinding,
    status: 'expired',
    completed_at: 1_000,
  });
  const expiryEvent = migrated.prepare(`
    SELECT repo_root, event_type, actor, task_id, payload_json, created_at
    FROM events WHERE event_type = 'agent-binding-lease-expired'
  `).get();
  assert.deepEqual({ ...expiryEvent }, {
    repo_root: discardedBinding,
    event_type: 'agent-binding-lease-expired',
    actor: 'agent-hub',
    task_id: 'orphaned-task',
    payload_json: JSON.stringify({
      laneId: 'orphaned-lease',
      ownerId: 'codex-one',
      reason: 'discarded-agent-binding',
      retainedRepoRoot: realpathSync(primary),
    }),
    created_at: 1_000,
  });
  migrated.close();
  assert.equal(store.status({ repoRoot: discardedBinding }).leases.length, 0);
  store.close();
});

test('legacy migration removes agent bindings to an installed Agent Hub release workspace', () => {
  const { root, primary, worktree } = gitFixture();
  const runtimeReleaseBinding = join(root, '.nwave', 'agent-hub', 'releases', 'a1b2c3d4');
  const dbPath = join(root, 'legacy-runtime-release.sqlite3');
  createLegacyDatabase({ dbPath, primary, worktree, runtimeReleaseBinding });

  const store = new AgentHubStore({ dbPath, clock: () => 1_000, runtimeHome: root });
  assert.equal(store.status({ repoRoot: runtimeReleaseBinding }).agents.length, 0);
  store.close();

  const migrated = new DatabaseSync(dbPath);
  assert.equal(
    migrated.prepare('SELECT COUNT(*) AS count FROM agents WHERE repo_root = ?').get(runtimeReleaseBinding).count,
    0,
  );
  migrated.close();
});

test('one agent has one global binding and retains unread mail after an atomic rebind', () => {
  const { store } = fixture();
  store.joinWorkspace({ agentId: 'codex-rebind', kind: 'codex', repoRoot: '/workspace/one', role: 'auto' });
  store.joinWorkspace({ agentId: 'codex-sender', kind: 'codex', repoRoot: '/workspace/one', role: 'auto' });
  store.sendMessage({
    from: 'codex-sender', to: 'codex-rebind', repoRoot: '/workspace/one', body: 'Read me after rebinding.',
  });

  const rebound = store.joinWorkspace({
    agentId: 'codex-rebind', kind: 'codex', repoRoot: '/workspace/two', role: 'auto',
  });
  assert.equal(rebound.repoRoot, '/workspace/two');
  assert.equal(store.status({ repoRoot: '/workspace/one' }).agents.some(({ agentId }) => agentId === 'codex-rebind'), false);
  assert.equal(store.status({ repoRoot: '/workspace/two' }).agents.filter(({ agentId }) => agentId === 'codex-rebind').length, 1);
  assert.throws(
    () => store.touchAgent({ agentId: 'codex-rebind', repoRoot: '/workspace/one' }),
    /has not joined/,
  );
  assert.deepEqual(
    store.inbox({ agentId: 'codex-rebind', repoRoot: '/workspace/two' }).map(({ body }) => body),
    ['Read me after rebinding.'],
  );
  const message = store.inbox({ agentId: 'codex-rebind' })[0];
  store.acknowledgeMessages({ agentId: 'codex-rebind', messageIds: [message.messageId] });
  const acknowledgementEvent = store.db.prepare(`
    SELECT repo_root, actor, payload_json FROM events
    WHERE event_type = 'message-acknowledged' ORDER BY event_id DESC LIMIT 1
  `).get();
  assert.deepEqual({ ...acknowledgementEvent }, {
    repo_root: '/workspace/one',
    actor: 'codex-rebind',
    payload_json: JSON.stringify({
      actor: 'codex-rebind', messageId: message.messageId, timestamp: Date.parse('2026-08-09T12:00:00Z'),
    }),
  });
});

test('workers cannot self-schedule around the live coordinator', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  assert.throws(() => store.claimLane({
    requesterId: 'codex-two',
    ownerId: 'codex-two',
    repoRoot: '/repo',
    taskId: 'rogue-lane',
    worktree: '/worktrees/rogue',
    branch: 'rogue',
    baseCommit: 'abc123',
    paths: ['src/rogue.ts'],
  }), /must receive lanes from the live coordinator/);
});

test('coordinators cannot dispatch work to an offline worker', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  store.leaveWorkspace({ agentId: 'codex-two', repoRoot: '/repo' });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'offline-owner',
    worktree: '/worktrees/offline', branch: 'offline', baseCommit: 'abc123', paths: ['src/offline.ts'],
  }), /lane owner codex-two is not live/);
  const worker = store.status({ repoRoot: '/repo' }).agents.find(({ agentId }) => agentId === 'codex-two');
  assert.equal(worker.status, 'offline');
  assert.equal(worker.live, false);
});

test('messages remain durable until the recipient explicitly acknowledges them', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');

  const sent = store.sendMessage({
    from: 'codex-one',
    to: 'codex-two',
    repoRoot: '/repo',
    kind: 'decision',
    body: 'Use the published ranking as the only rank authority.',
    taskId: 'slice-04',
  });

  assert.equal(store.inbox({ agentId: 'codex-two' }).length, 1);
  store.acknowledgeMessages({ agentId: 'codex-two', messageIds: [sent.messageId] });
  assert.equal(store.inbox({ agentId: 'codex-two' }).length, 0);
});

test('acknowledgements authenticate the recipient, report rejected ids, and leave durable evidence', () => {
  const { store, tick } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  joinAgent(store, 'codex-three');
  const addressedToTwo = store.sendMessage({
    from: 'codex-one', to: 'codex-two', repoRoot: '/repo', body: 'For terminal two.', taskId: 'slice-02',
  });
  const addressedToThree = store.sendMessage({
    from: 'codex-one', to: 'codex-three', repoRoot: '/repo', body: 'For terminal three.', taskId: 'slice-03',
  });
  tick(1_000);

  const acknowledgement = store.acknowledgeMessages({
    agentId: 'codex-two',
    messageIds: [addressedToTwo.messageId, addressedToThree.messageId, 999_999],
  });

  assert.deepEqual(acknowledgement, {
    acknowledged: 1,
    rejectedMessageIds: [addressedToThree.messageId, 999_999],
  });
  assert.equal(store.inbox({ agentId: 'codex-two' }).length, 0);
  assert.equal(store.inbox({ agentId: 'codex-three' }).length, 1);
  assert.equal(
    store.status({ repoRoot: '/repo' }).agents.find(({ agentId }) => agentId === 'codex-two').lastSeenAt,
    Date.parse('2026-08-09T12:00:01Z'),
  );
  const acknowledgementEvents = store.db.prepare(`
    SELECT actor, task_id, payload_json, created_at FROM events
    WHERE event_type = 'message-acknowledged' ORDER BY event_id
  `).all().map((row) => ({ ...row }));
  assert.deepEqual(acknowledgementEvents, [{
    actor: 'codex-two',
    task_id: 'slice-02',
    payload_json: JSON.stringify({
      actor: 'codex-two', messageId: addressedToTwo.messageId, timestamp: Date.parse('2026-08-09T12:00:01Z'),
    }),
    created_at: Date.parse('2026-08-09T12:00:01Z'),
  }]);
});

test('disjoint lanes run together while path, flow, artifact, and worktree overlap fail closed', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  joinAgent(store, 'codex-three');

  store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-one',
    repoRoot: '/repo',
    taskId: 'slice-04',
    worktree: '/worktrees/slice-04',
    branch: 'slice-04',
    baseCommit: 'abc123',
    paths: ['src/components/RankedList.astro'],
    flows: ['home-ranking'],
    artifacts: ['dist/index.html'],
  });

  const disjoint = store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-two',
    repoRoot: '/repo',
    taskId: 'slice-06',
    worktree: '/worktrees/slice-06',
    branch: 'slice-06',
    baseCommit: 'abc123',
    paths: ['src/pages/spots/[slug].astro'],
    flows: ['spot-detail'],
    artifacts: ['dist/spots'],
  });
  assert.equal(disjoint.status, 'active');

  const conflicts = [
    { paths: ['src/components'], flows: ['other'], artifacts: ['other-a'], worktree: '/worktrees/a' },
    { paths: ['other-b'], flows: ['home-ranking'], artifacts: ['other-b'], worktree: '/worktrees/b' },
    { paths: ['other-c'], flows: ['other-c'], artifacts: ['dist'], worktree: '/worktrees/c' },
    { paths: ['other-d'], flows: ['other-d'], artifacts: ['other-d'], worktree: '/worktrees/slice-04' },
  ];

  for (const [index, scope] of conflicts.entries()) {
    assert.throws(
      () =>
        store.claimLane({
          requesterId: 'codex-one',
          ownerId: 'codex-three',
          repoRoot: '/repo',
          taskId: `conflict-${index}`,
          branch: `conflict-${index}`,
          baseCommit: 'abc123',
          ...scope,
        }),
      CoordinationConflict,
    );
  }
});

test('filesystem overlap fails closed across path and artifact categories', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'source-writer',
    worktree: '/worktrees/source', branch: 'source', baseCommit: 'abc123', paths: ['dist/index.html'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'artifact-writer',
    worktree: '/worktrees/artifact', branch: 'artifact', baseCommit: 'abc123', artifacts: ['dist/index.html'],
  }), /filesystem scope overlaps/);
});

test('filesystem scope comparison is conservative on case-insensitive platforms', () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'upper',
    worktree: '/worktrees/upper', branch: 'upper', baseCommit: 'abc123', paths: ['src/Shared.ts'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'lower',
    worktree: '/worktrees/lower', branch: 'lower', baseCommit: 'abc123', paths: ['src/shared.ts'],
  }), /filesystem scope overlaps/);
});

test('Unicode-equivalent filesystem scopes cannot bypass overlap checks', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'nfc',
    worktree: '/worktrees/nfc', branch: 'nfc', baseCommit: 'abc123', paths: ['src/caf\u00e9.ts'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'nfd',
    worktree: '/worktrees/nfd', branch: 'nfd', baseCommit: 'abc123', paths: ['src/cafe\u0301.ts'],
  }), /filesystem scope overlaps/);
});

test('symlinked scope components resolve to the same repository-relative path', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  const first = mkdtempSync(join(tmpdir(), 'agent-hub-scope-one-'));
  const second = mkdtempSync(join(tmpdir(), 'agent-hub-scope-two-'));
  for (const worktree of [first, second]) {
    mkdirSync(join(worktree, 'real'));
    symlinkSync('real', join(worktree, 'alias'));
  }
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'real',
    worktree: first, branch: 'real', baseCommit: 'abc123', paths: ['real/file.ts'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'alias',
    worktree: second, branch: 'alias', baseCommit: 'abc123', paths: ['alias/file.ts'],
  }), /filesystem scope overlaps/);
});

test('dangling symlink scope components are rejected before leasing', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  const worktree = mkdtempSync(join(tmpdir(), 'agent-hub-dangling-scope-'));
  symlinkSync(join(tmpdir(), 'agent-hub-target-that-does-not-exist'), join(worktree, 'escape'));
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'dangling',
    worktree, branch: 'dangling', baseCommit: 'abc123', paths: ['escape/file.ts'],
  }), /dangling symlink/);
});

test('a worktree and symlink to that worktree cannot be leased twice', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-worktree-'));
  const worktree = join(root, 'actual');
  const linked = join(root, 'linked');
  mkdirSync(worktree);
  symlinkSync(worktree, linked);
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'actual',
    worktree, branch: 'actual', baseCommit: 'abc123', paths: ['src/a.ts'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'linked',
    worktree: linked, branch: 'linked', baseCommit: 'abc123', paths: ['src/b.ts'],
  }), /worktree .* already leased/);
});

test('real Git worktree contracts enforce isolation, branch, base, cleanliness, and root canonicalization', () => {
  const { primary, worktree, baseCommit, previousCommit } = gitFixture();
  const { store } = fixture();
  store.joinWorkspace({ agentId: 'codex-one', kind: 'codex', repoRoot: primary });
  const lane = (overrides = {}) => ({
    requesterId: 'codex-one',
    ownerId: 'codex-one',
    repoRoot: primary,
    taskId: 'slice-04',
    worktree: join(worktree, 'src'),
    branch: 'slice-04',
    baseCommit,
    paths: ['src/owned.ts'],
    ...overrides,
  });

  assert.throws(() => store.claimLane(lane({ branch: 'main' })), /worktree branch is slice-04, not main/);
  assert.throws(
    () => store.claimLane(lane({ baseCommit: previousCommit })),
    /does not equal baseCommit/,
  );

  const dirtyFile = join(worktree, 'untracked.txt');
  writeFileSync(dirtyFile, 'dirty\n');
  assert.throws(() => store.claimLane(lane()), /worktree must be clean before leasing/);
  unlinkSync(dirtyFile);

  assert.throws(() => store.claimLane(lane({
    taskId: 'primary-checkout',
    worktree: primary,
    branch: 'main',
  })), /isolated linked worktree/);

  const accepted = store.claimLane(lane());
  assert.equal(accepted.status, 'active');
  assert.equal(accepted.worktree, realpathSync(worktree));
});

test('real lane completion verifies branch, ancestry, commit, and every claimed PASS command', () => {
  const { primary, worktree, baseCommit, previousCommit } = gitFixture();
  const { store } = fixture();
  store.joinWorkspace({ agentId: 'codex-one', kind: 'codex', repoRoot: primary });
  const lane = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: primary, taskId: 'verified-proof',
    worktree, branch: 'slice-04', baseCommit, paths: ['src/owned.ts'],
  });
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed',
    evidence: { commit: 'deadbee', tests: [{ command: 'true', status: 'PASS' }] },
  }), /commit does not exist/);
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed',
    evidence: { commit: baseCommit, tests: [{ command: 'false', status: 'PASS' }] },
  }), /completion test failed/);
  execFileSync('/usr/bin/git', ['-C', worktree, 'reset', '--hard', previousCommit], { stdio: 'ignore' });
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed',
    evidence: { commit: previousCommit, tests: [{ command: 'true', status: 'PASS' }] },
  }), /does not descend from leased base/);
  execFileSync('/usr/bin/git', ['-C', worktree, 'reset', '--hard', baseCommit], { stdio: 'ignore' });
  execFileSync('/usr/bin/git', ['-C', worktree, 'switch', '-c', 'wrong-branch'], { stdio: 'ignore' });
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed',
    evidence: { commit: baseCommit, tests: [{ command: 'true', status: 'PASS' }] },
  }), /not leased branch/);
  execFileSync('/usr/bin/git', ['-C', worktree, 'switch', 'slice-04'], { stdio: 'ignore' });
  const completed = store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed',
    evidence: { commit: baseCommit, tests: [{ command: 'true', status: 'PASS' }] },
  });
  assert.equal(completed.outcome, 'completed');
});

test('dependencies must complete before a dependent lane can be claimed', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');

  const first = store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-one',
    repoRoot: '/repo',
    taskId: 'slice-04',
    worktree: '/worktrees/slice-04',
    branch: 'slice-04',
    baseCommit: 'abc123',
    paths: ['src/a.ts'],
  });

  assert.throws(
    () =>
      store.claimLane({
        requesterId: 'codex-one',
        ownerId: 'codex-two',
        repoRoot: '/repo',
        taskId: 'slice-05',
        worktree: '/worktrees/slice-05',
        branch: 'slice-05',
        baseCommit: 'abc123',
        paths: ['src/b.ts'],
        dependsOn: ['slice-04'],
      }),
    /dependency slice-04 is not complete/,
  );

  store.finishLane({
    requesterId: 'codex-one',
    laneId: first.laneId,
    outcome: 'completed',
    evidence: PASS_EVIDENCE,
  });

  assert.equal(
    store.claimLane({
      requesterId: 'codex-one',
      ownerId: 'codex-two',
      repoRoot: '/repo',
      taskId: 'slice-05',
      worktree: '/worktrees/slice-05',
      branch: 'slice-05',
      baseCommit: 'abc123',
      paths: ['src/b.ts'],
      dependsOn: ['slice-04'],
    }).status,
    'active',
  );
});

test('task ids are unique within one run and reusable across runs', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-one', taskId: 'unique-task',
    worktree: '/worktrees/one', branch: 'one', baseCommit: 'abc123', paths: ['src/a.ts'],
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-one', taskId: 'unique-task',
    worktree: '/worktrees/two', branch: 'two', baseCommit: 'abc123', paths: ['src/b.ts'],
  }), /task id unique-task already exists in run run-one/);
  const otherRun = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-two', taskId: 'unique-task',
    worktree: '/worktrees/two', branch: 'two', baseCommit: 'abc123', paths: ['src/b.ts'],
  });
  assert.equal(otherRun.runId, 'run-two');
});

test('a dependency completed in another run does not satisfy the current run', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  const prerequisite = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-one', taskId: 'shared-step',
    worktree: '/worktrees/run-one', branch: 'run-one', baseCommit: 'abc123', paths: ['src/run-one.ts'],
  });
  store.finishLane({
    requesterId: 'codex-one', laneId: prerequisite.laneId, outcome: 'completed', evidence: PASS_EVIDENCE,
  });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-two', taskId: 'dependent',
    worktree: '/worktrees/run-two', branch: 'run-two', baseCommit: 'abc123', paths: ['src/run-two.ts'],
    dependsOn: ['shared-step'],
  }), /dependency shared-step is not complete/);
});

test('migration and integration lanes are serialized', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');

  store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-one',
    repoRoot: '/repo',
    taskId: 'migration-a',
    worktree: '/worktrees/migration-a',
    branch: 'migration-a',
    baseCommit: 'abc123',
    paths: ['db/migrations/001.sql'],
    migration: true,
  });

  assert.throws(
    () =>
      store.claimLane({
        requesterId: 'codex-one',
        ownerId: 'codex-two',
        repoRoot: '/repo',
        taskId: 'migration-b',
        worktree: '/worktrees/migration-b',
        branch: 'migration-b',
        baseCommit: 'abc123',
        paths: ['db/migrations/002.sql'],
        migration: true,
      }),
    /migration lane/,
  );

  assert.throws(
    () =>
      store.claimLane({
        requesterId: 'codex-one',
        ownerId: 'codex-one',
        repoRoot: '/repo',
        taskId: 'integration',
        worktree: '/worktrees/integration',
        branch: 'integration',
        baseCommit: 'abc123',
        paths: ['.'],
        laneType: 'integration',
      }),
    /integration lane requires zero active work lanes/,
  );
});

test('integration requires every work lane in its run to complete successfully', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  const failed = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-failed', taskId: 'slice-a',
    worktree: '/worktrees/a', branch: 'a', baseCommit: 'abc123', paths: ['src/a.ts'],
  });
  store.finishLane({ requesterId: 'codex-one', laneId: failed.laneId, outcome: 'failed', evidence: {} });
  assert.throws(() => store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-failed', taskId: 'integrate-failed',
    worktree: '/worktrees/integration-failed', branch: 'integration-failed', baseCommit: 'abc123',
    paths: ['.'], laneType: 'integration', dependsOn: [],
  }), /requires every work lane to complete successfully/);

  const completed = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-green', taskId: 'slice-b',
    worktree: '/worktrees/b', branch: 'b', baseCommit: 'abc123', paths: ['src/b.ts'],
  });
  store.finishLane({ requesterId: 'codex-one', laneId: completed.laneId, outcome: 'completed', evidence: PASS_EVIDENCE });
  const integration = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', runId: 'run-green', taskId: 'integrate-green',
    worktree: '/worktrees/integration-green', branch: 'integration-green', baseCommit: 'abc123',
    paths: ['.'], laneType: 'integration', dependsOn: ['slice-b'],
  });
  assert.equal(integration.laneType, 'integration');
});

test('expired leases release their scopes for recovery', () => {
  const { store, tick } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');

  store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-one',
    repoRoot: '/repo',
    taskId: 'slice-04',
    worktree: '/worktrees/slice-04',
    branch: 'slice-04',
    baseCommit: 'abc123',
    paths: ['src/a.ts'],
    leaseSeconds: 30,
  });
  tick(31_000);

  const recovered = store.claimLane({
    requesterId: 'codex-one',
    ownerId: 'codex-two',
    repoRoot: '/repo',
    taskId: 'slice-04-recovery',
    worktree: '/worktrees/slice-04-recovery',
    branch: 'slice-04-recovery',
    baseCommit: 'abc123',
    paths: ['src/a.ts'],
  });

  assert.equal(recovered.status, 'active');
  assert.equal(store.status({ repoRoot: '/repo' }).leases[0].taskId, 'slice-04-recovery');
});

test('expired leases cannot be renewed or finished late', () => {
  const { store, tick } = fixture();
  joinAgent(store, 'codex-one');
  const lane = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'expiring',
    worktree: '/worktrees/expiring', branch: 'expiring', baseCommit: 'abc123', paths: ['src/a.ts'],
    leaseSeconds: 15,
  });
  tick(16_000);
  assert.throws(() => store.renewLane({ requesterId: 'codex-one', laneId: lane.laneId }), /not active/);
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed', evidence: PASS_EVIDENCE,
  }), /not active/);
});

test('finishing one of several owned lanes keeps the supervisor working', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  const first = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'slice-a',
    worktree: '/worktrees/a', branch: 'a', baseCommit: 'abc123', paths: ['src/a.ts'],
  });
  store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-two', repoRoot: '/repo', taskId: 'slice-b',
    worktree: '/worktrees/b', branch: 'b', baseCommit: 'abc123', paths: ['src/b.ts'],
  });
  store.finishLane({ requesterId: 'codex-two', laneId: first.laneId, outcome: 'completed', evidence: PASS_EVIDENCE });
  const worker = store.status({ repoRoot: '/repo' }).agents.find(({ agentId }) => agentId === 'codex-two');
  assert.equal(worker.status, 'working');
  assert.equal(worker.currentTask, 'slice-b');
});

test('completed outcomes require commit and passing test evidence', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  const lane = store.claimLane({
    requesterId: 'codex-one', ownerId: 'codex-one', repoRoot: '/repo', taskId: 'proof-required',
    worktree: '/worktrees/proof', branch: 'proof', baseCommit: 'abc123', paths: ['src/proof.ts'],
  });
  assert.throws(() => store.finishLane({
    requesterId: 'codex-one', laneId: lane.laneId, outcome: 'completed', evidence: {},
  }), /require a 7-64 character commit hash/);
});

test('simultaneous processes elect exactly one coordinator without SQLITE_BUSY', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-processes-'));
  const dbPath = join(root, 'hub.sqlite3');
  const startAt = Date.now() + 300;
  const attempts = await Promise.all(Array.from({ length: 24 }, async (_, index) => {
    const { stdout } = await execFileAsync(process.execPath, [CONCURRENT_WORKER], {
      env: {
        ...process.env,
        START_AT: String(startAt),
        AGENT_HUB_ACTION: 'join',
        AGENT_HUB_DB_PATH: dbPath,
        AGENT_HUB_AGENT_ID: `codex-${index}`,
        AGENT_HUB_KIND: 'codex',
        AGENT_HUB_REPO_ROOT: '/repo',
      },
    });
    return JSON.parse(stdout);
  }));

  assert.equal(
    attempts.filter(({ ok }) => ok).length,
    24,
    JSON.stringify(attempts.filter(({ ok }) => !ok)),
  );
  assert.equal(attempts.filter(({ value }) => value?.role === 'coordinator').length, 1);
  const store = new AgentHubStore({ dbPath });
  assert.equal(store.status({ repoRoot: '/repo' }).agents.filter(({ role }) => role === 'coordinator').length, 1);
  store.close();
});

test('simultaneous processes cannot both acquire the same scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-claims-'));
  const dbPath = join(root, 'hub.sqlite3');
  const store = new AgentHubStore({ dbPath });
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');
  joinAgent(store, 'codex-three');
  const startAt = Date.now() + 300;
  const claims = await Promise.all([
    ['a', 'codex-two'],
    ['b', 'codex-three'],
  ].map(async ([taskId, ownerId]) => {
    const { stdout } = await execFileAsync(process.execPath, [CONCURRENT_WORKER], {
      env: {
        ...process.env,
        START_AT: String(startAt),
        AGENT_HUB_ACTION: 'claim',
        AGENT_HUB_DB_PATH: dbPath,
        AGENT_HUB_INPUT: JSON.stringify({
          requesterId: 'codex-one', ownerId, repoRoot: '/repo', taskId,
          worktree: `/worktrees/${taskId}`, branch: taskId, baseCommit: 'abc123', paths: ['src/shared.ts'],
        }),
      },
    });
    return JSON.parse(stdout);
  }));

  assert.equal(claims.filter(({ ok }) => ok).length, 1);
  assert.equal(claims.filter(({ name }) => name === 'CoordinationConflict').length, 1);
});

test('coordinator dispatch atomically claims a lane and delivers its contract', () => {
  const { store } = fixture();
  joinAgent(store, 'codex-one');
  joinAgent(store, 'codex-two');

  const dispatched = store.dispatchLane({
    coordinatorId: 'codex-one',
    ownerId: 'codex-two',
    repoRoot: '/repo',
    taskId: 'slice-04',
    worktree: '/worktrees/slice-04',
    branch: 'slice-04',
    baseCommit: 'abc123',
    paths: ['src/components/RankedList.astro'],
    flows: ['home-ranking'],
    contract: 'Implement production only. Run the assigned acceptance test and report evidence.',
  });

  assert.equal(dispatched.ownerId, 'codex-two');
  const inbox = store.inbox({ agentId: 'codex-two' });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].kind, 'lane-assignment');
  const envelope = JSON.parse(inbox[0].body);
  assert.equal(envelope.lane.laneId, dispatched.laneId);
  assert.equal(envelope.lane.baseCommit, 'abc123');
  assert.deepEqual(envelope.lane.paths, ['src/components/rankedlist.astro']);
  assert.match(inbox[0].body, /Implement production only/);
});
