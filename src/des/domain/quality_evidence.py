"""Evidence checks for the upgraded classic UI and source-blind gates.

The functions are deliberately small and data-only. CLI adapters own command
execution and filesystem access; this module decides whether recorded evidence
is sufficient to let a user-visible step commit.
"""

from __future__ import annotations

from collections.abc import Iterable

from des.domain.quality_contract import StepQualityContract, UI_MANDATES


def completed_green_event(events: Iterable[dict[str, object]], step_id: str) -> bool:
    """Return whether production GREEN has been recorded for ``step_id``."""
    return any(
        event.get("sid") == step_id
        and event.get("p") == "GREEN"
        and event.get("s") == "EXECUTED"
        and event.get("d") == "PASS"
        for event in events
    )


def visible_evidence_errors(
    contract: StepQualityContract,
    events: Iterable[dict[str, object]],
    charter_seal: str,
) -> list[str]:
    """Return missing proof that blocks COMMIT for one visible step."""
    if not contract.is_visible:
        return []

    step_events = [event for event in events if event.get("sid") == contract.step_id]
    ui_passed = any(
        event.get("p") == "UI_CHECKS"
        and event.get("d") == "PASS"
        and set(event.get("mandates", [])) == set(UI_MANDATES)
        for event in step_events
    )
    examined = any(
        event.get("p") == "EXAMINE"
        and event.get("d") == "PASS"
        and event.get("charter_seal") == charter_seal
        and event.get("u8_observation") == contract.u8_observation
        for event in step_events
    )
    errors: list[str] = []
    if not ui_passed:
        errors.append("no PASS evidence for all U1-U7 UI mandates")
    if not examined:
        errors.append("no current PASS source-blind examination verdict with the U8 observation")
    return errors
