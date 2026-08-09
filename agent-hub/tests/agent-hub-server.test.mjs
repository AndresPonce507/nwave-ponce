import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgentHubHttpServer } from '../src/agent-hub-server.mjs';

test('shared HTTP transport is disabled because it cannot bind actor identity', async () => {
  await assert.rejects(
    createAgentHubHttpServer({
      dbPath: '/tmp/agent-hub-http-disabled.sqlite3',
      token: 'test-token-that-is-long-enough-for-local-auth',
    }),
    /HTTP transport is disabled/,
  );
});
