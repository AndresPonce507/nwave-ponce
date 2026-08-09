import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const NOTIFY = String.raw`
on run argv
  display notification (item 2 of argv) with title (item 1 of argv) sound name "Submarine"
end run`;

function validAgentId(agentId) {
  return typeof agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(agentId);
}

export async function wakeTerminalAgent({
  agentId,
  kind,
  terminal: _terminal,
  disabled = false,
  execFileImpl = execFileAsync,
}) {
  if (disabled) return { status: 'disabled' };
  if (!validAgentId(agentId)) return { status: 'invalid-agent-id' };
  if (!['codex', 'claude'].includes(kind)) {
    return { status: 'durable-only', reason: 'unsupported target process' };
  }
  try {
    await execFileImpl('/usr/bin/osascript', [
      '-e',
      NOTIFY,
      'Agent Hub assignment ready',
      `${agentId} has durable mail. Its active worker loop will read it.`,
    ], {
      timeout: 2_000,
    });
    return { status: 'notified', delivery: 'durable-inbox' };
  } catch (error) {
    return { status: 'durable-only', reason: error instanceof Error ? error.message : String(error) };
  }
}
