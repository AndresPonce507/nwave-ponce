"""Append-only event shards for safe parallel classic delivery lanes.

Classic nWave stored every phase event in one ``execution-log.json`` file. That
made independent roadmap steps unsafe to run in parallel: each agent performed
the same read-modify-write and the last write could erase another agent's
evidence. An isolated lane writes one immutable JSON file per phase event under
``.execution-events/<step-id>/`` instead. Different steps therefore never
touch the same tracked path and Git merges their evidence without a JSON
conflict. Legacy inline events remain readable for existing projects.
"""

from __future__ import annotations

import json
import re
import tempfile
import uuid
from pathlib import Path


_STEP_ID = re.compile(r"^[0-9]{2}-[0-9]{2}$")
_EVENTS_DIRECTORY = ".execution-events"


def append_isolated_event(project_dir: Path, entry: dict[str, object]) -> Path:
    """Atomically append an event as a conflict-free per-step shard.

    The caller must already have validated ``entry``. A malformed step id is
    refused rather than becoming a path traversal or an unmergeable filename.
    """
    step_id = str(entry.get("sid", ""))
    if not _STEP_ID.fullmatch(step_id):
        raise ValueError(
            f"invalid step id {step_id!r}; expected NN-NN for an isolated lane"
        )

    event_dir = project_dir / _EVENTS_DIRECTORY / step_id
    event_dir.mkdir(parents=True, exist_ok=True)
    target = event_dir / f"{uuid.uuid4().hex}.json"

    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        dir=event_dir,
        prefix=".pending-",
        suffix=".json",
        delete=False,
    ) as handle:
        json.dump(entry, handle, sort_keys=True)
        handle.write("\n")
        temporary = Path(handle.name)

    temporary.replace(target)
    return target


def read_isolated_events(project_dir: Path) -> list[dict[str, object]]:
    """Read every isolated-lane event, refusing malformed evidence loudly."""
    event_root = project_dir / _EVENTS_DIRECTORY
    if not event_root.exists():
        return []

    events: list[dict[str, object]] = []
    for event_path in sorted(event_root.glob("*/*.json")):
        try:
            event = json.loads(event_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError(
                f"cannot read isolated execution event {event_path}: {exc}"
            ) from exc
        if not isinstance(event, dict):
            raise ValueError(
                f"isolated execution event {event_path} must be a JSON object"
            )
        events.append(event)
    return events

