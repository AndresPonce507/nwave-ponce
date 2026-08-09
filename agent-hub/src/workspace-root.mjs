import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

function gitDirectory(value) {
  if (!existsSync(value)) return null;
  const existing = realpathSync(value);
  if (basename(existing) !== '.git') return null;
  const status = lstatSync(existing);
  if (status.isDirectory()) return existing;
  if (!status.isFile()) return null;
  const pointer = readFileSync(existing, 'utf8').trim().match(/^gitdir:\s*(.+)$/m);
  if (!pointer) return null;
  const target = resolve(dirname(existing), pointer[1]);
  return existsSync(target) ? realpathSync(target) : target;
}

export function canonicalWorkspaceRoot(value) {
  const resolved = resolve(value);
  const existing = existsSync(resolved) ? realpathSync(resolved) : resolved;
  if (!existsSync(existing)) return existing;
  try {
    const gitDir = gitDirectory(existing);
    const command = gitDir
      ? ['/usr/bin/git', ['--git-dir', gitDir, 'rev-parse', '--path-format=absolute', '--git-common-dir']]
      : ['/usr/bin/git', ['-C', existing, 'rev-parse', '--path-format=absolute', '--git-common-dir']];
    const commonDir = execFileSync(command[0], command[1], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const commonPath = realpathSync(commonDir);
    const worktreeList = execFileSync('/usr/bin/git', [
      '--git-dir', commonPath, 'worktree', 'list', '--porcelain',
    ], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const primaryWorktree = worktreeList.match(/^worktree (.+)$/m)?.[1];
    return primaryWorktree ? realpathSync(primaryWorktree) : commonPath;
  } catch {
    return existing;
  }
}
