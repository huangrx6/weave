import { BookmarkPlus, ChevronRight, Lightbulb } from 'lucide-react';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team';
import { readableComposerReferences } from '../conversation/composer/references';
import { RoleMemoryPanel } from './RoleMemoryPanel';
import { canRememberQuestion, hasProjectMemory, memoryReceipt, memorySuggestions } from './thread-memory';
import './styles/thread-memory.css';

type Selection = {
  initialDraft?: { text: string; sourceEventId: string };
  initialIds?: string[];
  initialRevisions?: number[];
  initialPending?: boolean;
};
type Pending = TeamThreadDetail['memoryPending'];
const Memory = createContext<{ pending: Pending; open: (selection: Selection) => void } | null>(null);

// A member pane can stay mounted but inactive. Scope its modal and pending
// indicators to that conversation without disturbing the pane's unsent draft.
export function ThreadMemoryScope({ thread, active, pending, roleAvatarId, onLocate, children }: {
  thread: TeamThread;
  active: boolean;
  pending: Pending;
  roleAvatarId?: string;
  onLocate: (eventId: string) => void;
  children: ReactNode;
}) {
  const scope = active && hasProjectMemory(thread)
    ? JSON.stringify([thread.id, thread.workspace, thread.botPresetId, thread.engineId]) : '';
  const [panel, setPanel] = useState<{ scope: string; selection: Selection }>();
  useEffect(() => { setPanel(prev => prev?.scope === scope ? prev : undefined); }, [scope]);
  const value = useMemo(() => scope ? {
    pending,
    open: (selection: Selection) => setPanel({ scope, selection }),
  } : null, [pending, scope]);
  return <Memory.Provider value={value}>
    {children}
    {value && panel?.scope === scope && <RoleMemoryPanel threadId={thread.id} roleAvatarId={roleAvatarId}
      {...panel.selection} onClose={() => setPanel(undefined)} onLocate={onLocate} />}
  </Memory.Provider>;
}

export function RememberQuestion({ thread, event }: { thread: TeamThread; event: TeamThreadEvent }) {
  const memory = useContext(Memory);
  if (!memory || !canRememberQuestion(thread, event)) return null;
  const ids = memory.pending?.filter(item => item.sourceEventId === event.id).map(item => item.id);
  const label = ids?.length ? '查看这条消息的记忆建议' : '记住这条消息';
  return <button type="button" className="message-action" title={label} aria-label={label} aria-haspopup="dialog"
    onClick={() => memory.open(ids?.length ? { initialIds: ids } : {
      initialDraft: { text: readableComposerReferences(event.content).trim(), sourceEventId: event.id },
    })}>
    <BookmarkPlus aria-hidden />
  </button>;
}

export function ThreadMemoryNotes({ payload, answered }: { payload: TeamThreadEvent['payload']; answered: boolean }) {
  const memory = useContext(Memory);
  if (!memory) return null;
  const receipt = memoryReceipt(payload);
  const ids = answered ? memorySuggestions(memory.pending, payload) : [];
  if (!receipt && !ids.length) return null;
  return <div className="thread-memory-notes">
    {receipt && <button type="button" disabled={!receipt.selection} aria-haspopup="dialog"
      title={receipt.selection ? '查看本次提供给模型的记忆' : '未记录记忆版本'}
      onClick={() => receipt.selection && memory.open(receipt.selection)}>
      <MemoryIcon aria-hidden />{payload.engineId && payload.engineId !== 'pi-studio' ? '已向 CLI 提供' : '已向模型提供'} {receipt.count} 条记忆
      {receipt.selection && <ChevronRight aria-hidden />}
    </button>}
    {ids.length > 0 && <button type="button" className="thread-memory-review" aria-haspopup="dialog"
      onClick={() => memory.open({ initialIds: ids })}>
      <Lightbulb aria-hidden />{ids.length} 条记忆建议待确认<ChevronRight aria-hidden />
    </button>}
  </div>;
}
