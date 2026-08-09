#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

const jobs = [
  {
    name: 'lint',
    command: 'uv',
    args: ['run', 'ruff', 'check',
      'scripts/build_plugin.py',
      'scripts/install/install_nwave.py',
      'scripts/install/plugins/codex_skills_plugin.py',
      'scripts/install/plugins/opencode_skills_plugin.py',
      'tests/build/unit/test_parallel_hub_contract.py',
      'tests/installer/unit/plugins/test_codex_skills_plugin.py',
      'tests/installer/unit/test_install_nwave_preflight.py'],
  },
  {
    name: 'syntax',
    command: 'uv',
    args: ['run', 'python', '-m', 'compileall', '-q',
      'scripts/build_plugin.py',
      'scripts/install/install_nwave.py',
      'scripts/install/plugins/codex_skills_plugin.py',
      'scripts/install/plugins/opencode_skills_plugin.py'],
  },
  {
    name: 'tests',
    command: 'uv',
    args: ['run', 'pytest', '-q',
      'tests/installer/unit/test_install_nwave_preflight.py',
      'tests/build/unit/test_parallel_hub_contract.py',
      'tests/installer/unit/plugins/test_codex_skills_plugin.py',
      'tests/installer/unit/plugins/test_opencode_skills_plugin.py'],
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
  const result = spawnSync(job.command, job.args, { cwd: process.cwd(), stdio: 'inherit' });
  if (result.status !== 0) failures += 1;
}

if (failures > 0) {
  process.stderr.write(`[local-ci] ${failures} job(s) failed\n`);
  process.exit(1);
}
process.stdout.write(`[local-ci] ${jobs.length}/${jobs.length} passed\n`);
