import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export function canonicalWorkspaceRoot(value) {
  const resolved = resolve(value);
  const existing = existsSync(resolved) ? realpathSync(resolved) : resolved;
  if (!existsSync(existing)) return existing;
  try {
    const commonDir = execFileSync('/usr/bin/git', [
      '-C', existing, 'rev-parse', '--path-format=absolute', '--git-common-dir',
    ], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const commonPath = realpathSync(commonDir);
    return commonPath;
  } catch {
    return existing;
  }
}
