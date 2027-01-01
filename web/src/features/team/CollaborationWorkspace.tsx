import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import type { TeamThread } from '../../types/team';
import type { TeamParticipants } from './member-identity';
import { CollaborationPane, type CollaborationPaneProps } from './CollaborationPane';
import { CollaborationReview } from './CollaborationReview';
import { GroupReview } from './GroupReview';
import { useReviewSession } from './useReviewSession';
import { collaborationMemberState } from './thread-rounds';
import './styles/collaboration-workspace.css';

type Props = {
  thread: TeamThread;
  members: TeamThread[];
  people: TeamParticipants;
  panels: CollaborationPaneProps['panels'];
  selectedId?: string;
  deliveryActive?: boolean;
  taskId?: string;
  taskAnswerId?: string;
  onTaskLocated?: CollaborationPaneProps['onTaskLocated'];
  reviewing: boolean;
  environment?: ReactNode;
  onOpenHistory: () => void;
  onInspectRequests: CollaborationPaneProps['onInspectRequests'];
  onReview: (open: boolean) => void;
  onMember: (id: string) => void;
  onMemberDiff: (id: string) => void;
  onOpenFile?: (path: string, cwd?: string) => void;
  onChanged: () => void;
};

function pendingPrerequisite(member: TeamThread | undefined, people: TeamParticipants) {
  if (!member) return ['前置任务已移除'];
  return collaborationMemberState(member) === 'done' ? [] : [people.get(member.id)?.name || '团队成员'];
}

export function CollaborationWorkspace({
  thread, members, people, selectedId, deliveryActive, reviewing, environment, panels, onOpenHistory, onInspectRequests,
  onReview, onMember, onMemberDiff, onOpenFile, onChanged, taskId, taskAnswerId, onTaskLocated,
}: Props) {
  const [inspection, setInspection] = useState<{ id: string; file?: string; returnForChanges?: boolean }>();
  const membersById = useMemo(() => new Map(members.map(member => [member.id, member])), [members]);
  const review = useReviewSession(membersById);
  // Retain drafts and unanswered prompts, but subscribe only to the visible member.
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  useLayoutEffect(() => {
    if (selectedId) setVisited(prev => prev.has(selectedId) ? prev : new Set([...prev, selectedId]));
  }, [selectedId]);
  useLayoutEffect(() => {
    if (!reviewing) setInspection(undefined);
  }, [reviewing]);

  const target = inspection && membersById.get(inspection.id);
  function inspect(id?: string, file?: string, returnForChanges?: boolean) {
    if (id) review.select(id);
    setInspection(id ? { id, file, returnForChanges } : undefined);
    if (!reviewing) onReview(true);
  }

  return <div className="collab-workspace" hidden={!reviewing && !selectedId}>
    {reviewing && environment}
    {reviewing && (target
      ? <CollaborationReview key={target.id} members={members} thread={target}
          file={inspection?.file} returnForChanges={inspection?.returnForChanges} onSelect={inspect} onChanged={onChanged}
          onOpenThread={() => onMember(target.id)}
          onBack={() => onMember(target.id)} onGroup={() => inspect()} />
      : <GroupReview key={thread.id} thread={thread} members={members} people={people} session={review}
          onMember={onMember} onSelect={inspect}
          onBack={() => onReview(false)} onChanged={onChanged} />)}
    {members.map(member => {
      const active = !reviewing && selectedId === member.id;
      if (!active && !visited.has(member.id)) return null;
      return <CollaborationPane key={member.id} thread={member} active={active}
        panels={panels} onOpenHistory={onOpenHistory} deliveryActive={deliveryActive}
        taskId={active ? taskId : undefined} taskAnswerId={active ? taskAnswerId : undefined} onTaskLocated={onTaskLocated}
        onInspectRequests={onInspectRequests} people={people}
        waitingFor={member.dependsOnIds.flatMap(dep => pendingPrerequisite(membersById.get(dep), people))}
        onOpenDiff={file => thread.groupReview ? inspect(member.id, file) : onMemberDiff(member.id)} onOpenFile={onOpenFile}
        onLeader={() => onMember(thread.id)} onChanged={onChanged} />;
    })}
  </div>;
}
