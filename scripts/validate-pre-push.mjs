import { execFileSync } from 'node:child_process';

const gitCommand = 'git';
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const useShell = process.platform === 'win32';

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

const branchName = run(gitCommand, ['branch', '--show-current']);
const isMainBranch = branchName === 'main';

console.log(
  isMainBranch
    ? 'Running full local validation for main before push.'
    : `Running changed-file local validation for branch "${branchName || 'detached-head'}".`,
);

const commands = isMainBranch
  ? [
      [npmCommand, ['run', 'lint:check']],
      [npmCommand, ['run', 'build']],
      [npmCommand, ['test', '--', '--runInBand']],
    ]
  : [[process.execPath, ['scripts/lint-changed-files.mjs']]];
for (const [command, args] of commands) {
  execFileSync(command, args, {
    cwd: process.cwd(),
    shell: useShell,
    stdio: 'inherit',
  });
}
