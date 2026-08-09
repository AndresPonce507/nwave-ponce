# Local agent hub

The hub lets multiple Codex or Claude Code terminals coordinate one repository without sharing a
working directory. Every client launches a stdio MCP child automatically. Those children share one
SQLite WAL database at `~/.agent-hub/hub.sqlite3`.

It is bundled with nWave Ponce and uses the same lane contract enforced by `/nw-deliver`.

## Install

Requirements: Node.js 22.13.0 or newer, npm, and at least one supported client.

```bash
bash agent-hub/bootstrap.sh
```

The bootstrap installs locked dependencies, runs a clean-database smoke test, links `agent-hub` and
`agent-hub-mcp` into `~/.local/bin`, and configures both installed clients. Restart open Codex or
Claude sessions once so they load the new MCP server. No daemon or tmux is required.

The air-gapped nWave bundle skips this optional Node runtime so its installer performs no registry
calls. Install the hub later from a connected nWave Ponce checkout.

## Session protocol

1. `join_workspace` binds the terminal to the current repository, then `whoami` confirms its role.
2. `status` shows live agents and active lanes. `inbox` reads durable mail.
3. The coordinator creates one durable unique `run_id` and uses it for every lane in that build.
4. `dispatch_lane` atomically claims a lane and sends a structured `{contract,lane}` assignment.
5. Workers stay in `wait_for_messages` while idle, parse the envelope, and acknowledge its message ID.
6. Workers use the envelope `laneId` with `renew_lane`, then `finish_lane` with a real commit hash and
   one or more `{command, status: "PASS"}` test records.
7. The coordinator claims `lane_type: integration` with the same run ID and `depends_on` every work
   task in that run, merges serially, and runs shared suites.

Two terminals do not mean only two active lanes. Each terminal is a supervisor and may own several
disjoint leases while its internal agents work in separate worktrees. The coordinator saturates all
dependency-ready safe lanes. Five or more slices may run together when their declared boundaries do
not overlap.

Scheduling is work-conserving. A free slot takes the next meaningful workflow-authorized task.
Examination, test sharding, and seam or risk analysis may use internal read-only subagents under an
existing lease, never separate leases on the same worktree. It never invents filler work or starts
deferred JIT acceptance tests.

Routine DELIVER questions do not wait on the human. The coordinator resolves them from the repository
truth file, accepted architecture, acceptance contract, and the local digital twin, records the
decision, broadcasts it, and continues. Only new irreversible authority, an unavailable external
credential, or an unresolvable contract contradiction is a terminal blocker.

## Collision rules

Every lane declares its run ID, relative file paths, user flows, generated artifacts, worktree, branch,
base commit, dependencies, and whether it owns a migration. A SQLite `BEGIN IMMEDIATE` transaction
checks every active lease. Ancestor and child paths overlap. Exact flows and artifact paths overlap.
Two lanes cannot share a worktree. Only one migration lane may run. A lane claimed with
`lane_type: integration` requires every work lane in its run to have completed successfully, requires
those work tasks as dependencies, requires zero active lanes, and blocks new work until it finishes.

Leases expire so abandoned work cannot deadlock the build. Active MCP processes refresh their
terminal liveness every 30 seconds and release leadership on clean shutdown. Messages remain until
the recipient acknowledges them.

## Notification and direct-input behavior

By default, the hub never types into or submits a terminal prompt. Active workers long-poll the durable inbox.
On macOS, assignment delivery may also show a desktop notification. Coordinator failover sends a
durable status message to the promoted worker so it can rebuild the ready-lane plan. No tmux or daemon
is required, and arbitrary prompt-driving is not exposed.

An idle Terminal.app worker may explicitly opt in with `set_direct_input(enabled: true)`. For a new
durable message, the Hub then focuses that registered `/dev/ttysNNN` tab and types only a fixed prompt
to call `inbox` and `acknowledge_messages`. It never types an assignment body or a sender-provided
string. Direct input is a fallback for an idle tab, not the scheduling authority: messages always remain
in the durable inbox, and active lanes stay notification-only to avoid colliding with in-progress work.
This requires macOS Accessibility permission for `osascript` and can steal Terminal focus.

## Security

The stdio transport exposes no network listener and needs no bearer token. Shared HTTP is disabled
because one bearer token cannot bind requests to a specific terminal actor. The database
directory and main database file are private to the local user. Inputs reject absolute or escaping
scope paths and constrain identifiers.
