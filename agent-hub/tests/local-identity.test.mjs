import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
    autoRegister: true,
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
  assert.equal(identity.autoRegister, true);
});

test('an immutable Agent Hub release never becomes an auto-registered workspace', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agent-hub-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const release = join(home, '.nwave', 'agent-hub', 'releases', 'a1b2c3d4', 'src');
  mkdirSync(release, { recursive: true });
  const identity = detectLocalIdentity({
    cwd: release,
    env: {
      HOME: home,
      AGENT_HUB_AGENT_ID: 'codex-release',
      AGENT_HUB_KIND: 'codex',
      AGENT_HUB_TTY: '/dev/ttys008',
    },
  });

  assert.equal(identity.repoRoot, canonicalWorkspaceRoot(release));
  assert.equal(identity.autoRegister, false);
});

test('a global MCP child started at the home directory stays unbound until a project joins', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agent-hub-global-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const identity = detectLocalIdentity({
    cwd: home,
    env: {
      HOME: home,
      AGENT_HUB_AGENT_ID: 'codex-global-child',
      AGENT_HUB_KIND: 'codex',
      AGENT_HUB_TTY: '/dev/ttys010',
    },
  });

  assert.equal(identity.repoRoot, canonicalWorkspaceRoot(home));
  assert.equal(identity.autoRegister, false);
});
