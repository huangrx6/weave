'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { git, GIT_TIMEOUT } = require('./team-git.cjs');
const { target } = require('./team-delivery-authorization.cjs');

// Both cherry-pick and read-tree can overwrite ignored paths. Include
// ignored directories without walking through all of node_modules.
async function protectUntrackedPaths(root, from, to) {
  const [untracked, changes] = await Promise.all([
    git(root, ['ls-files', '--others', '--directory', '-z']),
    git(root, ['diff', '--no-renames', '--name-only', '-z', from, to]),
  ]);
  const paths = changes.split('\0').filter(Boolean);
  if (untracked.split('\0').some(file => file && paths.some(p => file === p ||
    file.startsWith(p + '/') || p.startsWith(file.endsWith('/') ? file : file + '/')))) {
    throw new Error('目标路径已有未跟踪或被忽略的文件，已保留原文件。');
  }
}

// Unlike "merge --ff-only", update-ref names the approved branch explicitly
// and compares its old value. Prepare holds Git's ref locks (including HEAD
// for the checked-out branch) while we verify the checkout and update files.
// Never reset or stash a user's index, even if the process dies between steps.
async function publishFastForward(root, { head, branch, tree, preparedSha }, recheck) {
  const ref = 'refs/heads/' + branch;
  await git(root, ['check-ref-format', ref]);
  const args = ['-C', root, 'update-ref', '-m', 'Weave local delivery', '--stdin'];
  const child = spawn('git', args, { timeout: GIT_TIMEOUT, windowsHide: true });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let failure = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { failure += chunk; });
  child.stdin.on('error', error => { failure ||= error.message; });
  const done = new Promise(resolve => {
    child.on('error', error => { failure ||= error.message; });
    child.once('close', resolve);
  });
  try {
    child.stdin.write('start\nupdate ' + ref + ' ' + preparedSha + ' ' + head + '\nprepare\n');
    let sent = false;
    for await (const line of lines) {
      if (line !== 'prepare: ok' || sent) continue;
      // read-tree requires an up-to-date stat cache even for clean files
      // after checkout-index or a timestamp-only change. Never stage content.
      await git(root, ['update-index', '--refresh']);
      const current = await target(root);
      if (current.branch !== branch || current.head !== head) throw new Error('目标分支或基线已变化。');
      await protectUntrackedPaths(root, head, preparedSha);
      recheck();
      if (child.exitCode !== null || child.killed) throw new Error('本地分支锁已失效。');
      await git(root, ['read-tree', '-m', '-u', head, preparedSha]);
      if ((await git(root, ['write-tree'])).trim() !== tree) throw new Error('暂存区已变化，请检查本地改动。');
      child.stdin.end('commit\n');
      sent = true;
    }
    if (await done !== 0 || !sent) throw new Error(failure.trim() || '无法更新原本地分支。');
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end('abort\n');
    await done;
    lines.close();
  }
}

module.exports = { publishFastForward, protectUntrackedPaths };
