import type { GitFile, GitSyncPreview } from '../../types/git-types';

export type ReviewGroup = 'conflict' | 'worktree' | 'index';
export function groupChanges(files: GitFile[], search = '') {
  const groups: Record<ReviewGroup, GitFile[]> = { conflict: [], worktree: [], index: [] };
  const query = search.trim().toLowerCase();
  for (const file of files) {
    if (query && ![file.path, file.previousPath].some(name => name?.toLowerCase().includes(query))) continue;
    if (file.conflict) groups.conflict.push(file);
    else {
      if (file.worktree !== ' ') groups.worktree.push(file);
      if (![' ', '?'].includes(file.index)) groups.index.push(file);
    }
  }
  return groups;
}

export const hasMarkers = (text: string) => /^(?:<{7,}|>{7,}|\|{7,})(?:\s|$)/m.test(text);

// Replace only the conflicted regions. Keep clean edits from both sides, including line endings.
export function conflictSides(text: string) {
  let state: 'outside' | 'ours' | 'base' | 'theirs' = 'outside';
  let ours = '', theirs = '', count = 0;
  for (const line of text.split(/(?<=\n)/)) {
    if (/^<<<<<<<(?:\s|$)/.test(line)) {
      if (state !== 'outside') return null;
      state = 'ours';
    } else if (/^\|{7}(?:\s|$)/.test(line)) {
      if (state !== 'ours') return null;
      state = 'base';
    } else if (/^=======\r?\n?$/.test(line) && state !== 'outside') {
      if (state !== 'ours' && state !== 'base') return null;
      state = 'theirs';
    } else if (/^>>>>>>>(?:\s|$)/.test(line)) {
      if (state !== 'theirs') return null;
      state = 'outside';
      count++;
    } else {
      if (state === 'outside' || state === 'ours') ours += line;
      if (state === 'outside' || state === 'theirs') theirs += line;
    }
  }
  return state === 'outside' && count ? { ours, theirs, count } : null;
}

export function syncBlock(p: GitSyncPreview) {
  if (p.operation === 'pull') {
    if (!p.incoming) return '当前分支已包含所有远程提交。';
    if (p.dirty) return '请先提交或贮藏工作区中的变更，再拉取。';
    if (p.outgoing && p.mergeMode === 'ff-only') return '分支已分叉，当前配置只允许快进。请先获取远程更新，再合并或变基。';
  } else {
    if (p.incoming) return '远程有本地尚未包含的提交，请先拉取。';
    if (!p.outgoing) return '没有需要推送的提交。';
  }
  return '';
}
