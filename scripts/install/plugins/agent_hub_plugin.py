"""Install the bundled Agent Hub without making the base installer brittle.

Agent Hub is an optional, macOS-only companion service.  Its runtime is
published as an immutable, content-addressed release and reached through a
stable ``current`` symlink.  Client registrations are deliberately managed
fail-closed: an existing registration is kept only when it invokes the exact
wrapper owned by this plugin.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from scripts.install.plugins.base import (
    InstallationPlugin,
    InstallContext,
    PluginResult,
)


if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence


_HUB_DIR = Path(".nwave") / "agent-hub"
_BIN_NAMES = ("agent-hub", "agent-hub-mcp")
_MCP_NAME = "agent_hub"
_IGNORED_SOURCE_PARTS = {".git", "node_modules", ".DS_Store"}
_NODE_SQLITE_PROBE = "import('node:sqlite')"


@dataclass(frozen=True)
class _LinkSnapshot:
    """The restorable state of a path that may only be absent or a symlink."""

    existed: bool
    target: str | None = None


@dataclass(frozen=True)
class _ClientRegistration:
    """Result of inspecting one MCP client's ``agent_hub`` registration."""

    status: str
    command: str | None = None
    scope: str | None = None


class AgentHubPlugin(InstallationPlugin):
    """Install and register the bundled cross-terminal Agent Hub runtime."""

    def __init__(
        self,
        *,
        home: Path | None = None,
        system: Callable[[], str] | None = None,
        which: Callable[[str], str | None] | None = None,
        runner: Callable[..., Any] | None = None,
    ) -> None:
        """Create the plugin.

        The injected seams keep unit tests isolated from the real home
        directory, platform, PATH, and MCP client configuration.
        """
        super().__init__(name="agent-hub", priority=90)
        self._injected_home = home
        self._system = system or platform.system
        self._which = which or shutil.which
        self._runner = runner or subprocess.run

    @property
    def _home(self) -> Path:
        return self._injected_home or Path.home()

    @property
    def _hub_root(self) -> Path:
        return self._home / _HUB_DIR

    @property
    def _releases_dir(self) -> Path:
        return self._hub_root / "releases"

    @property
    def _current_link(self) -> Path:
        return self._hub_root / "current"

    @property
    def _bin_dir(self) -> Path:
        return self._home / ".local" / "bin"

    @property
    def _mcp_wrapper(self) -> Path:
        return self._bin_dir / "agent-hub-mcp"

    def install(self, context: InstallContext) -> PluginResult:
        """Atomically install Agent Hub and configure installed MCP clients."""
        source = self._source_dir(context)
        skip = self._skip_reason(source)
        if skip is not None:
            return self._success(f"Agent Hub skipped: {skip}")

        node = self._which("node")
        npm = self._which("npm")
        if node is None or npm is None:
            missing = " and ".join(
                name
                for name, value in (("Node.js", node), ("npm", npm))
                if value is None
            )
            return self._success(
                f"Agent Hub skipped: {missing} not found; base nWave installation is unchanged"
            )

        if context.dry_run:
            return self._success(
                f"Dry run: would install Agent Hub from {source} into {self._hub_root}"
            )

        snapshots: dict[Path, _LinkSnapshot] = {}
        added_clients: list[str] = []
        published_release: Path | None = None
        try:
            self._require_node_sqlite(node)
        except _OptionalPrerequisiteError as error:
            return self._success(
                f"Agent Hub skipped: {error}; base nWave installation is unchanged"
            )
        except (OSError, subprocess.SubprocessError) as error:
            return self._success(
                "Agent Hub skipped: Node.js could not be executed "
                f"({error}); base nWave installation is unchanged"
            )

        try:
            self._validate_source(source)
            content_hash = self._content_hash(source)
            release = self._releases_dir / content_hash

            link_paths = [self._current_link]
            link_paths.extend(self._bin_dir / name for name in _BIN_NAMES)
            snapshots = {path: self._snapshot_link(path) for path in link_paths}

            clients = self._inspect_clients()
            conflicts = [
                f"{client} has {_MCP_NAME!r} configured as {registration.command!r}"
                for client, registration in clients.items()
                if registration.status == "conflict"
            ]
            if conflicts:
                raise RuntimeError(
                    "; ".join(conflicts)
                    + f"; expected {str(self._mcp_wrapper)!r}; existing config was not changed"
                )

            if not release.exists():
                self._build_release(source, release, npm)
                published_release = release
            self._smoke_identity(release / "bin" / "agent-hub")

            self._replace_symlink(
                self._current_link,
                Path("releases") / content_hash,
            )
            for name in _BIN_NAMES:
                self._replace_symlink(
                    self._bin_dir / name,
                    self._current_link / "bin" / name,
                )

            for client, registration in clients.items():
                if registration.status == "absent":
                    latest = self._registration(client)
                    if latest.status == "conflict":
                        raise RuntimeError(
                            f"{client} {_MCP_NAME!r} configuration changed during "
                            "installation; the foreign registration was not changed"
                        )
                    if latest.status == "absent":
                        self._add_registration(client)
                        added_clients.append(client)

            verified = self.verify(context)
            if not verified.success:
                raise RuntimeError(verified.message)

            context.logger.info(
                f"  Agent Hub installed at {release} and linked from {self._bin_dir}"
            )
            installed_files = [release, self._current_link]
            installed_files.extend(self._bin_dir / name for name in _BIN_NAMES)
            return self._success(
                "Agent Hub installed and MCP clients configured",
                installed_files=installed_files,
            )
        except Exception as error:
            rollback_errors = self._rollback(
                snapshots=snapshots,
                added_clients=added_clients,
                published_release=published_release,
            )
            detail = str(error)
            errors = [detail, *rollback_errors]
            context.logger.error(f"  Agent Hub installation failed: {detail}")
            return PluginResult(
                success=False,
                plugin_name=self.name,
                message=f"Agent Hub installation failed: {detail}",
                errors=errors,
            )

    def verify(self, context: InstallContext) -> PluginResult:
        """Verify the stable release, wrappers, and an isolated identity smoke."""
        source = self._source_dir(context)
        skip = self._skip_reason(source)
        if skip is not None:
            return self._success(f"Agent Hub verification skipped: {skip}")
        if context.dry_run:
            return self._success("Dry run: Agent Hub verification skipped")
        node = self._which("node")
        npm = self._which("npm")
        if node is None or npm is None:
            return self._success(
                "Agent Hub verification skipped: optional Node.js/npm prerequisites are unavailable"
            )
        try:
            self._require_node_sqlite(node)
        except _OptionalPrerequisiteError as error:
            return self._success(f"Agent Hub verification skipped: {error}")
        try:
            current = self._current_link
            if not current.is_symlink():
                raise RuntimeError(f"stable runtime link is missing: {current}")

            release = current.resolve(strict=True)
            releases = self._releases_dir.resolve(strict=True)
            if not release.is_relative_to(releases) or release.parent != releases:
                raise RuntimeError(
                    f"stable runtime points outside owned releases: {release}"
                )

            for name in _BIN_NAMES:
                runtime_bin = release / "bin" / name
                stable_bin = self._bin_dir / name
                if not runtime_bin.is_file() or not os.access(runtime_bin, os.X_OK):
                    raise RuntimeError(f"runtime executable is missing: {runtime_bin}")
                if not self._symlink_points_to(
                    stable_bin, self._current_link / "bin" / name
                ):
                    raise RuntimeError(
                        f"stable wrapper is missing or foreign: {stable_bin}"
                    )

            self._smoke_identity(self._bin_dir / "agent-hub")
            return self._success("Agent Hub runtime and stable wrappers verified")
        except Exception as error:
            return PluginResult(
                success=False,
                plugin_name=self.name,
                message=f"Agent Hub verification failed: {error}",
                errors=[str(error)],
            )

    def uninstall(self, context: InstallContext) -> PluginResult:
        """Remove only registrations and links that still belong to this plugin."""
        if context.dry_run:
            return self._success(
                f"Dry run: would remove owned Agent Hub files under {self._hub_root}"
            )

        errors: list[str] = []
        preserved: list[str] = []
        for client in ("codex", "claude"):
            if self._which(client) is None:
                continue
            try:
                registration = self._registration(client)
                owned_scope = client != "claude" or registration.scope == "user"
                if registration.status == "exact" and owned_scope:
                    self._remove_registration(client)
                elif registration.status in {"exact", "conflict"}:
                    preserved.append(client)
            except Exception as error:
                errors.append(f"{client} MCP config was not changed: {error}")

        for name in _BIN_NAMES:
            path = self._bin_dir / name
            expected = self._current_link / "bin" / name
            if self._symlink_points_to(path, expected):
                try:
                    path.unlink()
                except OSError as error:
                    errors.append(f"could not remove {path}: {error}")

        try:
            if self._hub_root.is_symlink():
                self._hub_root.unlink()
            elif self._hub_root.exists():
                shutil.rmtree(self._hub_root)
        except OSError as error:
            errors.append(f"could not remove {self._hub_root}: {error}")

        if errors:
            return PluginResult(
                success=False,
                plugin_name=self.name,
                message="Agent Hub uninstall completed with errors",
                errors=errors,
            )

        suffix = ""
        if preserved:
            suffix = f"; preserved foreign MCP config for {', '.join(preserved)}"
        return self._success(f"Agent Hub uninstalled{suffix}")

    def _source_dir(self, context: InstallContext) -> Path:
        """Resolve the bundled source from installer context without guessing cwd."""
        candidates = [context.framework_source, context.project_root]
        if context.scripts_dir:
            candidates.append(context.scripts_dir.parent)
        for root in candidates:
            if root is None:
                continue
            candidate = Path(root)
            if candidate.name == "agent-hub" and candidate.is_dir():
                return candidate
            candidate = candidate / "agent-hub"
            if candidate.is_dir():
                return candidate
        # Return the canonical candidate so skip/error messages remain useful.
        root = Path(
            context.project_root
            or context.framework_source
            or context.scripts_dir.parent
        )
        return root / "agent-hub"

    def _skip_reason(self, source: Path) -> str | None:
        if os.environ.get("NWAVE_OFFLINE") == "1":
            return "offline installation requested; install Agent Hub later from a connected source checkout"
        system = self._system()
        if system != "Darwin":
            return (
                f"automatic installation is supported on macOS only ({system} detected)"
            )
        if not source.is_dir():
            return f"bundled source not found at {source}"
        return None

    def _validate_source(self, source: Path) -> None:
        required = (
            source / "package.json",
            source / "package-lock.json",
            source / "bin" / "agent-hub",
            source / "bin" / "agent-hub-mcp",
        )
        missing = [str(path) for path in required if not path.is_file()]
        if missing:
            raise RuntimeError(
                f"bundled Agent Hub source is incomplete: {', '.join(missing)}"
            )

    def _require_node_sqlite(self, node: str) -> None:
        result = self._run([node, "-e", _NODE_SQLITE_PROBE])
        if result.returncode != 0:
            raise _OptionalPrerequisiteError(
                "Node.js lacks node:sqlite support (Node.js 22.13.0 or newer is required)"
            )

    def _content_hash(self, source: Path) -> str:
        digest = hashlib.sha256()
        for path in self._source_files(source):
            relative = path.relative_to(source)
            digest.update(relative.as_posix().encode("utf-8"))
            digest.update(b"\0")
            digest.update(path.read_bytes())
            digest.update(b"\0")
            digest.update(b"x" if os.access(path, os.X_OK) else b"-")
        return digest.hexdigest()

    def _source_files(self, source: Path) -> list[Path]:
        return sorted(
            (
                path
                for path in source.rglob("*")
                if path.is_file()
                and not any(
                    part in _IGNORED_SOURCE_PARTS
                    for part in path.relative_to(source).parts
                )
            ),
            key=lambda path: path.relative_to(source).as_posix(),
        )

    def _build_release(self, source: Path, release: Path, npm: str) -> None:
        self._releases_dir.mkdir(parents=True, exist_ok=True)
        staging = self._releases_dir / f".staging-{uuid.uuid4().hex}"
        try:
            shutil.copytree(
                source,
                staging,
                ignore=shutil.ignore_patterns("node_modules", ".git", ".DS_Store"),
            )
            result = self._run(
                [
                    npm,
                    "ci",
                    "--omit=dev",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                ],
                cwd=staging,
            )
            if result.returncode != 0:
                raise RuntimeError(f"npm ci failed: {self._command_error(result)}")
            self._smoke_identity(staging / "bin" / "agent-hub")
            try:
                staging.replace(release)
            except OSError:
                # Another concurrent installer may have published this exact
                # immutable release.  It is safe to use when it now exists.
                if not release.is_dir():
                    raise
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def _smoke_identity(self, executable: Path) -> None:
        with tempfile.TemporaryDirectory(prefix="nwave-agent-hub-smoke-") as smoke:
            env = dict(os.environ)
            env["AGENT_HUB_DB_PATH"] = str(Path(smoke) / "hub.sqlite3")
            result = self._run([str(executable), "identity"], env=env)
        if result.returncode != 0:
            raise RuntimeError(f"identity smoke failed: {self._command_error(result)}")
        try:
            identity = json.loads(result.stdout)
        except (json.JSONDecodeError, TypeError) as error:
            raise RuntimeError("identity smoke returned invalid JSON") from error
        if not isinstance(identity, dict) or not identity.get("agentId"):
            raise RuntimeError("identity smoke returned no agentId")

    def _inspect_clients(self) -> dict[str, _ClientRegistration]:
        registrations: dict[str, _ClientRegistration] = {}
        for client in ("codex", "claude"):
            if self._which(client) is not None:
                registrations[client] = self._registration(client)
        return registrations

    def _registration(self, client: str) -> _ClientRegistration:
        binary = self._which(client)
        if binary is None:
            return _ClientRegistration("unavailable")
        args = [binary, "mcp", "get", _MCP_NAME]
        if client == "codex":
            args.append("--json")
        result = self._run(args)
        combined = f"{result.stdout}\n{result.stderr}"
        if result.returncode != 0:
            if re.search(r"(?:no MCP server|not found)", combined, re.IGNORECASE):
                return _ClientRegistration("absent")
            raise RuntimeError(
                f"could not inspect {_MCP_NAME!r}: {self._command_error(result)}"
            )

        if client == "codex":
            try:
                payload = json.loads(result.stdout)
                transport = payload["transport"]
                command = transport["command"]
                invocation_is_exact = (
                    transport.get("type") == "stdio"
                    and transport.get("args", []) == []
                    and command == str(self._mcp_wrapper)
                )
            except (json.JSONDecodeError, KeyError, TypeError) as error:
                raise RuntimeError(
                    "Codex returned an unreadable MCP configuration"
                ) from error
        else:
            scope_match = re.search(
                r"^[ \t]*Scope:[ \t]*(.*?)[ \t]*$", result.stdout, re.MULTILINE
            )
            scope_text = scope_match.group(1).lower() if scope_match else ""
            scope = "user" if scope_text.startswith("user config") else None
            match = re.search(
                r"^[ \t]*Command:[ \t]*(.*?)[ \t]*$", result.stdout, re.MULTILINE
            )
            if match is None:
                raise RuntimeError("Claude returned an unreadable MCP configuration")
            command = match.group(1)
            args_match = re.search(
                r"^[ \t]*Args:[ \t]*(.*?)[ \t]*$", result.stdout, re.MULTILINE
            )
            invocation_is_exact = command == str(self._mcp_wrapper) and (
                args_match is None or not args_match.group(1)
            )
        return _ClientRegistration(
            "exact" if invocation_is_exact else "conflict",
            command,
            scope if client == "claude" else "user",
        )

    def _add_registration(self, client: str) -> None:
        binary = self._which(client)
        if binary is None:
            return
        if client == "codex":
            args = [binary, "mcp", "add", _MCP_NAME, "--", str(self._mcp_wrapper)]
        else:
            args = [
                binary,
                "mcp",
                "add",
                "--scope",
                "user",
                _MCP_NAME,
                "--",
                str(self._mcp_wrapper),
            ]
        result = self._run(args)
        if result.returncode != 0:
            raise RuntimeError(
                f"{client} MCP registration failed: {self._command_error(result)}"
            )

    def _remove_registration(self, client: str) -> None:
        binary = self._which(client)
        if binary is None:
            return
        if client == "codex":
            args = [binary, "mcp", "remove", _MCP_NAME]
        else:
            args = [binary, "mcp", "remove", "--scope", "user", _MCP_NAME]
        result = self._run(args)
        if result.returncode != 0:
            raise RuntimeError(
                f"{client} MCP removal failed: {self._command_error(result)}"
            )

    def _snapshot_link(self, path: Path) -> _LinkSnapshot:
        if path.is_symlink():
            return _LinkSnapshot(True, str(path.readlink()))
        if path.exists():
            raise RuntimeError(f"refusing to replace regular file: {path}")
        return _LinkSnapshot(False)

    def _replace_symlink(self, path: Path, target: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.parent / f".{path.name}.tmp-{uuid.uuid4().hex}"
        try:
            temporary.symlink_to(target)
            temporary.replace(path)
        finally:
            if temporary.is_symlink():
                temporary.unlink()

    def _restore_link(self, path: Path, snapshot: _LinkSnapshot) -> None:
        if snapshot.existed:
            if snapshot.target is None:
                raise RuntimeError(f"missing rollback target for {path}")
            self._replace_symlink(path, Path(snapshot.target))
        elif path.is_symlink():
            path.unlink()

    def _rollback(
        self,
        *,
        snapshots: Mapping[Path, _LinkSnapshot],
        added_clients: Sequence[str],
        published_release: Path | None,
    ) -> list[str]:
        errors: list[str] = []
        for client in reversed(added_clients):
            try:
                registration = self._registration(client)
                if registration.status == "exact":
                    self._remove_registration(client)
                elif registration.status == "conflict":
                    errors.append(
                        f"rollback preserved changed {client} {_MCP_NAME!r} config"
                    )
            except Exception as error:
                errors.append(f"rollback preserved {client} registration: {error}")
        for path, snapshot in reversed(tuple(snapshots.items())):
            try:
                self._restore_link(path, snapshot)
            except Exception as error:
                errors.append(f"rollback could not restore {path}: {error}")
        if published_release is not None and published_release.exists():
            try:
                shutil.rmtree(published_release)
            except OSError as error:
                errors.append(f"rollback could not remove {published_release}: {error}")
        return errors

    def _symlink_points_to(self, path: Path, expected: Path) -> bool:
        if not path.is_symlink():
            return False
        actual = path.readlink()
        if not actual.is_absolute():
            actual = path.parent / actual
        return actual.absolute() == expected.absolute()

    def _run(self, args: Sequence[str], **kwargs: Any) -> Any:
        return self._runner(
            list(args),
            capture_output=True,
            text=True,
            check=False,
            **kwargs,
        )

    @staticmethod
    def _command_error(result: Any) -> str:
        return (result.stderr or result.stdout or f"exit {result.returncode}").strip()

    def _success(
        self, message: str, *, installed_files: list[Path] | None = None
    ) -> PluginResult:
        return PluginResult(
            success=True,
            plugin_name=self.name,
            message=message,
            installed_files=installed_files or [],
        )


class _OptionalPrerequisiteError(RuntimeError):
    """Raised when an optional Agent Hub runtime prerequisite is unsupported."""
