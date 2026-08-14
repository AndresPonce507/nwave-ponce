"""Regression tests: attribution hook must never block commits on old Pythons.

Root cause (Andres, 2026-08-14, macOS + system Python 3.9.6):
    scripts/hooks/nwave_attribution_hook.py used PEP 604 unions
    (``str | None``) in function signatures with no
    ``from __future__ import annotations``. Function annotations are
    evaluated at def time, so under Python < 3.10 the module dies with
    ``TypeError: unsupported operand type(s) for |`` before any of its
    "exit 0 on all error paths" handling can run. The prepare-commit-msg
    shim then propagates that non-zero exit, and EVERY ``git commit`` in
    the repo is blocked. macOS ships python3 = 3.9.6, so a fresh work
    machine hits this immediately after install.

Fix, two independent layers:
    1. The hook module defers annotation evaluation via
       ``from __future__ import annotations`` so it parses and runs on 3.9.
    2. The shim template fails OPEN: if the python hook exits non-zero for
       any reason, the shim reports and exits 0. Attribution is a nicety;
       blocking commits is never acceptable (the module's own contract).

Each test fails on the pre-fix code.
"""

import ast
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
HOOK_SOURCE = REPO_ROOT / "scripts" / "hooks" / "nwave_attribution_hook.py"
SHIM_TEMPLATE = REPO_ROOT / "nWave" / "templates" / "prepare-commit-msg.template"


class TestHookRunsOnPython39:
    def test_hook_defers_annotation_evaluation(self):
        """First statement after the docstring must be the future import.

        With it, PEP 604 annotations become strings and are never evaluated,
        so the module loads on Python 3.9. Without it, def-time evaluation
        of ``str | None`` raises TypeError before main() exists.
        """
        tree = ast.parse(HOOK_SOURCE.read_text(encoding="utf-8"))
        body = tree.body
        # body[0] is the module docstring
        first_real = body[1]
        assert isinstance(first_real, ast.ImportFrom), (
            "expected `from __future__ import annotations` immediately after "
            f"the module docstring, found {ast.dump(first_real)[:80]}"
        )
        assert first_real.module == "__future__"
        assert [a.name for a in first_real.names] == ["annotations"]


class TestShimFailsOpen:
    def _render_shim(self, tmp_path: Path, python_cmd: str, hook_path: str) -> Path:
        shim = SHIM_TEMPLATE.read_text(encoding="utf-8")
        shim = shim.replace("{{PYTHON_CMD}}", python_cmd)
        shim = shim.replace("{{HOOK_SCRIPT_PATH}}", hook_path)
        rendered = tmp_path / "prepare-commit-msg"
        rendered.write_text(shim, encoding="utf-8")
        rendered.chmod(0o755)
        return rendered

    def test_shim_exits_zero_when_python_hook_crashes(self, tmp_path):
        """A crashing hook interpreter must not block the commit.

        Simulates the 3.9 TypeError (or any future crash) with a fake
        python that always exits 1. The shim must swallow it and exit 0.
        """
        fake_python = tmp_path / "fake-python"
        fake_python.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
        fake_python.chmod(0o755)

        shim = self._render_shim(tmp_path, str(fake_python), "/dev/null")
        msg_file = tmp_path / "COMMIT_EDITMSG"
        msg_file.write_text("feat: x\n", encoding="utf-8")

        result = subprocess.run(
            ["/bin/sh", str(shim), str(msg_file)],
            capture_output=True,
            text=True,
            timeout=10,
        )
        assert result.returncode == 0, (
            "shim must fail open when the python hook crashes; got "
            f"rc={result.returncode} stderr={result.stderr!r}"
        )

    def test_shim_still_runs_hook_on_healthy_python(self, tmp_path):
        """Fail-open must not mean skip: a healthy hook still executes."""
        marker = tmp_path / "ran"
        fake_python = tmp_path / "fake-python"
        fake_python.write_text(
            f"#!/bin/sh\ntouch {marker}\nexit 0\n", encoding="utf-8"
        )
        fake_python.chmod(0o755)

        shim = self._render_shim(tmp_path, str(fake_python), "/dev/null")
        msg_file = tmp_path / "COMMIT_EDITMSG"
        msg_file.write_text("feat: x\n", encoding="utf-8")

        result = subprocess.run(
            ["/bin/sh", str(shim), str(msg_file)],
            capture_output=True,
            text=True,
            timeout=10,
        )
        assert result.returncode == 0
        assert marker.exists(), "healthy hook did not run through the shim"
