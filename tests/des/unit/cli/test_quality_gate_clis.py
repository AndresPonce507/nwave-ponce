"""Tests for executable UI mandates and source-blind examination recording."""

from __future__ import annotations

import json
import sys

from des.application.execution_event_store import read_isolated_events
from des.cli.record_examine import main as record_examine
from des.cli.verify_ui import main as verify_ui


def _project(tmp_path, *, command: list[str] | None = None):
    charter = tmp_path / "charter.md"
    charter.write_text(
        "# User expectation\nA caller can decide.\n\n"
        "## Expected observations\n"
        "- The screen looks finished, without decorative clutter or placeholder artifacts.\n",
        encoding="utf-8",
    )
    command = command or [sys.executable, "-c", "pass"]
    roadmap = {
        "roadmap": {
            "project_id": "quality-demo",
            "created_at": "2026-08-09T00:00:00Z",
            "total_steps": 1,
            "quality_contract_version": 1,
        },
        "phases": [
            {
                "id": "01",
                "name": "Quality",
                "steps": [
                    {
                        "id": "01-01",
                        "name": "Visible result",
                        "criteria": ["A caller can decide"],
                        "slice_id": "slice-01",
                        "surface_classification": "user-visible",
                        "charter_path": "charter.md",
                        "u8_observation": "The screen looks finished, without decorative clutter or placeholder artifacts.",
                        "ui_checks": {
                            f"U{number}": command for number in range(1, 8)
                        },
                    }
                ],
            }
        ],
        "implementation_scope": {"source_directories": ["src/"]},
    }
    (tmp_path / "roadmap.json").write_text(json.dumps(roadmap), encoding="utf-8")
    (tmp_path / "execution-log.json").write_text(
        json.dumps(
            {
                "schema_version": "3.0",
                "events": [
                    {
                        "sid": "01-01",
                        "p": "GREEN",
                        "s": "EXECUTED",
                        "d": "PASS",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    return charter


def test_ui_checks_execute_all_mandates_and_record_one_pass_event(tmp_path):
    _project(tmp_path)
    assert (
        verify_ui(
            [
                "--project-dir",
                str(tmp_path),
                "--step-id",
                "01-01",
                "--repo-root",
                str(tmp_path),
            ]
        )
        == 0
    )
    event = read_isolated_events(tmp_path)[0]
    assert event["p"] == "UI_CHECKS"
    assert event["d"] == "PASS"
    assert event["mandates"] == [f"U{number}" for number in range(1, 8)]


def test_ui_checks_record_failure_and_refuse_a_false_green(tmp_path):
    _project(tmp_path, command=[sys.executable, "-c", "raise SystemExit(4)"])
    assert (
        verify_ui(
            [
                "--project-dir",
                str(tmp_path),
                "--step-id",
                "01-01",
                "--repo-root",
                str(tmp_path),
            ]
        )
        == 1
    )
    assert read_isolated_events(tmp_path)[0]["d"] == "FAIL"


def test_ui_checks_refuse_missing_mandate_commands_without_recording(tmp_path):
    _project(tmp_path)
    roadmap_path = tmp_path / "roadmap.json"
    roadmap = json.loads(roadmap_path.read_text(encoding="utf-8"))
    del roadmap["phases"][0]["steps"][0]["ui_checks"]["U7"]
    roadmap_path.write_text(json.dumps(roadmap), encoding="utf-8")
    assert (
        verify_ui(
            [
                "--project-dir",
                str(tmp_path),
                "--step-id",
                "01-01",
                "--repo-root",
                str(tmp_path),
            ]
        )
        == 2
    )
    assert read_isolated_events(tmp_path) == []


def test_examination_requires_green_and_records_charter_seal(tmp_path):
    charter = _project(tmp_path)
    args = [
        "--project-dir",
        str(tmp_path),
        "--step-id",
        "01-01",
        "--charter",
        str(charter),
        "--verdict",
        "PASS",
        "--observations",
        "The user surface showed the expected decision path.",
    ]
    assert record_examine(args) == 0
    event = read_isolated_events(tmp_path)[0]
    assert event["p"] == "EXAMINE"
    assert event["d"] == "PASS"
    assert event["charter_seal"]
    assert event["u8_observation"] == "The screen looks finished, without decorative clutter or placeholder artifacts."


def test_examination_refuses_before_green(tmp_path):
    charter = _project(tmp_path)
    log_path = tmp_path / "execution-log.json"
    log_path.write_text(json.dumps({"events": []}), encoding="utf-8")
    assert (
        record_examine(
            [
                "--project-dir",
                str(tmp_path),
                "--step-id",
                "01-01",
                "--charter",
                str(charter),
                "--verdict",
                "PASS",
                "--observations",
                "No inspection happened.",
            ]
        )
        == 1
    )


def test_examination_refuses_when_the_charter_omits_its_u8_observation(tmp_path):
    charter = _project(tmp_path)
    charter.write_text("# User expectation\nA caller can decide.\n", encoding="utf-8")
    assert (
        record_examine(
            [
                "--project-dir",
                str(tmp_path),
                "--step-id",
                "01-01",
                "--charter",
                str(charter),
                "--verdict",
                "PASS",
                "--observations",
                "The running surface was observed.",
            ]
        )
        == 1
    )
    assert read_isolated_events(tmp_path) == []
