"""Translate nWave's host-specific prose into Codex-native instructions.

The canonical nWave assets are authored for Claude Code.  Codex uses a
different skill path, project instruction file, skill invocation syntax, and
multi-agent tool surface.  This module is the single translation boundary used
by both the Codex skill and Codex agent installers.
"""

from __future__ import annotations

import re

from scripts.shared.platform_contracts import CODEX_PATH_REWRITES


_SPAWN_CALL_START = re.compile(r"^(?P<indent>\s*)(?:Task|Agent)\(\s*$")
_SLASH_SKILL = re.compile(r"(?<![\w.])/(nw-[a-z0-9][a-z0-9-]*)")
_NON_TASK_NAME = re.compile(r"[^a-z0-9]+")
_LEGACY_CLAUDE_MODEL = re.compile(
    r"\b(?:haiku|sonnet|opus(?:\s+4\.6)?)\b", re.IGNORECASE
)


def _task_name_from_description(value: str) -> str:
    """Return a valid, stable Codex ``spawn_agent.task_name`` placeholder."""
    raw = value.split("#", 1)[0].strip().rstrip(",").strip()
    raw = re.sub(r"^[furbFURB]+(?=['\"])", "", raw)
    raw = raw.strip("'\"")
    raw = raw.replace("{", " ").replace("}", " ")
    task_name = _NON_TASK_NAME.sub("_", raw.lower()).strip("_")
    if not task_name:
        return "nwave_subtask"
    if task_name[0].isdigit():
        task_name = f"nwave_{task_name}"
    return task_name[:64].rstrip("_")


def _translate_spawn_calls(content: str) -> str:
    """Convert Claude ``Task``/``Agent`` examples to ``spawn_agent`` calls."""
    translated: list[str] = []
    in_spawn_call = False

    for line in content.splitlines(keepends=True):
        start = _SPAWN_CALL_START.match(line.rstrip("\r\n"))
        if start:
            newline = "\r\n" if line.endswith("\r\n") else "\n"
            translated.append(f"{start.group('indent')}spawn_agent({newline}")
            in_spawn_call = True
            continue

        if in_spawn_call:
            stripped = line.strip()
            indent = line[: len(line) - len(line.lstrip())]
            newline = "\r\n" if line.endswith("\r\n") else "\n"

            if stripped.startswith("subagent_type="):
                line = line.replace("subagent_type=", "agent_type=", 1)
            elif stripped.startswith("prompt="):
                line = line.replace("prompt=", "message=", 1)
            elif stripped.startswith("description="):
                value = stripped.removeprefix("description=")
                task_name = _task_name_from_description(value)
                line = f'{indent}task_name="{task_name}",{newline}'
            elif stripped.startswith(("model=", "max_turns=")):
                # Named nWave Codex agents own their model through their TOML
                # registration. Codex has no per-dispatch max-turn contract.
                continue

            if stripped == ")":
                in_spawn_call = False

        translated.append(line)

    result = "".join(translated)
    # Also translate compact or prose examples where the call opener is not on
    # its own line. Structured multi-line calls were handled above.
    result = re.sub(r"\b(?:Task|Agent)\(", "spawn_agent(", result)
    result = result.replace("subagent_type=", "agent_type=")
    return result


def translate_codex_content(content: str) -> str:
    """Return Codex-native nWave prose without mutating canonical assets.

    The transform intentionally runs only during Codex installation. Claude
    Code and OpenCode continue to receive their existing source contracts.
    """
    result = content

    # Agent sources use an extra ``nw/`` directory and Markdown extension;
    # Codex agent registrations are flat TOML files.
    result = re.sub(
        r"~/.claude/agents/nw/(nw-[a-z0-9-]+)\.md",
        r"~/.codex/agents/\1.toml",
        result,
    )

    for source_prefix, target_prefix in CODEX_PATH_REWRITES:
        result = result.replace(source_prefix, target_prefix)

    result = result.replace("CLAUDE.md", "AGENTS.md")
    result = result.replace("main Claude instance", "main Codex agent")
    result = result.replace("Main Claude instance", "Main Codex agent")
    result = _LEGACY_CLAUDE_MODEL.sub(
        "gpt-5.6-terra at high reasoning", result
    )

    result = _translate_spawn_calls(result)

    result = re.sub(r"\bTaskCreate\b", "update_plan", result)
    result = re.sub(r"\bTaskUpdate\b", "update_plan", result)
    result = re.sub(r"\bTaskList\b", "update_plan", result)
    result = re.sub(r"\bTaskGet\b", "update_plan", result)
    result = re.sub(r"\bTask tool\b", "`spawn_agent` tool", result)
    result = re.sub(r"\bAgent tool\b", "`spawn_agent` tool", result)
    result = result.replace("Task prompt", "spawned-agent message")
    result = result.replace("Agent prompt", "spawned-agent message")
    result = result.replace("Task invocation", "subagent invocation")
    result = result.replace("Agent invocation", "subagent invocation")

    result = re.sub(
        r"(?m)^\| `agent_model` \|.*\|$",
        "| `agent_model` | Named nWave agents use the model in their registered "
        "TOML. Do not pass a model override to `spawn_agent`. |",
        result,
    )
    result = re.sub(
        r"(?m)^\| `reviewer_model` \|.*\|$",
        "| `reviewer_model` | If `\"skip\"`, skip review; otherwise use the "
        "reviewer's registered TOML model and do not pass a dispatch override. |",
        result,
    )
    result = re.sub(
        r"(?m)^(- \*\*`reviewer_model`\*\*:).*$",
        r"\1 If `\"skip\"`, skip review; otherwise use the reviewer's registered "
        "TOML model and do not pass a dispatch override.",
        result,
    )
    result = result.replace(
        "restart with higher `max_turns`",
        "call `spawn_agent` with a fresh, narrower task message",
    )

    result = result.replace(
        "Wait for all agents",
        "Call `wait_agent` until all agents finish",
    )
    result = result.replace(
        "Wait for the complete batch",
        "Call `wait_agent` until the complete batch finishes",
    )
    result = result.replace(
        "After all three reviewers return",
        "Call `wait_agent` until all three reviewers return",
    )
    result = re.sub(
        r"(?i)\bre-dispatch a NEW agent\b",
        "call `spawn_agent` for a NEW agent",
        result,
    )
    result = re.sub(
        r"(?i)\bre-dispatch\b",
        "use `followup_task` to re-dispatch",
        result,
    )

    # Codex invokes installed skills by name, not as Claude slash commands.
    result = _SLASH_SKILL.sub(r"$\1", result)
    return result
