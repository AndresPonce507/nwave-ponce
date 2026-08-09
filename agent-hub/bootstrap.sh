#!/usr/bin/env bash
set -euo pipefail

HUB_SOURCE_ROOT="$(cd "$(dirname "$0")" && pwd)"
HUB_INSTALL_ROOT="${AGENT_HUB_INSTALL_ROOT:-$HOME/.nwave/agent-hub}"
HUB_BIN_DIR="${AGENT_HUB_BIN_DIR:-$HOME/.local/bin}"
HUB_WRAPPER="$HUB_BIN_DIR/agent-hub-mcp"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: the bundled agent_hub installer currently supports macOS only" >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "error: agent_hub requires npm and Node.js 22.13.0 or newer" >&2
  exit 1
fi

if ! node -e "import('node:sqlite')" >/dev/null 2>&1; then
  echo "error: agent_hub requires Node.js 22.13.0 or newer with node:sqlite" >&2
  exit 1
fi

for required_path in package.json package-lock.json bin/agent-hub bin/agent-hub-mcp src/agent-hub-stdio.mjs; do
  if [[ ! -f "$HUB_SOURCE_ROOT/$required_path" ]]; then
    echo "error: incomplete agent_hub source, missing $required_path" >&2
    exit 1
  fi
done

client_state() {
  local client="$1"
  if ! command -v "$client" >/dev/null 2>&1; then
    echo "missing"
    return
  fi

  local output
  if output="$($client mcp get agent_hub 2>&1)"; then
    if printf '%s\n' "$output" | grep -Fq "$HUB_WRAPPER"; then
      echo "managed"
      return
    fi
    echo "error: existing $client MCP server 'agent_hub' uses a different command; left untouched" >&2
    return 2
  fi
  echo "absent"
}

CODEX_STATE="missing"
CLAUDE_STATE="missing"
if [[ "${AGENT_HUB_SKIP_CLIENT_CONFIG:-0}" != "1" ]]; then
  CODEX_STATE="$(client_state codex)"
  CLAUDE_STATE="$(client_state claude)"
fi

HUB_VERSION="$(node -p "require('$HUB_SOURCE_ROOT/package.json').version")"
HUB_SOURCE_HASH="$(
  shasum -a 256 \
    "$HUB_SOURCE_ROOT/package.json" \
    "$HUB_SOURCE_ROOT/package-lock.json" \
    "$HUB_SOURCE_ROOT"/bin/* \
    "$HUB_SOURCE_ROOT"/src/*.mjs |
    shasum -a 256 | cut -c1-12
)"
HUB_RELEASE_ID="$HUB_VERSION-$HUB_SOURCE_HASH"
HUB_RELEASES="$HUB_INSTALL_ROOT/releases"
HUB_RELEASE="$HUB_RELEASES/$HUB_RELEASE_ID"

mkdir -p "$HUB_RELEASES" "$HUB_BIN_DIR"

if [[ ! -d "$HUB_RELEASE" ]]; then
  HUB_STAGE="$(mktemp -d "$HUB_INSTALL_ROOT/.stage.XXXXXX")"
  HUB_SMOKE_DIR="$(mktemp -d)"
  cleanup_stage() {
    rm -rf "$HUB_STAGE" "$HUB_SMOKE_DIR"
  }
  trap cleanup_stage EXIT

  cp -R "$HUB_SOURCE_ROOT/." "$HUB_STAGE/"
  rm -rf "$HUB_STAGE/node_modules"
  (
    cd "$HUB_STAGE"
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  )
  AGENT_HUB_DB_PATH="$HUB_SMOKE_DIR/hub.sqlite3" "$HUB_STAGE/bin/agent-hub" identity >/dev/null
  mv "$HUB_STAGE" "$HUB_RELEASE"
  rm -rf "$HUB_SMOKE_DIR"
  trap - EXIT
fi

for wrapper_name in agent-hub agent-hub-mcp; do
  wrapper_path="$HUB_BIN_DIR/$wrapper_name"
  if [[ -e "$wrapper_path" && ! -L "$wrapper_path" ]]; then
    echo "error: $wrapper_path exists and is not managed by nWave; left untouched" >&2
    exit 1
  fi
done

ln -sfn "releases/$HUB_RELEASE_ID" "$HUB_INSTALL_ROOT/current"
ln -sfn "$HUB_INSTALL_ROOT/current/bin/agent-hub" "$HUB_BIN_DIR/agent-hub"
ln -sfn "$HUB_INSTALL_ROOT/current/bin/agent-hub-mcp" "$HUB_WRAPPER"

ADDED_CODEX=0
if [[ "$CODEX_STATE" == "absent" ]]; then
  codex mcp add agent_hub -- "$HUB_WRAPPER"
  ADDED_CODEX=1
fi

if [[ "$CLAUDE_STATE" == "absent" ]]; then
  if ! claude mcp add --scope user agent_hub -- "$HUB_WRAPPER"; then
    if [[ "$ADDED_CODEX" == "1" ]]; then
      codex mcp remove agent_hub >/dev/null 2>&1 || true
    fi
    echo "error: Claude MCP registration failed; registrations added by this run were rolled back" >&2
    exit 1
  fi
fi

echo "agent_hub installed at $HUB_INSTALL_ROOT/current"
echo "New Codex and Claude sessions will connect automatically."
