#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

const jobEnv = { ...process.env };
for (const inheritedGitVariable of [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_PREFIX',
  'GIT_WORK_TREE',
]) {
  delete jobEnv[inheritedGitVariable];
}

const jobs = [
  {
    name: 'lint',
    command: 'uv',
    args: ['run', '--extra', 'dev', 'ruff', 'check',
      'scripts/build_plugin.py',
      'scripts/install/install_nwave.py',
      'scripts/install/uninstall_nwave.py',
      'scripts/install/plugins/agent_hub_plugin.py',
      'scripts/install/plugins/codex_skills_plugin.py',
      'scripts/install/plugins/opencode_skills_plugin.py',
      'tests/build/unit/test_parallel_hub_contract.py',
      'tests/installer/unit/plugins/test_codex_skills_plugin.py',
      'tests/installer/unit/plugins/test_agent_hub_plugin.py',
      'tests/installer/unit/test_install_nwave_preflight.py'],
  },
  {
    name: 'syntax',
    command: 'uv',
    args: ['run', '--extra', 'dev', 'python', '-m', 'compileall', '-q',
      'scripts/build_plugin.py',
      'scripts/install/install_nwave.py',
      'scripts/install/uninstall_nwave.py',
      'scripts/install/plugins/agent_hub_plugin.py',
      'scripts/install/plugins/codex_skills_plugin.py',
      'scripts/install/plugins/opencode_skills_plugin.py'],
  },
  {
    name: 'tests',
    command: 'uv',
    args: ['run', '--extra', 'dev', 'pytest', '-q',
      'tests/installer/unit/test_install_nwave_preflight.py',
      'tests/installer/unit/plugins/test_agent_hub_plugin.py',
      'tests/build/unit/test_parallel_hub_contract.py',
      'tests/installer/unit/plugins/test_codex_skills_plugin.py',
      'tests/installer/unit/plugins/test_opencode_skills_plugin.py'],
  },
  {
    name: 'agent-hub-deps',
    command: 'npm',
    args: ['--prefix', 'agent-hub', 'ci', '--ignore-scripts'],
  },
  {
    name: 'agent-hub',
    command: 'npm',
    args: ['--prefix', 'agent-hub', 'test'],
  },
  {
    name: 'agent-hub-bootstrap',
    command: 'bash',
    args: ['agent-hub/tests/bootstrap-smoke.sh'],
  },
  {
    name: 'agent-hub-audit',
    command: 'npm',
    args: ['--prefix', 'agent-hub', 'audit', '--audit-level=high'],
  },
  {
    name: 'secrets',
    command: 'gitleaks',
    args: ['git', '--no-banner', '--redact', '--log-opts=-2'],
  },
];

if (process.argv.includes('--list')) {
  for (const job of jobs) console.log(`${job.name}: ${job.command} ${job.args.join(' ')}`);
  process.exit(0);
}

let failures = 0;
for (const job of jobs) {
  process.stdout.write(`[local-ci] ${job.name}\n`);
  const result = spawnSync(job.command, job.args, {
    cwd: process.cwd(),
    env: jobEnv,
    stdio: 'inherit',
  });
  if (result.status !== 0) failures += 1;
}

if (failures > 0) {
  process.stderr.write(`[local-ci] ${failures} job(s) failed\n`);
  process.exit(1);
}
process.stdout.write(`[local-ci] ${jobs.length}/${jobs.length} passed\n`);
