import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { canonicalWorkspaceRoot } from '../src/workspace-root.mjs';

function git(cwd, ...args) {
  execFileSync('/usr/bin/git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

test('linked Git worktrees share one coordination workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-git-'));
  const main = join(root, 'main');
  const linked = join(root, 'linked');
  execFileSync('/usr/bin/git', ['init', '-b', 'main', main], { stdio: 'ignore' });
  git(main, 'config', 'user.email', 'agent-hub@example.invalid');
  git(main, 'config', 'user.name', 'Agent Hub Test');
  writeFileSync(join(main, 'README.md'), 'fixture\n', 'utf8');
  git(main, 'add', 'README.md');
  git(main, 'commit', '-m', 'fixture');
  git(main, 'worktree', 'add', '-b', 'lane', linked);

  assert.equal(canonicalWorkspaceRoot(main), canonicalWorkspaceRoot(linked));
  assert.equal(canonicalWorkspaceRoot(main), canonicalWorkspaceRoot(join(main, '.git')));
  assert.equal(canonicalWorkspaceRoot(main), canonicalWorkspaceRoot(join(linked, '.git')));
  assert.equal(canonicalWorkspaceRoot(join(linked, 'README.md', '..')), canonicalWorkspaceRoot(main));
});

test('unrelated separate-git-dir repositories keep distinct workspace identities', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-hub-separate-git-'));
  const first = join(root, 'first');
  const second = join(root, 'second');
  execFileSync('/usr/bin/git', ['init', '--separate-git-dir', join(root, 'first.git'), first], { stdio: 'ignore' });
  execFileSync('/usr/bin/git', ['init', '--separate-git-dir', join(root, 'second.git'), second], { stdio: 'ignore' });
  assert.notEqual(canonicalWorkspaceRoot(first), canonicalWorkspaceRoot(second));
});
