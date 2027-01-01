import { useToast } from '../../shared/ui/Toast';
import type { MenuAction } from '../../shared/ui/ActionMenu';
import { Folder, GitBranch } from 'lucide-react';
import type { TeamThread, TeamThreadRuntimeLocation } from '../../types/team';
import { usesRoomDirectory } from './thread-studio-location';
import { copyTeamText } from './team-display';

export function threadIdentity(thread: TeamThread, location?: TeamThreadRuntimeLocation | null) {
  const kind = location?.kind || (thread.worktreeId ? 'worktree' : 'shared');
  const shared = usesRoomDirectory(thread);
  const missing = location?.hadMissingWorktree || ((shared || !!thread.worktreeId) && !location?.cwd);
  const pending = kind === 'worktree_pending' && !missing;
  const workspace = missing ? '工作树不可用' : pending ? '下轮新建工作树'
    : kind === 'worktree' ? shared ? '工作空间共享工作树' : '线程工作树' : '主工作区';
  const branch = missing ? thread.branchName : pending ? location?.baseBranch || thread.baseBranch : location?.branch || thread.branchName;
  const cwd = missing ? '' : location?.cwd || thread.workspace;
  const hint = `线程 #${thread.seqNo} · ${workspace}`;
  return { hint, branch, cwd, pending };
}

export function useThreadIdentityActions(identity: ReturnType<typeof threadIdentity>): MenuAction[] {
  const toast = useToast();
  const { branch, cwd, pending } = identity;
  const copy = async (value: string, name: string) => {
    if (await copyTeamText(value)) toast.info('已复制' + name);
    else toast.error('复制失败');
  };
  const branchName = pending ? '基准分支名' : '分支名';
  const pathName = pending ? '主目录路径' : '工作目录路径';
  const items: MenuAction[] = [];
  if (branch) items.push({ label: '复制' + branchName, description: branch, icon: GitBranch, run: () => void copy(branch, branchName) });
  if (cwd) items.push({ label: '复制' + pathName, description: cwd, icon: Folder, run: () => void copy(cwd, pathName) });
  return items;
}
