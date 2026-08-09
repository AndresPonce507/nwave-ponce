"""Tests for DES CLI shim file content.

Verifies that the Python shim files in nWave/scripts/des/ have the
correct structure: Python shebang, sys.path insertion, correct import,
and sys.exit(main()) call.
"""

import re
from pathlib import Path


SCRIPTS_DIR = Path(__file__).resolve().parents[4] / "nWave" / "scripts" / "des"

SHIM_MODULE_MAP = {
    "des-log-phase": "des.cli.log_phase",
    "des-init-log": "des.cli.init_log",
    "des-verify-integrity": "des.cli.verify_deliver_integrity",
    "des-roadmap": "des.cli.roadmap",
    "des-verify-ui": "des.cli.verify_ui",
    "des-record-examine": "des.cli.record_examine",
    "des-health-check": "des.cli.health_check",
}

SHIM_NAMES = list(SHIM_MODULE_MAP.keys())


def _read_shim(name: str) -> str:
    return (SCRIPTS_DIR / name).read_text()


def test_all_required_shims_exist() -> None:
    """All required shim files exist in nWave/scripts/des/."""
    for name in SHIM_NAMES:
        path = SCRIPTS_DIR / name
        assert path.exists(), f"Shim not found: {path}"
        assert path.is_file(), f"Expected a file, not a directory: {path}"


def test_shebang_is_python3_env() -> None:
    """Each shim must start with exactly '#!/usr/bin/env python3'."""
    for name in SHIM_NAMES:
        content = _read_shim(name)
        first_line = content.splitlines()[0]
        assert first_line == "#!/usr/bin/env python3", (
            f"{name}: expected shebang '#!/usr/bin/env python3', got {first_line!r}"
        )


def test_shim_inserts_des_lib_into_sys_path() -> None:
    """Each shim must insert ~/.claude/lib/python into sys.path[0]."""
    expected = 'sys.path.insert(0, str(Path.home() / ".claude" / "lib" / "python"))'
    for name in SHIM_NAMES:
        content = _read_shim(name)
        assert expected in content, (
            f"{name}: missing sys.path.insert line.\nExpected: {expected!r}"
        )


def test_shim_imports_correct_main() -> None:
    """Each shim must import main from its specific des.cli module."""
    for name, module in SHIM_MODULE_MAP.items():
        content = _read_shim(name)
        expected_import = f"from {module} import main"
        assert expected_import in content, (
            f"{name}: missing import line.\nExpected: {expected_import!r}"
        )


def test_shim_calls_sys_exit_main() -> None:
    """Each shim must call sys.exit(main()) as the entry point."""
    for name in SHIM_NAMES:
        content = _read_shim(name)
        assert "sys.exit(main())" in content, f"{name}: missing 'sys.exit(main())' call"


def test_no_shell_shebangs_in_des_scripts() -> None:
    """Zero-shell policy: no #!/bin/bash or #!/bin/sh shebangs allowed."""
    shell_pattern = re.compile(r"^#!/bin/(bash|sh)\b")
    violations = []
    for path in SCRIPTS_DIR.iterdir():
        if path.is_file():
            try:
                first_line = path.read_text().splitlines()[0]
                if shell_pattern.match(first_line):
                    violations.append(str(path))
            except (IndexError, UnicodeDecodeError):
                pass
    assert not violations, (
        f"Shell scripts found (zero-shell policy violation): {violations}"
    )
