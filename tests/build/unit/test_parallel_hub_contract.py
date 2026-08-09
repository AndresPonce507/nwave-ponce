from pathlib import Path
from unittest.mock import MagicMock

from scripts.install.plugins.base import InstallContext
from scripts.install.plugins.opencode_skills_plugin import OpenCodeSkillsPlugin
from scripts.shared.agent_catalog import (
    build_ownership_map,
    detect_command_skills,
    load_public_agents,
)
from scripts.shared.skill_distribution import enumerate_skills, filter_public_skills


REPO_ROOT = Path(__file__).resolve().parents[3]


def test_deliver_surfaces_enforce_external_terminal_hub_contract() -> None:
    surfaces = [
        REPO_ROOT / "nWave" / "tasks" / "nw" / "deliver.md",
        REPO_ROOT / "nWave" / "skills" / "nw-deliver" / "SKILL.md",
    ]

    for surface in surfaces:
        content = surface.read_text(encoding="utf-8")
        normalized = " ".join(content.split())
        assert "agent_hub" in content
        assert "join_workspace" in content
        assert "dispatch_lane" in content
        assert "finish_lane" in content
        assert "renew_lane" in content
        assert "serial fallback" in content
        assert "five or more slices" in content
        assert "work-conserving" in content
        assert "wait_for_messages" in content
        assert "structured `{contract, lane}` envelope" in content
        assert "acknowledge_messages" in content
        assert "laneId" in content
        assert '"commit":"<40-character commit hash>"' in content
        assert '"status":"PASS"' in content
        assert "run_id" in content
        assert "depends_on" in content
        assert "lane_type: integration" in content
        assert "coordinator-failover status message" in content
        assert "rebuild the plan from `status`" in content
        assert "digital twin" in content
        assert "MUST NOT pause" in content
        assert "never separate hub leases" in content
        assert "Never invent filler work" in normalized
        assert "deferred JIT ATs" in normalized


def test_deliver_surfaces_require_a_persistent_bounded_coordinator_cadence() -> None:
    surfaces = [
        REPO_ROOT / "nWave" / "tasks" / "nw" / "deliver.md",
        REPO_ROOT / "nWave" / "skills" / "nw-deliver" / "SKILL.md",
    ]

    for surface in surfaces:
        content = surface.read_text(encoding="utf-8")
        cadence_start = content.index("Persistent coordinator control loop")
        cadence = " ".join(content[cadence_start:].split())

        for required in (
            "20 seconds or less",
            "`status` and `inbox`",
            "acknowledge_messages",
            "renew_lane",
            "dependency-ready",
            "disjoint",
            "Dispatch every ready legal lane",
            "Direct terminal prompting is a guarded fallback",
            "explicitly submit it",
            "Typing alone is not delivery",
            "active processing or a response",
            "Never submit an existing queued prompt",
            "No prompt-idle escape",
            "coordinator-idle-with-live-work",
            "MUST NOT end its turn",
            "immediate gate handoff",
            "all required integration gates are green",
        ):
            assert required in cadence, f"{surface} omits {required!r} from the cadence"

        assert cadence.index("`status` and `inbox`") < cadence.index(
            "acknowledge_messages"
        ) < cadence.index("renew_lane") < cadence.index("Dispatch every ready legal lane")


def test_deliver_command_skill_survives_public_distribution_filter() -> None:
    skills = REPO_ROOT / "nWave" / "skills"
    public_agents = load_public_agents(REPO_ROOT / "nWave")
    ownership = build_ownership_map(REPO_ROOT / "nWave" / "agents")
    filtered = filter_public_skills(
        enumerate_skills(skills),
        public_agents,
        ownership,
        detect_command_skills(skills),
    )
    assert "nw-deliver" in {entry.name for entry in filtered}


def test_actual_deliver_command_skill_installs_for_opencode(
    tmp_path, monkeypatch
) -> None:
    target_root = tmp_path / "opencode"
    monkeypatch.setenv("OPENCODE_CONFIG_DIR", str(target_root))
    context = InstallContext(
        claude_dir=tmp_path / ".claude",
        scripts_dir=REPO_ROOT / "scripts",
        templates_dir=REPO_ROOT / "nWave" / "templates",
        logger=MagicMock(),
        project_root=REPO_ROOT,
        framework_source=REPO_ROOT / "nWave",
        dev_mode=False,
    )

    result = OpenCodeSkillsPlugin().install(context)

    assert result.success is True
    installed = target_root / "skills" / "nw-deliver" / "SKILL.md"
    assert installed.is_file()
    installed_content = installed.read_text(encoding="utf-8")
    assert "agent_hub" in installed_content
    assert "join_workspace" in installed_content
    assert "run_id" in installed_content
    assert "structured `{contract, lane}` envelope" in installed_content
    assert "lane_type: integration" in installed_content


def test_all_public_skill_distribution_surfaces_detect_command_skills() -> None:
    surfaces = [
        REPO_ROOT / "scripts" / "build_plugin.py",
        REPO_ROOT / "scripts" / "install" / "plugins" / "codex_skills_plugin.py",
        REPO_ROOT
        / "scripts"
        / "install"
        / "plugins"
        / "opencode_skills_plugin.py",
    ]

    for surface in surfaces:
        content = surface.read_text(encoding="utf-8")
        assert "detect_command_skills" in content
        assert "command_skills = detect_command_skills" in content
        assert "ownership_map, command_skills" in content
