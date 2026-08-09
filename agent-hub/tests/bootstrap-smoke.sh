#!/usr/bin/env bash
set -euo pipefail

HUB_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEST_ROOT"' EXIT

AGENT_HUB_BIN_DIR="$TEST_ROOT/bin" \
AGENT_HUB_INSTALL_ROOT="$TEST_ROOT/install" \
AGENT_HUB_SKIP_CLIENT_CONFIG=1 \
  bash "$HUB_ROOT/bootstrap.sh" >/dev/null

test -L "$TEST_ROOT/bin/agent-hub"
test -L "$TEST_ROOT/bin/agent-hub-mcp"
test -L "$TEST_ROOT/install/current"

SMOKE_DB="$TEST_ROOT/smoke.sqlite3"
AGENT_HUB_DB_PATH="$SMOKE_DB" "$TEST_ROOT/bin/agent-hub" identity >/dev/null
test -f "$SMOKE_DB"
