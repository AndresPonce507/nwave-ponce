import assert from 'node:assert/strict';
import test from 'node:test';

import { coordinatorWatchDirectives } from '../src/coordinator-watch.mjs';

const NOW = 1_000_000;

test('watchdog nudges the coordinator when safe worker capacity is waiting', () => {
  const directives = coordinatorWatchDirectives({
    agents: [
      { agentId: 'coordinator', role: 'coordinator', live: true, status: 'ready', lastSeenAt: NOW },
      { agentId: 'worker', role: 'worker', live: true, status: 'ready', lastSeenAt: NOW },
    ],
    leases: [],
  }, { now: NOW });
  assert.deepEqual(directives, [{
    to: 'coordinator',
    kind: 'watchdog-ready-capacity',
    body: 'Watchdog: 1 ready worker terminal(s) are available. Recompute legal dependency-ready lanes now, dispatch every safe disjoint lane, or record the concrete serial/JIT gate that prevents dispatch.',
  }]);
});

test('watchdog nudges only stale active lane owners', () => {
  const directives = coordinatorWatchDirectives({
    agents: [
      { agentId: 'coordinator', role: 'coordinator', live: true, status: 'working', lastSeenAt: NOW },
      { agentId: 'stale', role: 'worker', live: true, status: 'working', lastSeenAt: NOW - 40_001 },
      { agentId: 'fresh', role: 'worker', live: true, status: 'working', lastSeenAt: NOW - 40_000 },
    ],
    leases: [
      { laneId: 'stale-lane', taskId: 'slice-05', ownerId: 'stale' },
      { laneId: 'fresh-lane', taskId: 'slice-06', ownerId: 'fresh' },
    ],
  }, { now: NOW });
  assert.equal(directives.length, 1);
  assert.equal(directives[0].to, 'stale');
  assert.equal(directives[0].taskId, 'slice-05');
});

test('watchdog immediately nudges an active lane owner who still reports ready', () => {
  const directives = coordinatorWatchDirectives({
    agents: [
      { agentId: 'coordinator', role: 'coordinator', live: true, status: 'working', lastSeenAt: NOW },
      { agentId: 'unstarted', role: 'worker', live: true, status: 'ready', lastSeenAt: NOW },
    ],
    leases: [{ laneId: 'leased', taskId: 'slice-05-producer', ownerId: 'unstarted' }],
  }, { now: NOW });
  assert.deepEqual(directives.at(-1), {
    to: 'unstarted',
    kind: 'watchdog-active-owner-ready',
    taskId: 'slice-05-producer',
    body: 'Watchdog: lane leased is active but you report ready. Read and acknowledge your assignment, begin the leased work, and heartbeat working now.',
  });
});

test('watchdog remains silent without a live coordinator', () => {
  assert.deepEqual(coordinatorWatchDirectives({
    agents: [{ agentId: 'worker', role: 'worker', live: true, status: 'ready', lastSeenAt: NOW }],
    leases: [],
  }, { now: NOW }), []);
});
