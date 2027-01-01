import type { GitBranchRef } from '../../types/git-types';

// Split one visible level only. Keep the original refs for every Git action.
export function splitBranchDirectory(items: readonly GitBranchRef[], currentBranch: string, prefix = '') {
  const candidates = new Map<string, GitBranchRef[]>();
  for (const branch of items) {
    const { name, remote } = branch;
    // A remote name alone (e.g. origin/) isn't a branch directory.
    const start = remote && !prefix ? name.indexOf('/') + 1 : prefix.length;
    const slash = name.indexOf('/', start);
    if (slash < 0 || (!remote && name === currentBranch)) continue;
    const path = name.slice(0, slash + 1);
    const siblings = candidates.get(path);
    if (siblings) siblings.push(branch);
    else candidates.set(path, [branch]);
  }

  const folders = [];
  const grouped = new Set<GitBranchRef>();
  for (const [path, children] of candidates) {
    if (children.length < 2) continue;
    folders.push({ path, children });
    for (const child of children) grouped.add(child);
  }
  return { branches: items.filter(branch => !grouped.has(branch)), folders };
}
