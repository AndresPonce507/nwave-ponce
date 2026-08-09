import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const NOTIFY = String.raw`
on run argv
  display notification (item 2 of argv) with title (item 1 of argv) sound name "Submarine"
end run`;

const DIRECT_INPUT = String.raw`
on run argv
  set requestedTty to item 1 of argv
  set nudge to item 2 of argv
  tell application "Terminal"
    activate
    set targetTab to missing value
    repeat with aWindow in windows
      repeat with aTab in tabs of aWindow
        if (tty of aTab as text) is requestedTty then
          set selected tab of aWindow to aTab
          set index of aWindow to 1
          set targetTab to aTab
          exit repeat
        end if
      end repeat
      if targetTab is not missing value then exit repeat
    end repeat
    if targetTab is missing value then error "Agent Hub could not find the registered Terminal tab"
  end tell
  tell application "System Events"
    tell process "Terminal"
      keystroke nudge
      delay 0.35
      key code 36
    end tell
  end tell
end run`;

function validAgentId(agentId) {
  return typeof agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(agentId);
}

function validTerminal(terminal) {
  return terminal?.app === 'Terminal'
    && typeof terminal.tty === 'string'
    && /^\/dev\/ttys\d+$/.test(terminal.tty);
}

function inboxNudge(messageId) {
  return `[Agent Hub] Durable message #${messageId} is waiting. Call inbox, acknowledge_messages, then resume your leased work.`;
}

export async function wakeTerminalAgent({
  agentId,
  kind,
  terminal,
  directInput = false,
  messageId = null,
  disabled = false,
  execFileImpl = execFileAsync,
}) {
  if (disabled) return { status: 'disabled' };
  if (!validAgentId(agentId)) return { status: 'invalid-agent-id' };
  if (!['codex', 'claude'].includes(kind)) {
    return { status: 'durable-only', reason: 'unsupported target process' };
  }
  let directInputFailure = null;
  if (directInput && Number.isSafeInteger(messageId) && messageId > 0 && validTerminal(terminal)) {
    try {
      await execFileImpl('/usr/bin/osascript', [
        '-e',
        DIRECT_INPUT,
        terminal.tty,
        inboxNudge(messageId),
      ], {
        timeout: 2_000,
      });
      return { status: 'direct-input-sent', delivery: 'durable-inbox', messageId };
    } catch (error) {
      directInputFailure = error instanceof Error ? error.message : String(error);
    }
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
    return directInputFailure
      ? { status: 'notified', delivery: 'durable-inbox', directInputFallback: true }
      : { status: 'notified', delivery: 'durable-inbox' };
  } catch (error) {
    const notificationFailure = error instanceof Error ? error.message : String(error);
    return {
      status: 'durable-only',
      reason: directInputFailure ? `${directInputFailure}; notification fallback: ${notificationFailure}` : notificationFailure,
    };
  }
}
