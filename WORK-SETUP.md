# WORK-SETUP — installing nwave-ponce on a work machine

Instructions for Claude Code. If a human dragged this repo (or its zip) into a session and said
"install this", follow these steps in order. This installs personal tooling into the user's OWN
Claude profile. It never modifies an employer repository's tracked files.

## 1. Install nWave

From the repo root:

```bash
uv sync                                  # install uv first if missing: brew install uv
uv run python -m nwave_ai.cli install
```

The installer writes nWave's skills and agents into the ACTIVE Claude profile (`~/.claude`, or
whatever `CLAUDE_CONFIG_DIR` points at). If the user keeps a separate work profile, make sure it
is the active one before running this.

## 2. Install the work guard as an automatic session hook

The guard (`scripts/nwave-work-guard.sh`) keeps nWave's workspace artifacts (`docs/feature/`,
`docs/evolution/`, `HANDOFF.md`, `.nwave/`) out of employer commits and PRs by adding them to a
repo's local `.git/info/exclude` — a file git never commits and the team never sees. Registered as
a SessionStart hook, it runs automatically in every git repo a session opens, so nobody has to
remember it.

```bash
mkdir -p ~/.claude/hooks
cp scripts/nwave-work-guard.sh ~/.claude/hooks/nwave-work-guard.sh
chmod +x ~/.claude/hooks/nwave-work-guard.sh
```

Then MERGE this into `~/.claude/settings.json` (create the file if absent; if a `hooks.SessionStart`
array already exists, append the entry — do not clobber existing hooks):

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash ~/.claude/hooks/nwave-work-guard.sh --quiet"
          }
        ]
      }
    ]
  }
}
```

`--quiet` makes the hook silent and instant: it exits without output outside a git repo, adds the
excludes once per repo, and only ever speaks up if an artifact path is already tracked by the repo
(which needs a human decision, not a script).

## 3. Verify

```bash
cd "$(mktemp -d)" && git init -q guard-check && cd guard-check
bash ~/.claude/hooks/nwave-work-guard.sh
cat .git/info/exclude   # must list docs/feature/, docs/evolution/, HANDOFF.md, .nwave/
```

Then start a fresh Claude Code session inside any real repo and confirm `git status` never shows
nWave artifacts after wave work.

## Notes

- The guard is idempotent: re-runs add nothing and change nothing.
- It never untracks files. If an artifact path is already tracked in a repo, it warns and leaves
  it alone — removing tracked files from an employer repo is a team decision.
- Full feature builds run the entire nWave wave sequence per the user's global CLAUDE.md; this
  setup only handles installation and artifact hygiene.
