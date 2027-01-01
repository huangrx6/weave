import type { TeamThread } from '../../types/team';
import { projectContentsLabel, type ProjectGroups } from './boards.ts';

export function boardHint(thread: TeamThread, project: string, summary?: string) {
  return {
    'data-hint-heading': thread.title,
    'data-hint-updated': thread.updatedAt,
    'data-hint-summary': summary && summary !== thread.title ? summary.slice(0, 240) : undefined,
    'data-hint-project': project,
    'data-hint-host': thread.executionHostId && thread.executionHostId !== 'local' ? 'remote' : 'local',
  };
}

export function projectHint({ ws, updatedAt, boards, needsYou, running }: ProjectGroups['all'][number]) {
  const counts = [
    boards.length && projectContentsLabel(boards),
    needsYou && `${needsYou} 个待处理`,
    running && `${running} 个运行中`,
  ].filter(Boolean);
  return {
    title: ws.cwd,
    'data-hint-heading': ws.name,
    'data-hint-updated': updatedAt || undefined,
    'data-hint-summary': counts.join(' · ') || undefined,
    'data-hint-path': '',
  };
}
