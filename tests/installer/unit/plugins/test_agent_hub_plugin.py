"""Unit tests for the transactional Agent Hub installer plugin."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from scripts.install.plugins.agent_hub_plugin import AgentHubPlugin
from scripts.install.plugins.base import InstallContext


class _Logger:
    def info(self, _message: str) -> None:
        pass

    def error(self, _message: str) -> None:
        pass


class _Runner:
    def __init__(self, *, wrapper: Path) -> None:
        self.wrapper = wrapper
        self.calls: list[tuple[list[str], dict]] = []
        self.registrations: dict[str, str | None] = {
            "codex": None,
            "claude": None,
        }
        self.fail_add: str | None = None
        self.node_sqlite = True

    def __call__(
        self, args: list[str], **kwargs: object
    ) -> subprocess.CompletedProcess:
        self.calls.append((args, dict(kwargs)))
        executable = Path(args[0]).name
        if executable == "node":
            return self._result(args, returncode=0 if self.node_sqlite else 1)
        if executable == "npm":
            return self._result(args)
        if len(args) >= 2 and args[1] == "identity":
            return self._result(args, stdout=json.dumps({"agentId": "codex-test"}))
        if executable in {"codex", "claude"}:
            return self._client(executable, args)
        raise AssertionError(f"unexpected command: {args}")

    def _client(self, client: str, args: list[str]) -> subprocess.CompletedProcess[str]:
        action = args[2]
        command = self.registrations[client]
        if action == "get":
            if command is None:
                return self._result(
                    args, returncode=1, stderr="No MCP server named 'agent_hub' found"
                )
            if client == "codex":
                stdout = json.dumps(
                    {
                        "transport": {
                            "type": "stdio",
                            "command": command,
                            "args": [],
                        }
                    }
                )
            else:
                stdout = (
                    "agent_hub:\n  Scope: User config (available in all your projects)\n"
                    f"  Type: stdio\n  Command: {command}\n  Args:\n"
                )
            return self._result(args, stdout=stdout)
        if action == "add":
            if self.fail_add == client:
                return self._result(args, returncode=1, stderr="add rejected")
            self.registrations[client] = str(self.wrapper)
            return self._result(args)
        if action == "remove":
            self.registrations[client] = None
            return self._result(args)
        raise AssertionError(f"unexpected {client} command: {args}")

    @staticmethod
    def _result(
        args: list[str],
        *,
        returncode: int = 0,
        stdout: str = "",
        stderr: str = "",
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(args, returncode, stdout, stderr)


@pytest.fixture
def source(tmp_path: Path) -> Path:
    hub = tmp_path / "checkout" / "agent-hub"
    (hub / "bin").mkdir(parents=True)
    (hub / "src").mkdir()
    (hub / "package.json").write_text('{"name":"agent-hub"}\n', encoding="utf-8")
    (hub / "package-lock.json").write_text(
        '{"name":"agent-hub","lockfileVersion":3}\n', encoding="utf-8"
    )
    (hub / "src" / "server.mjs").write_text("export {};\n", encoding="utf-8")
    for name in ("agent-hub", "agent-hub-mcp"):
        executable = hub / "bin" / name
        executable.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        executable.chmod(0o755)
    return hub


@pytest.fixture
def home(tmp_path: Path) -> Path:
    path = tmp_path / "home"
    path.mkdir()
    return path


def _context(source: Path, *, dry_run: bool = False) -> InstallContext:
    root = source.parent
    return InstallContext(
        claude_dir=root / ".claude",
        scripts_dir=root / "scripts",
        templates_dir=root / "templates",
        logger=_Logger(),
        project_root=root,
        framework_source=root,
        dry_run=dry_run,
    )


def _plugin(home: Path, runner: _Runner, *, system: str = "Darwin") -> AgentHubPlugin:
    binaries = {
        "node": "/tools/node",
        "npm": "/tools/npm",
        "codex": "/tools/codex",
        "claude": "/tools/claude",
    }
    return AgentHubPlugin(
        home=home,
        system=lambda: system,
        which=binaries.get,
        runner=runner,
    )


def test_dry_run_reports_plan_without_files_or_processes(
    source: Path, home: Path
) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")

    result = _plugin(home, runner).install(_context(source, dry_run=True))

    assert result.success
    assert "Dry run" in result.message
    assert not (home / ".nwave").exists()
    assert _plugin(home, runner).verify(_context(source, dry_run=True)).success
    assert runner.calls == []


def test_offline_install_skips_hub_without_invoking_node_or_npm(
    source: Path, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")
    monkeypatch.setenv("NWAVE_OFFLINE", "1")

    plugin = _plugin(home, runner)
    result = plugin.install(_context(source))

    assert result.success
    assert "offline installation requested" in result.message
    assert runner.calls == []
    assert not (home / ".nwave").exists()


@pytest.mark.parametrize(
    ("system", "missing", "message"),
    [
        ("Linux", None, "macOS only"),
        ("Darwin", "node", "Node.js not found"),
        ("Darwin", "npm", "npm not found"),
    ],
)
def test_optional_platform_and_tools_skip_without_breaking_base_install(
    source: Path,
    home: Path,
    system: str,
    missing: str | None,
    message: str,
) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")
    binaries = {
        "node": "/tools/node",
        "npm": "/tools/npm",
        "codex": "/tools/codex",
        "claude": "/tools/claude",
    }
    if missing:
        binaries[missing] = None
    plugin = AgentHubPlugin(
        home=home,
        system=lambda: system,
        which=binaries.get,
        runner=runner,
    )

    result = plugin.install(_context(source))

    assert result.success
    assert message in result.message
    assert not (home / ".nwave").exists()
    assert plugin.verify(_context(source)).success


def test_node_without_sqlite_is_a_safe_optional_skip(source: Path, home: Path) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")
    runner.node_sqlite = False

    result = _plugin(home, runner).install(_context(source))

    assert result.success
    assert "node:sqlite" in result.message
    assert not (home / ".nwave").exists()
    assert _plugin(home, runner).verify(_context(source)).success


def test_atomic_install_is_content_addressed_verified_and_idempotent(
    source: Path, home: Path
) -> None:
    wrapper = home / ".local/bin/agent-hub-mcp"
    runner = _Runner(wrapper=wrapper)
    plugin = _plugin(home, runner)

    first = plugin.install(_context(source))
    second = plugin.install(_context(source))

    assert first.success, first.errors
    assert second.success, second.errors
    releases = list((home / ".nwave/agent-hub/releases").iterdir())
    assert len(releases) == 1
    assert not any(path.name.startswith(".staging-") for path in releases)
    current = home / ".nwave/agent-hub/current"
    assert current.is_symlink()
    assert current.readlink() == Path("releases") / releases[0].name
    for name in ("agent-hub", "agent-hub-mcp"):
        link = home / ".local/bin" / name
        assert link.is_symlink()
        assert link.readlink() == current / "bin" / name
    npm_calls = [args for args, _ in runner.calls if Path(args[0]).name == "npm"]
    assert npm_calls == [
        [
            "/tools/npm",
            "ci",
            "--omit=dev",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
        ]
    ]
    smoke_calls = [
        kwargs
        for args, kwargs in runner.calls
        if len(args) >= 2 and args[1] == "identity"
    ]
    assert smoke_calls
    assert all("AGENT_HUB_DB_PATH" in kwargs["env"] for kwargs in smoke_calls)
    assert runner.registrations == {
        "codex": str(wrapper),
        "claude": str(wrapper),
    }
    add_calls = [args for args, _ in runner.calls if len(args) > 2 and args[2] == "add"]
    assert len(add_calls) == 2
    assert plugin.verify(_context(source)).success


def test_foreign_registration_fails_closed_and_is_untouched(
    source: Path, home: Path
) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")
    runner.registrations["codex"] = "/foreign/agent-hub-mcp"

    result = _plugin(home, runner).install(_context(source))

    assert not result.success
    assert "existing config was not changed" in result.message
    assert runner.registrations["codex"] == "/foreign/agent-hub-mcp"
    assert not (home / ".nwave").exists()
    assert not any(len(args) > 2 and args[2] == "remove" for args, _ in runner.calls)


def test_regular_bin_collision_is_refused(source: Path, home: Path) -> None:
    collision = home / ".local/bin/agent-hub"
    collision.parent.mkdir(parents=True)
    collision.write_text("mine\n", encoding="utf-8")
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")

    result = _plugin(home, runner).install(_context(source))

    assert not result.success
    assert "refusing to replace regular file" in result.message
    assert collision.read_text(encoding="utf-8") == "mine\n"
    assert not any(Path(args[0]).name == "npm" for args, _ in runner.calls)


def test_failed_second_client_add_rolls_back_registration_links_and_release(
    source: Path, home: Path
) -> None:
    hub_root = home / ".nwave/agent-hub"
    hub_root.mkdir(parents=True)
    current = hub_root / "current"
    current.symlink_to("releases/old")
    bin_dir = home / ".local/bin"
    bin_dir.mkdir(parents=True)
    old_targets = {}
    for name in ("agent-hub", "agent-hub-mcp"):
        path = bin_dir / name
        target = Path("/old") / name
        path.symlink_to(target)
        old_targets[path] = str(target)

    runner = _Runner(wrapper=bin_dir / "agent-hub-mcp")
    runner.fail_add = "claude"

    result = _plugin(home, runner).install(_context(source))

    assert not result.success
    assert runner.registrations == {"codex": None, "claude": None}
    assert str(current.readlink()) == "releases/old"
    for path, target in old_targets.items():
        assert str(path.readlink()) == target
    releases_dir = hub_root / "releases"
    assert not releases_dir.exists() or list(releases_dir.iterdir()) == []


def test_uninstall_removes_owned_state_and_preserves_foreign_config_and_link(
    source: Path, home: Path
) -> None:
    wrapper = home / ".local/bin/agent-hub-mcp"
    runner = _Runner(wrapper=wrapper)
    plugin = _plugin(home, runner)
    assert plugin.install(_context(source)).success
    runner.registrations["claude"] = "/foreign/agent-hub-mcp"
    wrapper.unlink()
    wrapper.symlink_to("/foreign/agent-hub-mcp")

    result = plugin.uninstall(_context(source))

    assert result.success, result.errors
    assert runner.registrations["codex"] is None
    assert runner.registrations["claude"] == "/foreign/agent-hub-mcp"
    assert not (home / ".local/bin/agent-hub").exists()
    assert wrapper.is_symlink()
    assert str(wrapper.readlink()) == "/foreign/agent-hub-mcp"
    assert not (home / ".nwave/agent-hub").exists()
    assert "preserved foreign" in result.message


def test_verify_rejects_missing_stable_wrapper(source: Path, home: Path) -> None:
    runner = _Runner(wrapper=home / ".local/bin/agent-hub-mcp")
    plugin = _plugin(home, runner)
    assert plugin.install(_context(source)).success
    (home / ".local/bin/agent-hub-mcp").unlink()

    result = plugin.verify(_context(source))

    assert not result.success
    assert "stable wrapper is missing" in result.message
