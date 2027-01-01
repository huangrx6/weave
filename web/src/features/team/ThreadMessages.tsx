import { ChevronDown, Clock, UserRound } from 'lucide-react';
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MarkdownActions } from '../../shared/markdown/markdown-actions';
import { Accordion } from '../../shared/ui/Accordion';
import type { TeamThread, TeamThreadEvent, ThreadFileRef, ThreadImageAsset } from '../../types/team';
import { readableComposerReferences, splitMessageText } from '../conversation/composer/references';
import { MessageActions } from '../conversation/transcript/MessageActions';
import type { ConversationImage } from '../conversation/transcript/ConversationImageGallery';
import { PromptAttachments, type PromptFile } from '../conversation/transcript/PromptAttachments';
import { ConversationPrompt, PromptBody } from '../conversation/transcript/ConversationPrompt';
import type { ThreadSender } from './thread-input';
import { boardContinuation, type projectRounds } from './thread-rounds';
import { TeamBotAvatar } from './TeamBotAvatar';
import { RememberQuestion } from './ThreadMemory';
import { ENGINE_META } from './TeamEngineBadge';
import { formatRelativeTime } from './team-display';
import { handleDisclosureClick } from '../../shared/ui/useDisclosure';

// A remote or lost worktree must never fall back to a same-named local project file.
export function useThreadMarkdown(cwd: string, onOpenFile?: (path: string, cwd: string) => void) {
  const actions = useContext(MarkdownActions);
  return useMemo(() => ({
    cwd,
    openLink: actions.openLink,
    openLocalFile: cwd ? actions.openLocalFile : undefined,
    openFile: cwd && onOpenFile ? (path: string) => onOpenFile(path, cwd) : undefined,
  }), [actions, cwd, onOpenFile]);
}

export function handleThreadDisclosure(target: EventTarget, viewport: HTMLElement, onPin: (pinned: boolean) => void) {
  if (!(target instanceof Element)) return;
  const region = target.closest('.narrative-step-trigger')?.closest('.narrative-step')
    ?? target.closest('.narrative-collapse-foot')?.closest('.narrative-group');
  handleDisclosureClick(target, viewport, onPin, region);
}

// Hover actions share the author row so they never separate the live status from the last step.
export function ThreadTurnHeader({ children, onSteer, onStop, steering, disabled }: {
  children: ReactNode;
  onSteer?: () => void;
  onStop?: () => void;
  steering: boolean;
  disabled: boolean;
}) {
  if (!children && !onStop) return null;
  return <div className="thread-turn-header">
    {children}
    {onStop && <div className="message-actions is-start">
      {onSteer && <button type="button" className="text-button" disabled={disabled}
        aria-pressed={steering} onClick={onSteer}>补充本轮</button>}
      <button type="button" className="text-button" disabled={disabled} onClick={onStop}>停止本轮</button>
    </div>}
  </div>;
}

export function ThreadMessageAuthor({ engineId = 'pi-studio', name, subject, avatarId, time, attempts }: {
  engineId?: string;
  name?: string;
  subject?: string;
  avatarId?: string;
  time?: number;
  attempts?: TeamThreadEvent[];
}) {
  const author = <span className="t2-msg-agent-head">
    <TeamBotAvatar id={avatarId} name={name} engineId={engineId} className="t2-avatar-sm" />
    <strong>{name || ENGINE_META[engineId]?.shortName || engineId || 'Agent'}</strong>
    {subject && <span className="thread-task-subject" data-overflow-hint="fields" data-hint-text="">{subject}</span>}
    {time != null && <time className="t2-msg-time" title={new Date(time).toLocaleString()}>{formatRelativeTime(time)}</time>}
    {!!attempts?.length && <ChevronDown size={12} aria-hidden />}
  </span>;
  if (!attempts?.length) return author;
  const label = '查看之前的执行记录（' + attempts.length + '）';
  return <details className="thread-attempts">
    <summary title={label}>{author}<span className="sr-only">{label}</span></summary>
    {attempts.map(event => <div key={event.id} id={'turn-' + event.id} className="thread-attempt">
      <time title={new Date(event.createdAt).toLocaleString()}>{formatRelativeTime(event.createdAt)}</time>
      {event.content || (event.payload.stopped ? '已停止执行' : '执行中断')}
    </div>)}
  </details>;
}

// An asset can belong to a different event when a round was branched. Keep its
// original owner for authorization and never reuse the last thread's thumbnails.
function useThreadImages(threadId: string, event?: TeamThreadEvent): ConversationImage[] {
  const assets = event?.payload.imageAssets;
  const requests: Required<ThreadImageAsset>[] = [];
  if (event && Array.isArray(assets)) {
    const seen = new Set<string>();
    for (const asset of assets) {
      if (typeof asset?.assetId !== 'string' || !asset.assetId || seen.has(asset.assetId)) continue;
      seen.add(asset.assetId);
      requests.push({
        assetId: asset.assetId,
        ownerEventId: asset.ownerEventId || event.id,
        alt: typeof asset.alt === 'string' ? asset.alt : '',
      });
    }
  }
  // Stream updates replace the event object even when its attachment list is unchanged.
  const key = requests.length ? JSON.stringify([threadId, requests]) : '';
  const [loaded, setLoaded] = useState<{ key: string; sources: Map<string, string> }>();
  useEffect(() => {
    if (!key) {
      setLoaded(undefined);
      return;
    }
    let alive = true;
    const sources = new Map<string, string>();
    for (const { assetId, ownerEventId } of requests) {
      void window.piApi.teamThreadImage(threadId, { assetId, eventId: ownerEventId })
        .catch(() => null)
        .then(src => {
          if (!alive) return;
          sources.set(assetId, src || '');
          setLoaded({ key, sources: new Map(sources) });
        });
    }
    return () => { alive = false; };
  }, [key]);
  return requests.map(({ alt, assetId }) => {
    const src = loaded?.key === key ? loaded.sources.get(assetId) : undefined;
    return { alt, src: src || '', pending: src === undefined };
  });
}

function threadFiles(refs: unknown, cwd: string, onOpenFile?: (path: string) => void): PromptFile[] {
  if (!Array.isArray(refs)) return [];
  const files: PromptFile[] = [];
  const seen = new Set<string>();
  for (const file of refs as ThreadFileRef[]) {
    if (typeof file?.path !== 'string' || !file.path || !['attachment', 'workspace'].includes(file.kind)) continue;
    const key = file.kind + ':' + file.path;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = typeof file.name === 'string' && file.name || file.path.split(/[/\\]/).filter(Boolean).pop() || file.path;
    const root = file.kind === 'workspace' ? cwd : undefined;
    files.push({
      name, path: file.path, source: file.kind, cwd: root, isDirectory: file.isDirectory, bytes: file.bytes,
      onOpen: root && !file.isDirectory && onOpenFile ? () => onOpenFile(file.path) : undefined,
    });
  }
  return files;
}

function AssignmentCriteria({ text, cwd }: { text: string; cwd: string }) {
  const segments = useMemo(() => splitMessageText(text, { cwd }), [text, cwd]);
  return <Accordion compact className="t2-assignment-criteria" summary="验收要求"
    defaultOpen={text.length <= 72 && !text.includes('\n')}>
    <PromptBody text={text} segments={segments} format="markdown" />
  </Accordion>;
}

export function BoardContinuation({ transcript, event, onLocate }: {
  transcript: ReturnType<typeof projectRounds>;
  event: TeamThreadEvent;
  onLocate: (messageId: string) => void;
}) {
  const origin = boardContinuation(transcript, event);
  if (!origin) return null;
  return <button type="button" className="t2-msg-source" onClick={() => onLocate(origin.id)}>
    接第 {origin.number} 轮
  </button>;
}

export function ThreadInput({ thread, event, text, requirements, sender, cwd, onOpenFile }: {
  thread: TeamThread;
  event?: TeamThreadEvent;
  text: string;
  requirements?: { task: string; criteria: string };
  sender?: ThreadSender;
  cwd: string;
  onOpenFile?: (path: string) => void;
}) {
  const images = useThreadImages(thread.id, event);
  const body = requirements?.task ?? text;
  const segments = useMemo(() => splitMessageText(body, { cwd }), [body, cwd]);
  const files = threadFiles(event?.payload.referencedFiles, cwd, onOpenFile);
  const actions = <MessageActions text={readableComposerReferences(text)}
    images={images.map(image => image.src).filter(Boolean)}
    time={event?.createdAt ?? thread.createdAt} label="复制消息" align="end">
    {event && <RememberQuestion thread={thread} event={event} />}
  </MessageActions>;
  return <div className="t2-msg-request">
    <div className="t2-msg-user-bubble">
      {sender && <span className="t2-msg-sender" title={sender.name}>
        {sender.kind === 'user' ? <UserRound size={16} aria-hidden />
          : sender.kind === 'automation' ? <Clock size={16} aria-hidden />
          : <TeamBotAvatar id={sender.avatarId} name={sender.name} engineId={sender.engineId} className="t2-avatar-sm" />}
        <span>{sender.name}</span>
      </span>}
      <PromptAttachments images={images} files={files} />
      <ConversationPrompt className={event?.payload.roomAssignment ? 't2-msg-user-content is-dispatch' : 't2-msg-user-content'}
        text={body} segments={segments} format="markdown">
        {requirements && <AssignmentCriteria text={requirements.criteria} cwd={cwd} />}
      </ConversationPrompt>
      {actions}
    </div>
  </div>;
}
