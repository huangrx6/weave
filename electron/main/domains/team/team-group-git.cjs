'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { acquireManagedWorktree, discardManagedWorktree, inspectManagedWorktree, repositoryInfo } = require('../subagents/index.cjs');
const { git, assertNoGitOperation } = require('./team-git.cjs');
const { checkedSnapshot, withRepositoryDelivery } = require('./team-worktree.cjs');

// A handoff between review and publication. The object, Git paths and managed
// worktree id stay in the main process. Never accept a renderer-supplied tree.
const PREFIX = 'team-integration-';
const preparedCommits = new WeakMap();
const isObjectId = id => typeof id === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id);

async function target(root) {
  const [gitDir, commonDir, ref, head] = await Promise.all([
    git(root, ['rev-parse', '--absolute-git-dir']),
    git(root, ['rev-parse', '--git-common-dir']),
    git(root, ['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true }),
    git(root, ['rev-parse', '--verify', 'HEAD']),
  ]);
  const directory = fs.realpathSync(gitDir.trim());
  if (directory !== fs.realpathSync(path.resolve(root, commonDir.trim())) || !ref.startsWith('refs/heads/')) {
    throw new Error('整组验收需要在主工作区的本地分支中进行');
  }
  return { directory, branch: ref.trim().slice('refs/heads/'.length), head: head.trim() };
}

async function checkTarget(candidate, readyToMerge = false) {
  const { root, branch, head } = candidate;
  const current = await target(root);
  if (current.branch !== branch || current.head !== head) {
    throw new Error('目标分支或提交已变化，请重新集成验收');
  }
  if (!readyToMerge) return;
  assertNoGitOperation(current.directory);
  if (await git(root, ['--no-optional-locks', 'status', '--porcelain', '-z', '-uall', '--ignore-submodules=none'])) {
    throw new Error('目标分支有未提交的本地改动，请先处理再合入。已保留工作区和暂存区。');
  }
}

function ownedRecord(candidate) {
  if (!candidate?.worktreeId?.startsWith(PREFIX)) throw new Error('候选工作树标识无效');
  const record = getStudioDatabase().getManagedWorktree(candidate.worktreeId);
  if (!record || record.path !== candidate.cwd || record.repositoryRoot !== candidate.root
      || record.parentConversationId !== 'team-integration:' + candidate.root || record.baseCommit !== candidate.head
      || record.branchName) throw new Error('候选工作树已失效，请重新集成验收');
  return record;
}

async function checkContent(candidate, freshSnapshot) {
  const record = ownedRecord(candidate);
  const { cwd, tree, head } = candidate;
  const stale = () => new Error('候选内容、暂存区或工作树已变化，请重新集成验收');
  if (record.status !== 'active' || !fs.lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw stale();
  // Inspect the files through a fresh, independent index. The real index can
  // hide files via flags, contain forced ignored entries or be reset by tests.
  const snapshot = freshSnapshot || await inspectManagedWorktree(record.id, { includePatch: true, includeSize: false });
  if (snapshot.inspectionError || !snapshot.changed || snapshot.patch !== candidate.diff.patch) throw stale();
  const [ref, current, staged] = await Promise.all([
    git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true }),
    git(cwd, ['rev-parse', '--verify', 'HEAD']),
    git(cwd, ['write-tree']),
  ]);
  if (ref || current.trim() !== (preparedCommits.get(candidate) || head) || staged.trim() !== tree) throw stale();
}

async function checkGroupCandidate(candidate) {
  await checkContent(candidate);
  await checkTarget(candidate);
  return true;
}

async function preparedCommit(cwd, { head, tree }, ref) {
  if (![head, tree].every(isObjectId) || (ref !== 'HEAD' && !isObjectId(ref))) {
    throw new Error('候选 Git 版本无效');
  }
  const revision = (await git(cwd, ['--no-replace-objects', 'log', '-1', '--format=%H %T %P', ref])).trim().split(' ');
  if (revision.length !== 3 || revision[1] !== tree || revision[2] !== head || (ref !== 'HEAD' && ref !== revision[0])) {
    throw new Error('实际提交与已验收的整组代码不一致，未合入目标分支');
  }
  return revision[0];
}

// Restoring an approval must not let today's files replace yesterday's reviewed
// version. Reconstruct the diff from the registered worktree and pin it to the
// original tree object before exposing the files or allowing publication.
async function loadGroupCandidate(record, { branch, head, tree, preparedSha }, { forCleanup = false } = {}) {
  const candidate = {
    root: record.repositoryRoot, branch, head, tree, cwd: record.path, worktreeId: record.id,
  };
  ownedRecord(candidate);
  if (![head, tree].every(isObjectId)) throw new Error('候选 Git 版本无效');
  if (preparedSha) {
    if (!isObjectId(preparedSha)) throw new Error('待合入提交无效');
    preparedCommits.set(candidate, await preparedCommit(candidate.cwd, candidate, preparedSha));
  }
  const snapshot = await inspectManagedWorktree(record.id, { includePatch: true, includeSize: false });
  if (snapshot.inspectionError || !snapshot.changed || !snapshot.patch) {
    throw new Error(snapshot.inspectionError || '候选没有可合入的代码改动，请重新集成验收');
  }
  const patch = await git(candidate.cwd, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-color', '--no-renames', head + '^{tree}', tree]);
  if (patch !== snapshot.patch) throw new Error('候选实际内容与验收版本不一致，请重新集成验收');
  candidate.diff = {
    branchName: '整组候选', baseBranch: branch, status: 'ready', changed: true,
    files: snapshot.files, patch, changedFiles: snapshot.changedFiles,
    totalAdded: snapshot.totalAdded, totalRemoved: snapshot.totalRemoved,
  };
  await checkContent(candidate, snapshot);
  if (!forCleanup) await checkTarget(candidate);
  return candidate;
}

async function restoreGroupCandidate(saved) {
  const record = getStudioDatabase().getManagedWorktree(saved.worktreeId);
  if (!record || record.status !== 'active') throw new Error('候选工作树已失效，请重新集成验收');
  return loadGroupCandidate(record, saved);
}

// Git's fast-forward and the SQLite receipt cannot be one transaction. Check
// the original local branch, not the current HEAD or just the detached commit.
// A published receipt can be recovered even if the checkout was since removed.
async function inspectGroupPublication(workspace, saved) {
  const { branch, preparedSha: sha } = saved;
  const result = status => ({ status, sha, branch });
  if (!isObjectId(sha) || typeof branch !== 'string' || !branch) return result('stale');
  const { repositoryRoot } = await repositoryInfo(workspace);
  const ref = 'refs/heads/' + branch;
  await git(repositoryRoot, ['check-ref-format', ref]);
  await preparedCommit(repositoryRoot, saved, sha);
  const refs = await git(repositoryRoot, ['--no-replace-objects', 'for-each-ref', '--contains=' + sha, '--format=%(refname)', ref]);
  if (refs.split('\n').includes(ref)) return result('published');
  try {
    const candidate = await restoreGroupCandidate(saved);
    return result(candidate.root === repositoryRoot ? 'prepared' : 'stale');
  } catch {
    return result('stale');
  }
}

async function discardGroupCandidate(candidate, { force = false } = {}) {
  try {
    // On restart, the target branch may already have advanced. Clean up a
    // stale candidate only if its own contents still match the original tree.
    const fromRecord = !candidate?.cwd && candidate?.worktreeId?.startsWith(PREFIX);
    if (fromRecord) {
      const record = getStudioDatabase().getManagedWorktree(candidate.worktreeId);
      if (!record || record.status === 'discarded' || record.status === 'removed') return { removed: true };
      candidate = await loadGroupCandidate(record, candidate, { forCleanup: true });
    }
    const record = ownedRecord(candidate);
    if (record.status === 'discarded' || record.status === 'removed') return { removed: true };
    if (!force && !fromRecord) await checkContent(candidate);
    if (!force && await git(candidate.cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])) {
      return { removed: false, reason: '候选工作树还包含被 Git 忽略的文件，已保留供检查' };
    }
    await discardManagedWorktree(record.id, { force: true, missingOk: true });
    return { removed: true };
  } catch (error) {
    return { removed: false, reason: error.message };
  }
}

async function applySource(candidate, source) {
  const snapshot = await checkedSnapshot({ ...source, displayState: 'ready' }, source.revision);
  if (snapshot.repositoryRoot !== candidate.root || source.baseBranch !== candidate.branch) {
    throw new Error('成员和目标不在同一仓库或分支，无法集成');
  }
  // Write the patch outside any checkout. It includes blob ids, modes and
  // binary deltas. --3way allows disjoint edits even after the base advanced.
  // The detached index accumulates changes without committing worker branches.
  const patchFile = path.join(path.dirname(candidate.cwd), randomUUID() + '.patch');
  const handle = await fs.promises.open(patchFile, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(snapshot.patch);
    } finally {
      await handle.close();
    }
    await git(candidate.cwd, ['apply', '--3way', '--index', '--whitespace=nowarn', '--', patchFile]);
  } catch (error) {
    const conflicts = (await git(candidate.cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
    const reason = conflicts.length ? '文件冲突：' + conflicts.slice(0, 6).join('、') : error.message.slice(0, 500);
    throw new Error('无法集成「' + source.title + '」的改动，' + reason);
  } finally {
    await fs.promises.unlink(patchFile);
  }
}

async function buildGroupCandidate(workspace, sources) {
  if (!sources?.length) throw new Error('没有可集成的成员改动');
  const { repositoryRoot: root } = await repositoryInfo(workspace);
  const { branch, head } = await target(root);
  const record = await acquireManagedWorktree('', {
    id: PREFIX + randomUUID(), name: 'team-integration', workspace: root,
    parentConversationId: 'team-integration:' + root, limit: 32,
  });
  const candidate = { root, branch, head, cwd: record.path, worktreeId: record.id };
  try {
    if (record.baseCommit !== head) throw new Error('目标提交已变化，请重新集成验收');
    if (await git(candidate.cwd, ['status', '--porcelain', '-z', '-uall'])) {
      throw new Error('新候选工作树已有其他改动，无法集成');
    }
    for (const source of sources) await applySource(candidate, source);
    const tree = (await git(candidate.cwd, ['write-tree'])).trim();
    return await loadGroupCandidate(record, { branch, head, tree });
  } catch (error) {
    // The private construction directory has not yet been handed to any user,
    // agent or verification command. Dispose even if git apply left conflicts.
    await discardManagedWorktree(record.id, { force: true, missingOk: true });
    throw error;
  }
}

async function mergeGroupCandidate(candidate, message, validate, onPrepared) {
  if (typeof validate !== 'function') throw new Error('缺少整组验收确认');
  const { root, branch, cwd } = candidate;
  return withRepositoryDelivery(root, async () => {
    const guard = async () => {
      if (await validate() === false) throw new Error('验收已失效，请重新确认');
      await checkContent(candidate);
      await checkTarget(candidate, true);
    };
    await guard();
    // Run the repository's commit hooks in the isolated checkout. A hook that
    // modifies files or the index must never alter the version the user saw.
    let sha = preparedCommits.get(candidate);
    if (!sha) {
      await git(cwd, ['-c', 'user.name=Weave Team', '-c', 'user.email=team@pi-studio.local',
        'commit', '--quiet', '-m', message || '合入整组变更']);
      sha = await preparedCommit(cwd, candidate, 'HEAD');
      preparedCommits.set(candidate, sha);
    }
    if (onPrepared && await onPrepared(sha) === false) throw new Error('未能保存待合入提交，已停止合入');
    await guard();
    // No stash, reset, partial staging or merge commit in the main checkout.
    // Explicitly protect ignored files that would otherwise be overwritten.
    await git(root, ['merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', '--no-edit', '--no-stat', sha]);
    const published = await target(root);
    if (published.head !== sha || published.branch !== branch) {
      throw new Error('合入后目标分支与预期不一致，请先核对本地 Git 历史');
    }
    return { sha, branch };
  });
}

module.exports = {
  buildGroupCandidate, restoreGroupCandidate, checkGroupCandidate, mergeGroupCandidate, discardGroupCandidate, inspectGroupPublication,
};
