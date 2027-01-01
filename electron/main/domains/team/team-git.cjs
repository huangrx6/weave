'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const GIT_TIMEOUT = 30_000;

async function git(cwd, args, { allowFailure = false } = {}) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT,
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (allowFailure) return '';
    const message = error?.stderr?.toString().trim()
      || error?.stdout?.toString().trim()
      || error?.message
      || 'Git 操作失败';
    throw new Error(message);
  }
}

function assertNoGitOperation(directory) {
  const active = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  if (active.some(name => fs.existsSync(path.join(directory, name)))) {
    throw new Error('工作区有未完成的 Git 操作，请先处理再合入');
  }
}

async function commitWorktreeChanges(worktreePath, message, signal) {
  const status = (await git(worktreePath, ['status', '--porcelain'])).trim();
  if (!status) return false;
  signal?.throwIfAborted();
  await git(worktreePath, ['add', '-A']);
  signal?.throwIfAborted();
  await git(worktreePath, [
    '-c', 'user.name=Weave Team',
    '-c', 'user.email=team@pi-studio.local',
    'commit',
    '-m', message,
  ]);
  return true;
}

module.exports = { git, assertNoGitOperation, commitWorktreeChanges, GIT_TIMEOUT };
