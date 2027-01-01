import { useState, type MouseEvent } from 'react';
import { Activity, BookmarkPlus, CodeXml, FolderInput, MoreHorizontal, Quote, Reply, Text } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { guideMarkdownText } from '../conversation/outline/guide-markdown';
import { writeClipboard } from '../conversation/transcript/MessageActions';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { useToast } from '../../shared/ui/Toast';
import type { ChatMessage } from '../../types/chat-types';
import { ComposerFileAttachment } from '../conversation/composer/ComposerFileAttachment';
import { AttachmentFileDetails } from '../conversation/composer/AttachmentFileDetails';
import { guideQuestion } from '../conversation/outline/guide-model';
import { useChatSpace } from './chat-space-context';
import { publicAnswer } from './conversation-guide';
import { stageProjectExcerpt } from './chat-project-handoff';

type OnReply = (selected?: string) => void;

// Preserve the range when clicking a toolbar button. Only quote the public
// text in this message, never a nearby selection, a speaker label or a trace.
function keepSelection(event: MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
}

function selectedText(event: MouseEvent<HTMLButtonElement>) {
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const message = event.currentTarget.closest('.message.user, .conversation-reply');
  const bodies = message?.querySelectorAll<HTMLElement>('.user-text, .assistant-response:not(.is-narration)');
  const text = selection.toString().trim();
  if (!bodies || !text) return;
  const range = selection.getRangeAt(0);
  for (const body of bodies) {
    if (!body.contains(range.startContainer)) continue;
    if (body.contains(range.endContainer)) return text;
    // A Chromium triple-click can end at the next selectable control.
    // Accept the trailing line break only if all visible text belongs here.
    const compact = (value: string) => value.replace(/\s+/g, '');
    if (compact(body.innerText).endsWith(compact(text))) return text;
  }
}

function MessageTools({ text, onReply, answer, requestId }: {
  text: string; onReply?: OnReply; answer?: boolean; requestId?: string;
}) {
  const { quote, history, bot, openMemory, openCalls } = useChatSpace();
  const toast = useToast();
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; selection?: string }>();
  const label = answer ? '更多回答操作' : '更多消息操作';

  async function copy(value: string, format: string) {
    if (value && await writeClipboard(value)) toast.success('已复制为' + format);
    else toast.error('复制失败，请重试');
  }

  function actions(selected?: string) {
    const items: MenuAction[] = [];
    if (answer) items.push(
      { label: '复制为 Markdown', icon: CodeXml, run: () => copy(text, ' Markdown') },
      { label: '复制为纯文本', icon: Text, run: () => copy(guideMarkdownText(text), '纯文本') },
    );
    items.push(
      { label: '引用到新聊天', icon: Quote, dividerBefore: answer, run: () => quote(selected ?? text) },
      { label: '在项目中继续', icon: FolderInput, run: () => stageProjectExcerpt(selected ?? text) },
    );
    const current = history.current;
    if (requestId && bot && !bot.unavailable && current?.botId === bot.id && !current.group &&
      !current.archived && !current.botMissing) {
      items.push({
        label: answer ? '记住这种写法' : '记住这条消息', icon: BookmarkPlus,
        run: () => {
          if (answer && !selected) return toast.info('请先在这条回答中选中想保留写法的文字');
          openMemory(bot.id, { chatId: current.id, requestId, ...(answer ? { example: selected } : { draft: selected ?? text }) });
        },
      });
    }
    if (answer) items.push({ label: '查看本聊天调用记录', icon: Activity, dividerBefore: true, run: openCalls });
    return items;
  }

  return <>
    {onReply && <button type="button" className="message-action" title="引用回复" aria-label="引用回复"
      onMouseDown={keepSelection} onClick={event => onReply(selectedText(event))}><Reply aria-hidden /></button>}
    <button type="button" className="message-action" title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={!!menu} onMouseDown={keepSelection}
      onClick={event => setMenu(menu ? undefined : { anchor: event.currentTarget, selection: selectedText(event) })}>
      <MoreHorizontal aria-hidden />
    </button>
    {menu && <ActionMenu anchor={menu.anchor} placement="below" align={answer ? 'start' : 'end'}
      items={actions(menu.selection)} onClose={() => setMenu(undefined)} />}
  </>;
}

export function renderUserActions(message: ChatMessage, text: string, onReply?: OnReply) {
  if (!text.trim() || (message.timestamp ?? 0) < 0) return null;
  return <MessageTools text={guideQuestion(text)} onReply={onReply} requestId={message.chatRequestId} />;
}

export function renderAnswerActions(messages: ChatMessage[], onReply?: OnReply, requestId?: string) {
  const text = publicAnswer(messages, false);
  const last = messages.at(-1);
  const finished = last && !last.chatSpeaker && !last.streaming && !last.errorMessage &&
    (!last.stopReason || last.stopReason === 'stop');
  return text ? <MessageTools text={text} onReply={onReply} answer requestId={finished ? requestId : undefined} /> : null;
}

export function renderTextFiles(message: ChatMessage) {
  if (!message.textFiles?.length) return null;
  return <div className="user-attachments has-files" role="group" aria-label="文本附件">
    {message.textFiles.map((file, index) => <TextFile key={index} file={file} />)}
  </div>;
}

export function TextFile({ file, onRemove }: { file: { name: string; text: string }; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const details = { name: file.name, path: '', mime: 'text/plain', lines: file.text.split('\n').length };
  return <>
    {onRemove
      ? <ComposerFileAttachment file={details} onRemove={onRemove} onPreview={() => setOpen(true)} />
      : <button type="button" className="attachment-card" title={file.name} aria-label={'查看附件 ' + file.name}
          onClick={() => setOpen(true)}>
          <AttachmentFileDetails attachment={details} />
        </button>}
    {open && <DetailDialog side label="文本附件" title={file.name} onClose={() => setOpen(false)}>
      <pre className="detail-body chat-space-attachment">{file.text}</pre>
    </DetailDialog>}
  </>;
}
