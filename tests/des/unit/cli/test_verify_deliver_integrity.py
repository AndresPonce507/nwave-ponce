"""Unit tests for verify_deliver_integrity CLI step extraction and log parsing."""

import json
import sys

from des.cli.verify_deliver_integrity import (
    _extract_step_ids,
    _parse_execution_log,
    main,
)


class TestExtractStepIds:
    """Tests for _extract_step_ids supporting both roadmap formats."""

    def test_flat_format_with_step_id_key(self):
        """Flat roadmap with top-level 'steps' using 'step_id' keys."""
        roadmap = {
            "steps": [
                {"step_id": "01-01", "name": "First"},
                {"step_id": "01-02", "name": "Second"},
            ]
        }
        assert _extract_step_ids(roadmap) == ["01-01", "01-02"]

    def test_flat_format_with_id_key(self):
        """Flat roadmap with top-level 'steps' using 'id' keys."""
        roadmap = {
            "steps": [
                {"id": "01-01"},
                {"id": "02-01"},
            ]
        }
        assert _extract_step_ids(roadmap) == ["01-01", "02-01"]

    def test_nested_format_with_phases(self):
        """Nested roadmap with 'phases' containing 'steps'."""
        roadmap = {
            "phases": [
                {
                    "phase_id": "01",
                    "steps": [
                        {"step_id": "01-01"},
                        {"step_id": "01-02"},
                    ],
                },
                {
                    "phase_id": "02",
                    "steps": [
                        {"step_id": "02-01"},
                    ],
                },
            ]
        }
        assert _extract_step_ids(roadmap) == ["01-01", "01-02", "02-01"]

    def test_nested_format_with_id_key(self):
        """Nested roadmap using 'id' instead of 'step_id'."""
        roadmap = {
            "phases": [
                {
                    "phase_id": "01",
                    "steps": [{"id": "01-01"}],
                },
            ]
        }
        assert _extract_step_ids(roadmap) == ["01-01"]

    def test_empty_roadmap_returns_empty(self):
        """Roadmap with no steps or phases returns empty list."""
        assert _extract_step_ids({}) == []

    def test_phases_with_no_steps_returns_empty(self):
        """Phases without steps key returns empty list."""
        roadmap = {"phases": [{"phase_id": "01"}]}
        assert _extract_step_ids(roadmap) == []

    def test_flat_format_takes_priority(self):
        """If both 'steps' and 'phases' exist, flat 'steps' wins."""
        roadmap = {
            "steps": [{"step_id": "flat-01"}],
            "phases": [
                {"steps": [{"step_id": "nested-01"}]},
            ],
        }
        assert _extract_step_ids(roadmap) == ["flat-01"]


class TestParseExecutionLog:
    """Tests for _parse_execution_log supporting v2.0 and v3.0 formats."""

    def test_v2_pipe_format(self):
        """v2.0 pipe-delimited format: 'step|phase|status|data|ts'."""
        log = {
            "events": [
                "01-01|PREPARE|EXECUTED|PASS|2026-01-01T00:00:00Z",
                "01-01|GREEN|EXECUTED|PASS|2026-01-01T00:01:00Z",
            ]
        }
        result = _parse_execution_log(log)
        assert result == {"01-01": ["PREPARE", "GREEN"]}

    def test_v3_structured_format(self):
        """v3.0 structured dict format: {sid, p, s, d, t}."""
        log = {
            "events": [
                {"sid": "02-01", "p": "PREPARE", "s": "EXECUTED", "d": "PASS"},
                {"sid": "02-01", "p": "COMMIT", "s": "EXECUTED", "d": "PASS"},
            ]
        }
        result = _parse_execution_log(log)
        assert result == {"02-01": ["PREPARE", "COMMIT"]}

    def test_mixed_formats(self):
        """Log with both v2.0 and v3.0 events."""
        log = {
            "events": [
                "01-01|PREPARE|EXECUTED|PASS|2026-01-01T00:00:00Z",
                {"sid": "01-01", "p": "GREEN", "s": "EXECUTED", "d": "PASS"},
            ]
        }
        result = _parse_execution_log(log)
        assert result == {"01-01": ["PREPARE", "GREEN"]}

    def test_empty_events(self):
        """Empty events list returns empty dict."""
        assert _parse_execution_log({"events": []}) == {}

    def test_no_events_key(self):
        """Missing events key returns empty dict."""
        assert _parse_execution_log({}) == {}


class TestMainArgvParameter:
    """Tests for main() accepting optional argv parameter (step 01-02)."""

    def test_main_accepts_argv_parameter_exits_2_for_nonexistent_path(self):
        """main(argv=[path]) returns 2 for nonexistent project dir, without patching sys.argv."""
        result = main(argv=["/tmp/nonexistent_nwave_test_dir"])
        assert result == 2

    def test_main_sys_argv_fallback_preserved(self, monkeypatch):
        """main() with no args falls back to sys.argv; nonexistent path returns 2."""
        monkeypatch.setattr(sys, "argv", ["prog", "/tmp/nonexistent_nwave_test_dir"])
        result = main()
        assert result == 2

    def test_main_accepts_complete_isolated_lane_evidence(self, tmp_path):
        """Merged worktree evidence verifies without rewriting one shared log."""
        from des.application.execution_event_store import append_isolated_event
        from des.domain.tdd_schema import TDDSchemaLoader

        roadmap = {
            "roadmap": {
                "project_id": "parallel-demo",
                "created_at": "2026-08-09T00:00:00Z",
                "total_steps": 1,
                "phases": 1,
            },
            "phases": [
                {
                    "id": "01",
                    "name": "Parallel lane",
                    "steps": [
                        {
                            "id": "01-01",
                            "name": "Ship one outcome",
                            "criteria": ["The observable outcome is green"],
                        }
                    ],
                }
            ],
        }
        (tmp_path / "roadmap.json").write_text(json.dumps(roadmap))
        (tmp_path / "execution-log.json").write_text(
            json.dumps({"schema_version": "3.0", "feature_id": "parallel-demo", "events": []})
        )
        for phase in TDDSchemaLoader().load().tdd_phases:
            append_isolated_event(
                tmp_path,
                {
                    "sid": "01-01",
                    "p": phase,
                    "s": "EXECUTED",
                    "d": "PASS",
                    "t": "2026-08-09T00:00:00Z",
                },
            )

        assert main(argv=[str(tmp_path)]) == 0
