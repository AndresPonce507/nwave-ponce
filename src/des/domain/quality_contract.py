"""Quality-contract parsing for upgraded classic roadmaps.

The classic roadmap is the one artifact that reaches DISTILL, DELIVER, the
DES phase log, and the final integrity gate. Version 1 adds the small amount
of structure needed to make visual quality and source-blind examination real
gates without changing historical roadmaps.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


QUALITY_CONTRACT_VERSION = 1
UI_MANDATES = ("U1", "U2", "U3", "U4", "U5", "U6", "U7")
USER_VISIBLE = "user-visible"
NON_VISUAL = "non-visual"


@dataclass(frozen=True)
class StepQualityContract:
    step_id: str
    slice_id: str
    surface_classification: str
    charter_path: str | None
    u8_observation: str | None
    non_visual_rationale: str | None
    ui_checks: dict[str, list[str]]

    @property
    def is_visible(self) -> bool:
        return self.surface_classification == USER_VISIBLE


def quality_contract_is_enabled(roadmap: dict) -> bool:
    """True only for new roadmaps created by the upgraded classic workflow."""
    return roadmap.get("roadmap", {}).get("quality_contract_version") == QUALITY_CONTRACT_VERSION


def iter_steps(roadmap: dict) -> Iterable[dict]:
    """Yield nested classic roadmap step dictionaries in declaration order."""
    for phase in roadmap.get("phases", []):
        yield from phase.get("steps", [])


def step_contract(roadmap: dict, step_id: str) -> StepQualityContract | None:
    """Return one upgraded step contract, or ``None`` for a legacy roadmap."""
    if not quality_contract_is_enabled(roadmap):
        return None
    for step in iter_steps(roadmap):
        if step.get("id") != step_id:
            continue
        return StepQualityContract(
            step_id=step_id,
            slice_id=str(step.get("slice_id", "")),
            surface_classification=str(step.get("surface_classification", "")),
            charter_path=_optional_text(step.get("charter_path")),
            u8_observation=_optional_text(step.get("u8_observation")),
            non_visual_rationale=_optional_text(step.get("non_visual_rationale")),
            ui_checks=_ui_checks(step.get("ui_checks")),
        )
    raise ValueError(f"step {step_id!r} is not declared in roadmap.json")


def validate_quality_contract(roadmap: dict) -> list[tuple[str, str]]:
    """Return ``(path, message)`` errors for a v1 quality contract.

    Historical roadmaps deliberately return no errors. The version marker is
    the compatibility boundary, not an invitation to silently waive quality
    obligations for new work.
    """
    if not quality_contract_is_enabled(roadmap):
        return []

    errors: list[tuple[str, str]] = []
    for phase_index, phase in enumerate(roadmap.get("phases", [])):
        for step_index, step in enumerate(phase.get("steps", [])):
            path = f"phases[{phase_index}].steps[{step_index}]"
            step_id = str(step.get("id", ""))
            contract = StepQualityContract(
                step_id=step_id,
                slice_id=str(step.get("slice_id", "")),
                surface_classification=str(step.get("surface_classification", "")),
                charter_path=_optional_text(step.get("charter_path")),
                u8_observation=_optional_text(step.get("u8_observation")),
                non_visual_rationale=_optional_text(step.get("non_visual_rationale")),
                ui_checks=_ui_checks(step.get("ui_checks")),
            )
            if not contract.slice_id:
                errors.append((f"{path}.slice_id", "new roadmaps require a slice_id"))
            if contract.surface_classification not in {USER_VISIBLE, NON_VISUAL}:
                errors.append(
                    (
                        f"{path}.surface_classification",
                        "must be 'user-visible' or 'non-visual'",
                    )
                )
                continue
            if contract.is_visible:
                if not contract.charter_path:
                    errors.append(
                        (
                            f"{path}.charter_path",
                            "a user-visible step requires its source-blind charter",
                        )
                    )
                if not contract.u8_observation:
                    errors.append(
                        (
                            f"{path}.u8_observation",
                            "a user-visible step requires its U8 restraint observation",
                        )
                    )
                missing = [mandate for mandate in UI_MANDATES if mandate not in contract.ui_checks]
                if missing:
                    errors.append(
                        (
                            f"{path}.ui_checks",
                            f"missing executable checks for {', '.join(missing)}",
                        )
                    )
                for mandate, command in contract.ui_checks.items():
                    if mandate not in UI_MANDATES:
                        errors.append((f"{path}.ui_checks.{mandate}", "unknown UI mandate"))
                    elif not command:
                        errors.append(
                            (
                                f"{path}.ui_checks.{mandate}",
                                "must be a non-empty argv list",
                            )
                        )
            elif not contract.non_visual_rationale:
                errors.append(
                    (
                        f"{path}.non_visual_rationale",
                        "a non-visual step requires an explicit UI N/A rationale",
                    )
                )
    return errors


def _optional_text(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _ui_checks(value: object) -> dict[str, list[str]]:
    if not isinstance(value, dict):
        return {}
    result: dict[str, list[str]] = {}
    for mandate, command in value.items():
        if isinstance(mandate, str) and isinstance(command, list) and all(
            isinstance(part, str) for part in command
        ):
            result[mandate] = command
    return result
