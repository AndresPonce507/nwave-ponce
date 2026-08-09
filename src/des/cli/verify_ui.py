"""Execute the U1-U7 checks declared by a user-visible roadmap step."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from des.application.execution_event_store import append_isolated_event, read_isolated_events
from des.domain.quality_contract import UI_MANDATES, step_contract
from des.domain.quality_evidence import completed_green_event


_AWS_CREDENTIAL_PREFIXES = ("AWS_ACCESS_KEY", "AWS_SECRET", "AWS_SESSION_TOKEN")
_AWS_CREDENTIAL_NAMES = {"AWS_PROFILE", "AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE"}


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="des-verify-ui",
        description="Run a visible step's U1-U7 checks after GREEN.",
    )
    parser.add_argument("--project-dir", type=Path, required=True)
    parser.add_argument("--step-id", required=True)
    parser.add_argument("--repo-root", type=Path, required=True)
    return parser


def _events(project_dir: Path) -> list[dict[str, object]]:
    log_path = project_dir / "execution-log.json"
    if not log_path.exists():
        raise ValueError(f"execution-log.json not found at {log_path}")
    raw = json.loads(log_path.read_text(encoding="utf-8"))
    root_events = [event for event in raw.get("events", []) if isinstance(event, dict)]
    return [*root_events, *read_isolated_events(project_dir)]


def _credential_free_environment() -> dict[str, str]:
    """Keep normal local test tools while stripping AWS credential channels."""
    return {
        key: value
        for key, value in os.environ.items()
        if key not in _AWS_CREDENTIAL_NAMES
        and not key.startswith(_AWS_CREDENTIAL_PREFIXES)
    }


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    roadmap_path = args.project_dir / "roadmap.json"
    if not roadmap_path.exists():
        print(f"Error: roadmap.json not found at {roadmap_path}")
        return 2
    if not args.repo_root.is_dir():
        print(f"Error: repo root not found at {args.repo_root}")
        return 2
    roadmap = json.loads(roadmap_path.read_text(encoding="utf-8"))
    try:
        contract = step_contract(roadmap, args.step_id)
    except ValueError as exc:
        print(f"Error: {exc}")
        return 2
    if contract is None:
        print(f"UI verification N/A: {args.step_id} uses the historical roadmap contract.")
        return 0
    if not contract.is_visible:
        print(f"UI verification N/A: {args.step_id} is explicitly non-visual.")
        return 0
    missing_checks = [mandate for mandate in UI_MANDATES if not contract.ui_checks.get(mandate)]
    if missing_checks:
        print(
            "Error: visible UI verification requires executable checks for "
            f"{', '.join(missing_checks)}."
        )
        return 2
    try:
        events = _events(args.project_dir)
    except (ValueError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}")
        return 2
    if not completed_green_event(events, args.step_id):
        print(
            f"Error: UI verification refused for {args.step_id}: record GREEN PASS first. "
            "Why: U1-U7 are checks of the built surface."
        )
        return 1

    failures: list[str] = []
    for mandate in UI_MANDATES:
        command = contract.ui_checks[mandate]
        result = subprocess.run(
            command,
            cwd=args.repo_root,
            env=_credential_free_environment(),
            text=True,
            capture_output=True,
            check=False,
        )
        if result.returncode != 0:
            failures.append(f"{mandate} exited {result.returncode}")

    outcome = "PASS" if not failures else "FAIL"
    entry: dict[str, object] = {
        "sid": args.step_id,
        "p": "UI_CHECKS",
        "s": "EXECUTED",
        "d": outcome,
        "t": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mandates": list(UI_MANDATES),
        "failures": failures,
    }
    path = append_isolated_event(args.project_dir, entry)
    print(f"ui_event={path} sid={args.step_id} outcome={outcome}")
    for failure in failures:
        print(f"  {failure}")
    return 0 if outcome == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
