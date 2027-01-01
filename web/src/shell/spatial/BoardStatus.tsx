import { CircleDashed, CircleCheck, CircleAlert, ScanEye } from 'lucide-react';
import type { TeamThread } from '../../types/team';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import { boardStatusLabel, galleryState } from './boards';

const icons = { pending: CircleDashed, needs_you: CircleAlert, ready: ScanEye, settled: CircleCheck };

export function BoardStatus({ board, compact = false }: { board: TeamThread; compact?: boolean }) {
  const state = galleryState(board);
  const Icon = state === 'running' ? null : state === 'draft' ? CircleDashed
    : state === 'idle' || state === 'answered' ? CircleCheck : icons[state];
  const attention = state === 'needs_you' || state === 'ready';
  return <span className="spatial-board-status" data-state={state}>
    {!Icon && <LiveIndicatorGlyph />}
    {Icon && !compact && <Icon size={14} />}
    {compact && attention && <i className="spatial-state-dot" data-state={state} />}
    <span className="spatial-board-label" data-hint-text="">{boardStatusLabel(board, SUBSTATE_LABEL)}</span>
  </span>;
}
