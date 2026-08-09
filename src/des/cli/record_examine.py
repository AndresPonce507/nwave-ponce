"""Record a source-blind user examination verdict for one delivery step."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from des.application.execution_event_store import append_isolated_event, read_isolated_events
from des.domain.quality_contract import step_contract
from des.domain.quality_evidence import completed_green_event


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="des-record-examine",
        description="Record a source-blind user-surface examination verdict.",
    )
    parser.add_argument("--project-dir", type=Path, required=True)
    parser.add_argument("--step-id", required=True)
    parser.add_argument("--charter", type=Path, required=True)
    parser.add_argument("--verdict", choices=("PASS", "FAIL", "INDETERMINATE"), required=True)
    parser.add_argument("--observations", required=True)
    return parser


def _events(project_dir: Path) -> list[dict[str, object]]:
    log_path = project_dir / "execution-log.json"
    if not log_path.exists():
        raise ValueError(f"execution-log.json not found at {log_path}")
    raw = json.loads(log_path.read_text(encoding="utf-8"))
    root_events = [event for event in raw.get("events", []) if isinstance(event, dict)]
    return [*root_events, *read_isolated_events(project_dir)]


def _seal(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    roadmap_path = args.project_dir / "roadmap.json"
    if not roadmap_path.exists():
        print(f"Error: roadmap.json not found at {roadmap_path}")
        return 2
    if not args.charter.is_file():
        print(f"Error: charter not found at {args.charter}")
        return 2

    roadmap = json.loads(roadmap_path.read_text(encoding="utf-8"))
    try:
        contract = step_contract(roadmap, args.step_id)
    except ValueError as exc:
        print(f"Error: {exc}")
        return 2
    if contract is None or not contract.is_visible:
        print(
            f"Error: {args.step_id} is not a user-visible upgraded roadmap step; "
            "source-blind examination is not applicable."
        )
        return 1
    expected_charter = (args.project_dir / contract.charter_path).resolve()
    if args.charter.resolve() != expected_charter:
        print(
            f"Error: charter must be the contract path {expected_charter}, "
            f"not {args.charter.resolve()}"
        )
        return 1
    charter_text = args.charter.read_text(encoding="utf-8")
    if not contract.u8_observation or contract.u8_observation not in charter_text:
        print(
            "Error: charter must contain the exact U8 restraint observation from "
            "the roadmap quality contract."
        )
        return 1
    try:
        events = _events(args.project_dir)
    except (ValueError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}")
        return 2
    if not completed_green_event(events, args.step_id):
        print(
            f"Error: EXAMINE refused for {args.step_id}: record GREEN PASS first. "
            "Why: a user examiner must inspect the built behavior, not a plan."
        )
        return 1

    entry: dict[str, object] = {
        "sid": args.step_id,
        "p": "EXAMINE",
        "s": "EXECUTED",
        "d": args.verdict,
        "t": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "charter_path": contract.charter_path,
        "charter_seal": _seal(args.charter),
        "u8_observation": contract.u8_observation,
        "observations": args.observations,
    }
    path = append_isolated_event(args.project_dir, entry)
    print(f"examine_event={path} sid={args.step_id} verdict={args.verdict}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
