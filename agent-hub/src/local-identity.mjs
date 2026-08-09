import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

import { canonicalWorkspaceRoot } from './workspace-root.mjs';

function cleanTty(value) {
  if (!value || value === '??' || value === 'not a tty') return null;
  return value.startsWith('/dev/') ? value : `/dev/${value}`;
}

function processRow(pid) {
  try {
    const output = execFileSync('/bin/ps', ['-o', 'ppid=', '-o', 'comm=', '-o', 'tty=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = output.match(/^\s*(\d+)\s+(\S+)\s+(\S+)\s*$/);
    if (!match) return null;
    return {
      parentPid: Number(match[1]),
      command: basename(match[2]),
      tty: cleanTty(match[3]),
    };
  } catch {
    return null;
  }
}

function findAgentAncestor(startPid) {
  let pid = startPid;
  for (let depth = 0; depth < 20 && pid > 1; depth += 1) {
    const row = processRow(pid);
    if (!row) break;
    if (row.command === 'codex' || row.command === 'claude') {
      return { kind: row.command, processId: pid, tty: row.tty };
    }
    pid = row.parentPid;
  }
  return null;
}

function safeIdPart(value) {
  return value.replaceAll(/[^A-Za-z0-9._:-]/g, '-').replaceAll(/-+/g, '-').replace(/^-|-$/g, '');
}

function discoverRepoRoot(cwd, explicitRoot) {
  return canonicalWorkspaceRoot(explicitRoot || cwd);
}

export function detectLocalIdentity({
  env = process.env,
  cwd = process.cwd(),
  parentPid = process.ppid,
} = {}) {
  const fullyExplicit = env.AGENT_HUB_AGENT_ID && env.AGENT_HUB_KIND && env.AGENT_HUB_TTY;
  const ancestor = fullyExplicit ? null : findAgentAncestor(parentPid);
  const kind = env.AGENT_HUB_KIND || ancestor?.kind || 'agent';
  const tty = cleanTty(env.AGENT_HUB_TTY) || ancestor?.tty || null;
  const processId = ancestor?.processId ?? null;
  const suffix = tty ? basename(tty) : String(processId ?? process.pid);
  const agentId = env.AGENT_HUB_AGENT_ID || `${safeIdPart(kind)}-${safeIdPart(suffix)}`;
  const repoRoot = discoverRepoRoot(cwd, env.AGENT_HUB_REPO_ROOT);
  const terminalApp = env.AGENT_HUB_TERMINAL_APP || (tty ? 'Terminal' : null);
  return {
    agentId,
    kind,
    repoRoot,
    terminal: {
      tty,
      app: terminalApp,
      processId,
    },
  };
}
