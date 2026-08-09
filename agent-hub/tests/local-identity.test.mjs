import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';

import { detectLocalIdentity } from '../src/local-identity.mjs';
import { canonicalWorkspaceRoot } from '../src/workspace-root.mjs';

test('explicit environment gives every same-model terminal a stable unique identity', () => {
  const identity = detectLocalIdentity({
    env: {
      AGENT_HUB_AGENT_ID: 'codex-terminal-two',
      AGENT_HUB_KIND: 'codex',
      AGENT_HUB_REPO_ROOT: '/repo',
      AGENT_HUB_TTY: '/dev/ttys009',
    },
    cwd: '/ignored',
  });

  assert.deepEqual(identity, {
    agentId: 'codex-terminal-two',
    kind: 'codex',
    repoRoot: '/repo',
    terminal: { tty: '/dev/ttys009', app: 'Terminal', processId: null },
  });
});

test('a subdirectory session resolves to the repository top level', () => {
  const identity = detectLocalIdentity({
    cwd: resolve('src'),
    env: {
      AGENT_HUB_AGENT_ID: 'codex-subdirectory',
      AGENT_HUB_KIND: 'codex',
      AGENT_HUB_TTY: '/dev/ttys004',
    },
  });
  assert.equal(identity.repoRoot, canonicalWorkspaceRoot(resolve('.')));
});
