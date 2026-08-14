"""Behavior tests for translating nWave's Claude-native prose to Codex."""

from __future__ import annotations

from scripts.shared.codex_content_translation import translate_codex_content


def test_translates_agent_dispatch_and_progress_tracking_to_codex_tools() -> None:
    source = """At the start, create tasks using TaskCreate.

```python
Task(
    subagent_type="nw-software-crafter",
    model=rigor_agent_model,
    max_turns=45,
    prompt="Implement the slice",
    description="Implement account slice",
)
```
Use the Task tool again if review fails.
"""

    translated = translate_codex_content(source)

    assert "TaskCreate" not in translated
    assert "Task(" not in translated
    assert "Task tool" not in translated
    assert "model=rigor_agent_model" not in translated
    assert "max_turns=45" not in translated
    assert "update_plan" in translated
    assert "spawn_agent(" in translated
    assert 'agent_type="nw-software-crafter"' in translated
    assert 'message="Implement the slice"' in translated
    assert 'task_name="implement_account_slice"' in translated


def test_translates_parallel_agent_flow_and_waiting_to_codex_tools() -> None:
    source = """Use the Agent tool three times in a single response.

Agent(
    subagent_type="nw-product-owner-reviewer",
    prompt="Review requirements",
    description="PO review",
)

Wait for all agents, then re-dispatch rejecting reviewers.
"""

    translated = translate_codex_content(source)

    assert "Agent(" not in translated
    assert "Agent tool" not in translated
    assert "spawn_agent(" in translated
    assert 'agent_type="nw-product-owner-reviewer"' in translated
    assert 'task_name="po_review"' in translated
    assert "wait_agent" in translated
    assert "followup_task" in translated


def test_translates_named_agent_model_and_retry_contracts() -> None:
    source = """| `agent_model` | Pass as `model` parameter to all Task tool invocations. |
| `reviewer_model` | Pass as `model` parameter to reviewer Task invocations. If `"skip"`, skip review. |
Timeout recovery: restart with higher `max_turns`.
Missing phase: RE-DISPATCH a NEW agent. Re-dispatch the same reviewer after fixes.
After all three reviewers return, apply the AND gate.
"""

    translated = translate_codex_content(source)

    assert "Pass as `model` parameter" not in translated
    assert "max_turns" not in translated
    assert "registered TOML" in translated
    assert "spawn_agent" in translated
    assert "followup_task" in translated
    assert "wait_agent" in translated


def test_translates_codex_paths_truth_file_and_skill_invocations() -> None:
    source = """Read project CLAUDE.md and ~/.claude/skills/nw-deliver/SKILL.md.
Inspect ~/.claude/agents/nw/nw-software-crafter.md.
Continue through /nw-distill and /nw-deliver.
You (main Claude instance) coordinate the flow.
"""

    translated = translate_codex_content(source)

    assert "CLAUDE.md" not in translated
    assert "~/.claude/" not in translated
    assert "Continue through /nw-distill" not in translated
    assert "and /nw-deliver" not in translated
    assert "AGENTS.md" in translated
    assert "~/.agents/skills/nw-deliver/SKILL.md" in translated
    assert "~/.codex/agents/nw-software-crafter.toml" in translated
    assert "$nw-distill" in translated
    assert "$nw-deliver" in translated
    assert "main Codex agent" in translated


def test_translates_legacy_claude_model_labels_to_terra_high() -> None:
    source = """Run all reviewers on Haiku for cost efficiency.
Use sonnet for the agent and opus for the deepest review.
"""

    translated = translate_codex_content(source)

    assert "Haiku" not in translated
    assert "sonnet" not in translated
    assert "opus" not in translated
    assert translated.count("gpt-5.6-terra at high reasoning") == 3
