import { memo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatMessage } from '../../../types/chat-types';
import { LoadingIndicator } from '../../../shared/ui/LoadingState';
import { useToast } from '../../../shared/ui/Toast';
import { preloadFilePreview } from '../../../shared/files/DeferredFilePreview';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { PromptAttachments } from './PromptAttachments';
import { imagesFromBlocks, textBlocks } from './message-content';
import { ConversationPrompt } from './ConversationPrompt';
import { MessageActions } from './MessageActions';
import { readableComposerReferences, splitMessageText } from '../composer/references';
import { ComposerEditor, type ComposerEditorHandle } from '../composer/ComposerEditor';

const editCommands = new Set<string>();

function copyPlainUserSelection(event: ClipboardEvent<HTMLDivElement>) {
  const message = event.currentTarget;
  const selection = message.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const text = message.querySelector('.user-text > span')?.firstChild;
  if (!(text instanceof Text) || !range.intersectsNode(text)) return;

  const bounds = message.ownerDocument.createRange();
  bounds.selectNode(message);
  if (range.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) return;
  if (range.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
    // A triple-click can end at offset zero of the following assistant turn.
    const remainder = range.cloneRange();
    remainder.setStartAfter(message);
    if (remainder.toString() || remainder.cloneContents().querySelector('img,video,canvas,svg')) return;
  }
  const attachments = message.querySelector('.user-attachments');
  if (attachments && range.intersectsNode(attachments)) return;

  // Chromium inserts layout line breaks at the bubble edge and can drop a real
  // trailing newline. Use offsets in the original text node for this selection.
  const start = range.startContainer === text ? range.startOffset : 0;
  const end = range.endContainer === text ? range.endOffset : text.length;
  const value = text.data.slice(start, end);
  if (selection.toString() === value) return;
  event.clipboardData.setData('text/plain', value);
  event.preventDefault();
}

const warmPreview = () => { void preloadFilePreview().catch(() => {}); };

/**
 * 单条用户消息气泡。
 *
 * 正文取文本块；附件来自主进程落盘后的 ChatAttachment（展示体积与行数），
 * 图片则从 content 的 image 块内联渲染。
 *
 * @param message 必须是 role === 'user'；assistant / toolResult 由其他视图处理
 * @param id 锚点 id，供右侧大纲跳转
 */
type ChatMessageViewProps = {
  message: ChatMessage;
  renderActions?: (message: ChatMessage, text: string) => ReactNode;
  renderPrefix?: (message: ChatMessage) => ReactNode;
  renderFiles?: (message: ChatMessage) => ReactNode;
  id?: string;
  cwd?: string;
  onOpenFile?: (path: string, title?: string) => void;
  onEdit?: (entryId: number, text: string) => Promise<void>;
  editDisabled?: boolean;
};

function ChatMessageViewComponent({ message, id, cwd, onOpenFile, onEdit, editDisabled = false, renderActions, renderFiles, renderPrefix }: ChatMessageViewProps) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const roleEditRef = useRef<ComposerEditorHandle>(null);
  // 兜底：同一组件被误用于其他角色时不渲染，避免出现空气泡。
  if (message.role !== 'user') return null;
  const text = textBlocks(message.content);
  const prefix = renderPrefix?.(message);
  const images = imagesFromBlocks(message.content);
  // 历史里技能命令已被展开成 <skill> 块；复制时还原成用户实际输入的命令形式。
  const segments = splitMessageText(text, { cwd });
  const hasReferenceChip = segments.some(part => part.kind === 'reference' && (part.reference.kind === 'agent' || part.reference.capabilityId));
  const copyText = segments
    .map((segment) => segment.kind === 'text'
      ? segment.text
      : segment.reference.kind === 'skill' && !segment.reference.capabilityId
        ? `/skill:${segment.reference.label}`
        : segment.reference.token)
    .join('');
  const files = message.attachments?.map(file => ({
    ...file,
    source: 'attachment' as const,
    onOpen: file.path && onOpenFile ? () => onOpenFile(file.path, file.name) : undefined,
    onPreviewIntent: warmPreview,
  }));
  const canEdit = Boolean(onEdit && Number.isSafeInteger(message.sourceIndex));

  function resizeEdit() {
    const node = editRef.current;
    if (!node) return;
    const prevScrollTop = node.scrollTop;
    const prevHeight = node.style.height;
    node.style.height = '0px';
    const nextHeight = `${Math.min(320, Math.max(84, node.scrollHeight))}px`;
    node.style.height = nextHeight;
    if (nextHeight === prevHeight) node.scrollTop = prevScrollTop;
  }

  function beginEdit() {
    if (!canEdit || editDisabled) return;
    setDraft(copyText.trim());
    setEditing(true);
    requestAnimationFrame(() => {
      const editor = roleEditRef.current;
      if (editor) {
        editor.focus();
        editor.setSelectionRange(editor.value.length, editor.value.length);
        return;
      }
      resizeEdit();
      const node = editRef.current;
      if (!node) return;
      node.focus();
      node.selectionStart = node.selectionEnd = node.value.length;
    });
  }

  function cancelEdit() {
    if (savingEdit) return;
    setEditing(false);
  }

  async function saveEdit() {
    if (!onEdit || !canEdit || savingEdit || editDisabled) return;
    const next = draft.trim();
    // Empty draft cannot be sent. Unchanged text still resubmits so a failed
    // turn can be retried without forcing a cosmetic rewrite.
    if (!next) {
      setEditing(false);
      return;
    }
    setSavingEdit(true);
    try {
      await onEdit(message.sourceIndex as number, next);
      setEditing(false);
    } catch (error) {
      toast.error(error);
    } finally {
      setSavingEdit(false);
    }
  }

  function onEditKey(event: KeyboardEvent<HTMLElement>) {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEdit();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void saveEdit();
    }
  }

  return <div id={id} className={`message user ${editing ? 'is-editing' : ''}`}
    onCopy={!editing && !prefix && segments.length === 1 && segments[0].kind === 'text' ? copyPlainUserSelection : undefined}>
    <div className="user-message">
      <PromptAttachments images={images} files={files} />
      {renderFiles?.(message)}
      {editing
        ? <div className="message-edit">
          <div className="message-edit-body">
            {hasReferenceChip ? <ComposerEditor ref={roleEditRef} value={draft} scope={id || 'edit'} cwd={cwd} readOnly={savingEdit}
              aria-label="编辑消息" placeholder="编辑消息" commandNames={editCommands}
              onChange={setDraft} onKeyDown={onEditKey} /> : <textarea
              ref={editRef}
              value={draft}
              aria-label="编辑消息"
              disabled={savingEdit}
              onChange={(event) => {
                setDraft(event.target.value);
                requestAnimationFrame(resizeEdit);
              }}
              onKeyDown={onEditKey}
            />}
          </div>
          <div className="message-edit-actions">
            <button type="button" className="secondary-button" disabled={savingEdit} onClick={cancelEdit}>取消</button>
            <button type="button" className="primary-button" disabled={savingEdit || !draft.trim()} onClick={() => void saveEdit()}>
              {savingEdit ? <LoadingIndicator /> : null}
              {savingEdit ? '发送中' : (draft.trim() === copyText.trim() ? '重新发送' : '发送')}
            </button>
          </div>
        </div>
        : <ConversationPrompt text={text} prefix={prefix} segments={segments} format="plain" className="user-bubble" />}
    </div>
    {/* 用户消息同样在悬浮时显示复制、编辑与发送时间；复制时带上消息里的图片。 */}
    {!editing && <MessageActions
      text={readableComposerReferences(copyText)}
      images={images.map(image => image.src)}
      time={message.timestamp}
      label="复制消息"
      align="end"
      onEdit={canEdit ? beginEdit : undefined}
      editDisabled={editDisabled}
    >{renderActions?.(message, copyText)}</MessageActions>}
  </div>;
}

export const ChatMessageView = memo(ChatMessageViewComponent, (previous, next) =>
  previous.message === next.message
  && previous.renderActions === next.renderActions && previous.renderFiles === next.renderFiles
  && previous.renderPrefix === next.renderPrefix
  && previous.id === next.id
  && previous.cwd === next.cwd
  && previous.onOpenFile === next.onOpenFile
  && previous.onEdit === next.onEdit
  && previous.editDisabled === next.editDisabled);
