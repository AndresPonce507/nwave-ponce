"""CLI: Append a phase entry to execution-log.json with a real UTC timestamp.

Usage:
    des-log-phase \\
      --project-dir docs/feature/build-pipeline-elimination \\
      --step-id 02-03 \\
      --phase GREEN \\
      --status EXECUTED \\
      --data PASS

Writes structured JSON objects (schema v3.0):
    {"sid": "02-03", "p": "GREEN", "s": "EXECUTED", "d": "PASS", "t": "2026-02-10T20:28:18Z"}

stdout (agent sees structured representation):
    sid=02-03 p=GREEN s=EXECUTED d=PASS t=2026-02-10T20:28:18Z

Exit codes:
    0 = Success, entry appended
    1 = Validation error (invalid phase, invalid skip prefix, missing log file)
    2 = Usage error (argparse default for missing/invalid arguments)
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from des.application.execution_event_store import append_isolated_event
from des.application.execution_event_store import read_isolated_events
from des.domain.quality_contract import step_contract
from des.domain.quality_evidence import visible_evidence_errors
from des.domain.tdd_schema import TDDSchemaLoader


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser for log_phase CLI."""
    parser = argparse.ArgumentParser(
        prog="des.cli.log_phase",
        description="Append a phase entry to execution-log.json with a real UTC timestamp.",
    )
    parser.add_argument(
        "--project-dir",
        required=True,
        help="Path to the project directory containing execution-log.json",
    )
    parser.add_argument(
        "--step-id",
        required=True,
        help="Step identifier (e.g., 02-03)",
    )
    parser.add_argument(
        "--phase",
        required=True,
        help="TDD phase name (e.g., GREEN, PREPARE)",
    )
    parser.add_argument(
        "--status",
        required=True,
        choices=["EXECUTED", "SKIPPED"],
        help="Phase execution status",
    )
    parser.add_argument(
        "--data",
        required=True,
        help="Outcome data (e.g., PASS, FAIL, or skip reason with prefix)",
    )
    parser.add_argument(
        "--turns-used",
        type=int,
        default=None,
        help="Optional: number of turns consumed during this step",
    )
    parser.add_argument(
        "--tokens-used",
        type=int,
        default=None,
        help="Optional: number of tokens consumed during this step",
    )
    parser.add_argument(
        "--isolated-lane",
        action="store_true",
        help=(
            "Write a conflict-free per-step event for an isolated parallel "
            "worktree lane instead of mutating execution-log.json."
        ),
    )
    return parser


def _commit_quality_error(project_dir: Path, step_id: str) -> str | None:
    """Return a hard COMMIT gate error for an upgraded visible step.

    Historical roadmaps retain their old behavior. New roadmaps cannot write a
    COMMIT phase until executable U1-U7 checks and a current, source-blind
    Vera verdict exist for the charter declared by that step.
    """
    roadmap_path = project_dir / "roadmap.json"
    if not roadmap_path.exists():
        return None
    try:
        roadmap = json.loads(roadmap_path.read_text(encoding="utf-8"))
        contract = step_contract(roadmap, step_id)
    except (json.JSONDecodeError, OSError, ValueError) as exc:
        return f"cannot read upgraded quality contract: {exc}"
    if contract is None or not contract.is_visible:
        return None
    if not contract.charter_path:
        return "visible step has no charter path in its quality contract"
    charter_path = project_dir / contract.charter_path
    if not charter_path.is_file():
        return f"charter is missing at {charter_path}"
    try:
        root_events = json.loads((project_dir / "execution-log.json").read_text()).get(
            "events", []
        )
        events = [
            *[event for event in root_events if isinstance(event, dict)],
            *read_isolated_events(project_dir),
        ]
    except (json.JSONDecodeError, OSError, ValueError) as exc:
        return f"cannot read UI and examination evidence: {exc}"
    import hashlib

    seal = hashlib.sha256(charter_path.read_bytes()).hexdigest()
    errors = visible_evidence_errors(contract, events, seal)
    return "; ".join(errors) if errors else None


def main(argv: list[str] | None = None) -> int:
    """Entry point for the log_phase CLI tool.

    Args:
        argv: Command-line arguments. Uses sys.argv[1:] if None.

    Returns:
        Exit code: 0=success, 1=validation error, 2=usage error.
    """
    parser = _build_parser()
    args = parser.parse_args(argv)

    schema = TDDSchemaLoader().load()

    # Validate phase name against schema
    if args.phase not in schema.tdd_phases:
        print(
            f"Error: Invalid phase '{args.phase}'. "
            f"Valid phases: {', '.join(schema.tdd_phases)}"
        )
        return 1

    # Validate skip prefix for SKIPPED status
    if args.status == "SKIPPED":
        all_skip_prefixes = schema.valid_skip_prefixes + schema.blocking_skip_prefixes
        has_valid_prefix = any(
            args.data.startswith(prefix) for prefix in all_skip_prefixes
        )
        if not has_valid_prefix:
            print(
                f"Error: SKIPPED status requires a valid skip prefix. "
                f"Valid prefixes: {', '.join(all_skip_prefixes)}"
            )
            return 1

    # Check execution-log.json exists
    project_dir = Path(args.project_dir)
    log_path = project_dir / "execution-log.json"
    if not log_path.exists():
        print(f"Error: execution-log.json not found at {log_path}")
        return 1

    if args.phase == "COMMIT" and args.status == "EXECUTED" and args.data == "PASS":
        quality_error = _commit_quality_error(project_dir, args.step_id)
        if quality_error:
            print(
                f"Error: COMMIT refused for visible step {args.step_id}: {quality_error}. "
                "Run des-verify-ui after GREEN, then have Vera record PASS with "
                "des-record-examine."
            )
            return 1

    # Generate real UTC timestamp
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Build structured entry (v3.0 format)
    entry: dict = {
        "sid": args.step_id,
        "p": args.phase,
        "s": args.status,
        "d": args.data,
        "t": timestamp,
    }
    if args.turns_used is not None and args.tokens_used is not None:
        entry["tu"] = args.turns_used
        entry["tk"] = args.tokens_used

    if args.isolated_lane:
        event_path = append_isolated_event(project_dir, entry)
        print(f"isolated_event={event_path}")
    else:
        # Legacy serial roadmaps preserve their original single-file audit.
        log_data = json.loads(log_path.read_text())
        if log_data is None:
            log_data = {}
        if "events" not in log_data:
            log_data["events"] = []
        log_data["events"].append(entry)
        log_data["schema_version"] = "3.0"
        log_path.write_text(json.dumps(log_data, indent=2))

    # Print entry to stdout (human-readable key=value format)
    parts = [
        f"sid={entry['sid']}",
        f"p={entry['p']}",
        f"s={entry['s']}",
        f"d={entry['d']}",
        f"t={entry['t']}",
    ]
    if "tu" in entry:
        parts.extend([f"tu={entry['tu']}", f"tk={entry['tk']}"])
    print(" ".join(parts))

    return 0


if __name__ == "__main__":
    sys.exit(main())
