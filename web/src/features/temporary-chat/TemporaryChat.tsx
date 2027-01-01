import { ActivityStageSlot } from '../../shared/ui/ActivityStageSlot';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { localMotionEnabled } from '../../shared/lib/motion';
import { PluginMark } from '../../shared/ui/PluginMark';
import { PageLoading } from '../../shared/ui/PageLoading';
import { Fragment, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUp, Reply, ListEnd, Paperclip, Mic, Sparkles, Square, X } from 'lucide-react';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import type { ChatMessage, ChatQuote, ComposerCommand } from '../../types/chat-types';
import { GroupQuote } from './GroupQuote';
import { addressedReply, canQuote, quoteOf, quoteTarget } from './group-quote';
import { groupAvatars } from './chat-group-members';
import { planComposerPaste } from '../conversation/composer/composer-paste';
import { ChatMetricsScope } from '../usage/ReplyMetricsPopover';
import { useChatSpace } from './chat-space-context';
import { groupMentionAt, groupMentions, leadingRecipients, mentionIds, recipients, unfinishedGroupTurn, unresolvedMention } from './group-recipients';
import { MarkdownMentions } from '../../shared/markdown/markdown-actions';
import { RecipientChips, RecipientMenu } from './GroupReply';
import { ChatReplyProgress, ChatSpeaker } from './ChatReply';
import { ChatMemoryNotes, useChatMemory } from './ChatMemory';
import { renderUserActions, renderAnswerActions, renderTextFiles, TextFile } from './ChatMessageTools';
import { useDictation } from '../speech/DictationProvider';
import { useAttachmentDrop } from '../conversation/composer/useAttachmentDrop';
import { InlineDictationBar } from '../speech/InlineDictationBar';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { handleDisclosureClick, isDisclosureResizing } from '../../shared/ui/useDisclosure';
import { ChatMessageView } from '../conversation/transcript/ChatMessage';
import { AssistantTurnView } from '../conversation/transcript/AssistantTurn';
import { revealConfirmation, useConversationConfirmation } from '../permissions/ConversationConfirmations';
import { ConversationGuide } from '../conversation/outline/ConversationGuide';
import { locateGuideTarget } from '../conversation/outline/guide-reading';
import { createTemporaryGuide } from './conversation-guide';
import { AttachmentStrip } from '../conversation/composer/AttachmentStrip';
import { ComposerImageAttachment } from '../conversation/composer/ComposerImageAttachment';
import { ComposerFeedback } from '../conversation/composer/ComposerFeedback';
import { ComposerEditor, type ComposerEditorHandle } from '../conversation/composer/ComposerEditor';
import { ComposerAtmosphere } from '../conversation/composer/ComposerAtmosphere';
import { ComposerSuggestions } from '../conversation/composer/ComposerSuggestions';
import { composerCapabilityCategories, type ComposerMenuState } from '../conversation/composer/composer-menu';
import { composerKeyAction } from '../conversation/composer/composer-submit';
import { formatCapabilityReference, insertComposerToken } from '../conversation/composer/references';
import { useComposerSuggestions } from '../conversation/composer/useComposerSuggestions';
import { ChatComposerOptions, useChatCompression } from './ChatComposerOptions';
import { ChatSettingsDialog } from './ChatSettingsDialog';
import { ScratchModelPicker } from './ScratchModelPicker';
import { templates } from './chat-bot-templates';
import { ModelPickerContext } from '../models/model-picker-context';
import { createEmptyModelSelection, type ThinkingLevel } from '../../types/model-types';
import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import { canSendChat, addTemporaryImages, chatDraftAccess, chatResourceRequest, loadTemporaryRecord, peekTemporary, readChatModel, saveChatSettings, sendTemporary, setGroupQuote, stopTemporarySend, subscribeTemporary, switchChatDraft, temporaryState, unmountTemporaryPlugin, updateTemporary } from './temporary-chat-store';
import { hasInput } from './chat-draft-storage';
import { chatComposerMenu, longChatText, temporaryChatEnterAction } from './temporary-chat-input';
import { isNearBottom, nestedScrollableConsumesWheel, resolveLiveFollow } from '../conversation/transcript/chat-scroll.ts';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import './styles/temporary-chat-canvas.css';

const initialSelection = createEmptyModelSelection();
const ChatModelSetup = lazy(() => import('../models/ChatModelSetup').then(module => ({ default: module.ChatModelSetup })));
const EMPTY_COMMANDS: ReadonlySet<string> = new Set();

function renderRecipients(message: ChatMessage) {
  if (message.chatDiscussion || !message.chatRecipients?.length) return null;
  return <span className="group-to">{(message.chatHandoffs ? message.chatRecipients.slice(0, 1) : message.chatRecipients).map((member, index) =>
    <Fragment key={member.id}>{index > 0 && ' '}
      <span className="ref-chip is-mention" data-overflow-hint="fields">
        <span className="ref-chip-label" data-hint-text="">@{member.name}</span>
      </span>
    </Fragment>
  )}</span>;
}

export function TemporaryChat({ id, savedScroll, layoutReady, onScrollPosition, stepDisplay = 'standard', stepCollapse = 'after-answer' }: {
  id: string;
  savedScroll?: number; layoutReady?: boolean; onScrollPosition?: (top:number)=>void;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
}) {
  const { onManage } = useContext(ModelPickerContext);
  const [setup, setSetup] = useState(false);
  const approval = useConversationConfirmation('temporary:' + id);
  const toast = useToast();
  const state = useSyncExternalStore(listener => subscribeTemporary(id, listener), () => temporaryState(id, initialSelection));
  const { history, bot, openCalls, manage, manageGroup, locate: source, clearLocation, openMemory, library } = useChatSpace();
  const [settingsId, setSettingsId] = useState<string>();
  const compression = useChatCompression(id, state);
  const { speaking, recipientIds, choosing, discussionNotice } = state;
  useEffect(() => {
    if (discussionNotice && discussionNotice === peekTemporary(id)?.discussionNotice) {
      toast.info(discussionNotice);
      updateTemporary(id, { discussionNotice: undefined });
    }
  }, [id, discussionNotice, toast]);
  const group = useMemo(() => {
    if (!state.group) return;
    const faces = groupAvatars(state.group.members);
    return { ...state.group, members: state.group.members.map(member => ({ ...member, avatarId: faces.get(member.id) })) };
  }, [state.group]);
  const { nobody, missing, archived, readOnly } = chatDraftAccess(state, { current: history.current, bot, library });
  const unconfirmed = group && unresolvedMention(state.draft, state.literalMention);
  const { view: memory } = useChatMemory(history.current && bot && !missing ? bot.id : undefined, id);
  const upload = useRef<HTMLInputElement>(null), scroll = useRef<HTMLDivElement>(null);
  const dictation = useDictation();
  const composerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const isInlineDictating = Boolean(
    dictation?.isActive
    && dictation.activeTargetElement
    && composerRef.current?.contains(dictation.activeTargetElement),
  );
  const dictationMode = isInlineDictating
    ? (dictation?.phase === 'transcribing' || dictation?.phase === 'cleaning' ? 'processing' : 'listening')
    : undefined;
  const dropAttachments = useAttachmentDrop(composerRef, id, Boolean(readOnly || state.pendingImageRead || isInlineDictating));
  const wasInlineDictatingRef = useRef(false);
  useEffect(() => {
    if (wasInlineDictatingRef.current && !isInlineDictating) {
      window.requestAnimationFrame(() => editorRef.current?.focus());
    }
    wasInlineDictatingRef.current = isInlineDictating;
  }, [isInlineDictating]);
  const [composing, setComposing] = useState(false);
  const [editorRevision, setEditorRevision] = useState(0);
  const [composerMenu, setComposerMenu] = useState<ComposerMenuState | null>(null);
  const [composerMenuIndex, setComposerMenuIndex] = useState(0);
  const regular = useComposerSuggestions(composerMenu?.kind === 'agent' ? null : composerMenu, '', undefined,
    { chat: chatResourceRequest(id, state) });
  const suggestions = group && composerMenu?.kind === 'agent' ? {
    ...regular, mentions: groupMentions(group, composerMenu.query, recipientIds), loading: false, error: '',
  } : regular;
  const categories = composerCapabilityCategories.filter(category =>
    regular.capabilities.some(item => item.type === category.type || (category.type === 'mcp' && item.type === 'mcp-server')));
  const slash = composerMenu?.kind === 'capability' && composerMenu.capabilityType === 'skill' &&
    composerMenu.start === 0 && state.draft.startsWith('/');
  const builtins: ComposerCommand[] = slash ? [
    { name: 'tools', description: group ? '房间设置 · 工具、技能与权限' : '当前聊天设置 · 工具、技能与权限' },
    { name: 'compact', description: compression.reason || '压缩上下文，保留聊天记录' },
    ...categories.filter(item => item.type !== 'skill').map(item => ({
      name: item.type, description: '浏览可用的' + item.label,
    })),
  ].filter(command => (command.name + ' ' + command.description).includes(composerMenu.query.toLowerCase()))
    .map(command => ({ ...command, source: 'builtin' })) : [];
  const commands: ComposerCommand[] = slash ? [...builtins, ...regular.mentions.flatMap(item =>
    item.type === 'skill' ? [{ name: item.name, description: item.description, source: 'skill' as const }] : [])] : [];
  const choosingCapabilityCategory = composerMenu?.kind === 'capability' && !composerMenu.capabilityType;
  const composerOptionsCount = choosingCapabilityCategory
    ? categories.length
    : slash ? commands.length : suggestions.mentions.length;
  const following = useRef(true);
  const programmedScrollTop = useRef<number | null>(null);
  const lastScrollTop = useRef(0);
  const pendingPosition = useRef<{ report: (top: number) => void; top: number }>();
  const positionTimer = useRef<ReturnType<typeof setTimeout>>();
  function flushPosition() {
    clearTimeout(positionTimer.current);
    const pending = pendingPosition.current;
    pendingPosition.current = undefined;
    if (pending) pending.report(pending.top);
  }
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flushPosition);
    return () => {
      window.removeEventListener('pagehide', flushPosition);
      flushPosition();
    };
  }, [id]);
  const modelRequest = useRef(0);
  const modelOwnerActive = useRef(false);
  useEffect(() => {
    modelOwnerActive.current = true;
    return () => { modelOwnerActive.current = false; };
  }, []);
  function ownsModelRequest(request: number) {
    return modelOwnerActive.current && request === modelRequest.current;
  }
  const [atBottom, setAtBottom] = useState(true);
  const [stopping, setStopping] = useState(false);
  const scopeKey = 'temporary:' + id;
  const project = useMemo(() => createTemporaryGuide(scopeKey), [scopeKey]);
  const { messages, busy, error, run } = state;
  const waiting = !!approval.request;
  const { turns, results: toolResults, rows, anchor, locate } = useMemo(
    () => project({ messages, busy, error, run }, waiting), [project, messages, busy, error, run, waiting]);
  const { chatQuote } = state;
  const quoteJump = useRef<AbortController>();
  useEffect(() => () => quoteJump.current?.abort(), [id]);
  function showQuote(quote: ChatQuote) {
    const feed = scroll.current;
    const target = quoteTarget(scopeKey, quote, messages, rows);
    const node = feed && target && locate(feed, target);
    if (!node || !target || !feed) { toast.info('这条来源消息已不可用'); return; }
    quoteJump.current?.abort();
    const jump = quoteJump.current = new AbortController();
    pauseFollow();
    void locateGuideTarget(feed, node, target, jump.signal);
  }

  const actions = useMemo(() => {
    if (!state.group || readOnly) return { user: renderUserActions, answer: renderAnswerActions };
    const reply = (message: ChatMessage) => canQuote(message) ? (selected?: string) => {
      const result = quoteOf(message, selected);
      if (!result) { toast.info('这段内容无法直接引用，请重新选择一段正文。'); return; }
      setGroupQuote(id, result.quote);
      if (result.truncated) toast.info('已引用前 2,000 个字符，选中具体段落可缩小范围。');
      setComposerMenu(null);
      editorRef.current?.focus();
    } : undefined;
    return {
      user: (message: ChatMessage, text: string) => renderUserActions(message, text, reply(message)),
      answer: (messages: ChatMessage[]) => renderAnswerActions(messages, reply(messages[0])),
    };
  }, [id, state.group, readOnly, toast]);

  function cancelQuote() {
    setGroupQuote(id);
    editorRef.current?.focus();
  }
  const tailTurn = turns.at(-1);
  const awaitingSpeaker = group && busy && (!!choosing || tailTurn?.kind !== 'assistant' ||
    (speaking && tailTurn.messages[0]?.chatSpeaker?.id !== speaking.speaker.id));
  const images = useMemo(
    () => state.images.map((image) => ({
      src: `data:${image.mimeType};base64,${image.data}`,
      alt: image.name,
    })),
    [state.images],
  );
  useEffect(() => {
    setComposerMenu(null);
    setComposerMenuIndex(0);
    setSettingsId(undefined);
  }, [id]);
  useEffect(() => {
    setComposerMenuIndex(index => (composerOptionsCount > 0 ? Math.min(index, composerOptionsCount - 1) : 0));
  }, [composerOptionsCount]);
  useEffect(() => {
    if (state.historyStatus === 'loading') void loadTemporaryRecord(id);
  }, [id, state.historyStatus]);
  useEffect(() => {
    if (state.historyStatus !== 'ready') return;
    const refresh = () => {
      const chat = peekTemporary(id);
      if (!chat || (chat.settings.modelMode === 'fixed' && chat.modelSettled && !chat.selection.unavailable)) return;
      const request = ++modelRequest.current;
      void readChatModel(id, chat.botId, { ...chat.selection, settings: chat.settings }, chat.recipientIds).then(model => {
        if (ownsModelRequest(request)) updateTemporary(id, model);
      });
    };
    refresh();
    window.addEventListener('weave:chat-default-model-changed', refresh);
    return () => window.removeEventListener('weave:chat-default-model-changed', refresh);
  }, [id, state.botId, state.historyStatus, bot?.model, bot?.thinkingLevel, group, group && library.bots, recipientIds]);
  useEffect(() => {
    if (state.pendingImageRead || !state.autoSubmit || !state.draft.trim() || state.busy || !state.selection.modelRef || state.selection.unavailable) return;
    updateTemporary(id, { autoSubmit: false });
    void sendTemporary(id);
  }, [id, state.pendingImageRead, state.autoSubmit, state.busy, state.draft, state.selection.modelRef, state.selection.unavailable]);
  useEffect(() => {
    if (state.historyStatus !== 'ready' || readOnly || state.messages.length) return;
    const initialFocus = document.activeElement;
    const frame = requestAnimationFrame(() => {
      // Loading an empty chat must not take focus back from another input.
      const active = document.activeElement;
      if (active && active !== document.body && (active !== initialFocus ||
        active.matches('input, textarea, [contenteditable="true"], [role="textbox"]'))) return;
      if (!document.querySelector('dialog:modal, [role="menu"]')) editorRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [id, state.historyStatus, readOnly, state.messages.length]);
  function pinToBottom() {
    const node = scroll.current;
    if (!node || !following.current) return;
    const target = Math.max(0, node.scrollHeight - node.clientHeight);
    if (Math.abs(node.scrollTop - target) > 0.5) {
      node.scrollTop = target;
      programmedScrollTop.current = node.scrollTop;
    } else {
      programmedScrollTop.current = null;
    }
    lastScrollTop.current = node.scrollTop;
    setAtBottom(true);
  }
  function resumeFollow() {
    following.current = true;
    pinToBottom();
  }
  function pauseFollow() {
    following.current = false;
    programmedScrollTop.current = null;
  }
  function onTranscriptScroll(node: HTMLDivElement) {
    if (isDisclosureResizing(node)) return;
    const top = node.scrollTop;
    const pinned = programmedScrollTop.current !== null && Math.abs(top - programmedScrollTop.current) <= 1.5;
    const nearBottom = isNearBottom(node);
    if (!pinned) {
      const nextFollow = resolveLiveFollow(following.current, lastScrollTop.current, node);
      if (nextFollow !== following.current) {
        if (nextFollow) following.current = true;
        else pauseFollow();
      }
    }
    programmedScrollTop.current = null;
    lastScrollTop.current = top;
    setAtBottom(following.current || nearBottom);
    if (layoutReady && state.historyStatus === 'ready' && node.clientHeight > 0 && !pinned && onScrollPosition) {
      pendingPosition.current = { report: onScrollPosition, top: nearBottom ? -1 : top };
      clearTimeout(positionTimer.current);
      positionTimer.current = setTimeout(flushPosition, 160);
    }
  }
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    following.current = savedScroll === undefined || savedScroll < 0;
    programmedScrollTop.current = null;
    if (following.current) pinToBottom();
    else if (layoutReady && state.historyStatus === 'ready') { node.scrollTop = savedScroll!; lastScrollTop.current = node.scrollTop; }

    // Observe real size changes, including streaming text, images and panel resizes.
    // Pin before paint when streamed lines or the composer change the viewport.
    const observer = new ResizeObserver(() => {
      if (isDisclosureResizing(node)) return;
      if (following.current) {
        pinToBottom();
      } else if (isNearBottom(node, 1)) {
        resumeFollow();
      } else {
        setAtBottom(isNearBottom(node));
      }
    });
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => { observer.disconnect(); };
  }, [id, state.historyStatus, layoutReady]);
  useLayoutEffect(() => {
    const target = approval.destination;
    if (!target || !layoutReady || state.historyStatus !== 'ready') return;
    if (target.requestId && target.requestId === approval.request?.id) {
      const node = scroll.current;
      const revealed = revealConfirmation(node, '#confirm-' + CSS.escape(target.requestId));
      if (revealed && node) {
        following.current = revealed.atBottom;
        programmedScrollTop.current = lastScrollTop.current = node.scrollTop;
        setAtBottom(revealed.atBottom);
      }
    }
    approval.handled(target);
  }, [approval.destination, approval.request, layoutReady, state.historyStatus]);
  useLayoutEffect(() => {
    if (!source || !layoutReady || state.historyStatus !== 'ready') return;
    clearLocation();
    if (source.chatId !== id) return;
    if (source.answer) { showQuote(source.answer); return; }
    const node = scroll.current;
    const target = node?.querySelector<HTMLElement>('[data-chat-request="' + CSS.escape(source.requestId) + '"]');
    if (!target || !node) { toast.info('这条来源消息已不可用'); return; }
    pauseFollow();
    node.scrollTop += target.getBoundingClientRect().top - node.getBoundingClientRect().top - 20;
    lastScrollTop.current = node.scrollTop;
    target.focus({ preventScroll: true });
    setAtBottom(isNearBottom(node));
  }, [source, id, layoutReady, state.historyStatus]);
  async function resolveChoice(modelRef: string, thinkingLevel?: ThinkingLevel) {
    const next = await window.piApi.temporaryModel({
      chatId: id, botId: state.botId, recipientIds,
      settings: { ...state.settings, modelMode: modelRef ? 'fixed' : 'follow' },
      ...(modelRef && { modelRef, thinkingLevel }),
    });
    const latest = peekTemporary(id);
    if ((latest?.images.length || latest?.pendingImageRead) && next.supportsImages === false) {
      throw new Error(`${next.label || next.modelRef} 不支持图片输入。请先移除图片，再切换模型。`);
    }
    return next;
  }
  async function chooseModel(modelRef: string, thinkingLevel?: ThinkingLevel) {
    const request = ++modelRequest.current;
    const next = await resolveChoice(modelRef, thinkingLevel);
    if (!ownsModelRequest(request)) return;
    const latest = peekTemporary(id);
    const changed = Boolean(latest && (
      latest.selection.modelRef !== next.modelRef
      || latest.selection.thinkingLevel !== next.thinkingLevel
    ));
    await saveChatSettings(id, { ...state.settings, modelMode: modelRef ? 'fixed' : 'follow' }, next);
    if (latest?.busy && changed) {
      toast.info('已切换模型，当前回复不受影响，将在下一轮生效');
    }
  }
  async function stop() {
    if (stopping) return;
    setStopping(true);
    try {
      await stopTemporarySend(id);
      if (!group) updateTemporary(id, { error: '' });
    } catch (error) {
      updateTemporary(id, { error: errorText(error) });
    } finally {
      setStopping(false);
    }
  }
  function updateComposerMenu(value: string, caret: number) {
    setComposerMenu(previous => {
      const next = (group && groupMentionAt(value, caret, group)) ?? chatComposerMenu(value, caret, previous);
      if (!next) return null;
      if (group && next.kind === 'secret') return null;
      if (group && next.kind === 'agent' && !value.slice(0, next.start).trim() && !unresolvedMention(value, state.literalMention)) return null;
      if (previous?.kind !== next.kind || previous.start !== next.start) {
        setComposerMenuIndex(0);
      }
      return next;
    });
  }
  function moveWithinMcpMenu(server: ComposerMenuState['mcpServer'], query: string) {
    if (!composerMenu) return;
    const { start, end } = composerMenu;
    const caret = start === end ? start : start + 1 + query.length;
    const editor = editorRef.current;
    if (composerMenu.query !== query && editor) {
      editor.replaceText(editor.value.slice(0, start + 1) + query + editor.value.slice(end), caret);
    }
    setComposerMenu({ ...composerMenu, mcpServer: server, query, end: caret });
    setComposerMenuIndex(0);
    editor?.focus();
  }
  function openMcpMethods(index: number) {
    const item = suggestions.mentions[index];
    if (composerMenu?.capabilityType === 'mcp' && item?.type === 'mcp-server') {
      moveWithinMcpMenu({ id: item.id, name: item.name, parentQuery: composerMenu.query }, '');
    }
  }
  function backInCapabilityMenu() {
    if (composerMenu?.kind !== 'capability') return;
    if (composerMenu.mcpServer) {
      moveWithinMcpMenu(undefined, composerMenu.mcpServer.parentQuery);
      return;
    }
    setComposerMenu({ ...composerMenu, capabilityType: undefined });
    setComposerMenuIndex(0);
  }
  const address = useCallback((ids?: string[]) => {
    updateTemporary(id, { recipientIds: ids });
    setComposerMenu(null);
    editorRef.current?.focus();
  }, [id]);
  const roomMentions = useMemo(() => group && ({
    names: group.members.map(member => member.name),
    action(name: string) {
      if (readOnly) return;
      const matches = group.members.filter(member => member.name.toLowerCase() === name.toLowerCase());
      if (matches.length === 1 && !matches[0].unavailable) return () => address([matches[0].id]);
    },
  }), [group, readOnly, address]);
  function chooseAgain() {
    if (!unconfirmed || !editorRef.current) return;
    const editor = editorRef.current;
    const text = '@' + editor.value.trimStart().slice(unconfirmed.length).replace(/^[\s，,：:、]+/u, '');
    editor.focus();
    editor.replaceText(text, 1);
    updateComposerMenu(text, 1);
  }
  function runChatCommand(name: string, end: number) {
    if (name === 'compact' && compression.reason) { compression.run(); return; }
    if (name === 'tools' && (state.busy || state.compacting || state.savingSettings || !window.piApi.temporarySetSettings)) {
      toast.info('当前暂时无法修改聊天设置');
      return;
    }
    const editor = editorRef.current;
    if (!editor) return;
    editor.replaceText(editor.value.slice(end), 0);
    setComposerMenuIndex(0);
    setComposerMenu(name === 'mcp' || name === 'plugin'
      ? { kind: 'capability', capabilityType: name, query: '', start: 0, end: 0 } : null);
    if (name === 'tools') setSettingsId(id);
    if (name === 'compact') compression.run();
  }
  function selectComposerOption(index: number) {
    const menu = composerMenu;
    if (!menu) return;
    if (menu.kind === 'capability' && !menu.capabilityType) {
      const category = categories[index];
      if (!category) return;
      setComposerMenu({ ...menu, capabilityType: category.type });
      setComposerMenuIndex(0);
      return;
    }
    if (slash && builtins[index]) return runChatCommand(builtins[index].name, menu.end);
    const mention = suggestions.mentions[index - builtins.length];
    if (group && mention?.type === 'agent' && editorRef.current) {
      const editor = editorRef.current;
      const value = editor.value;
      editor.replaceText(value.slice(0, menu.start) + value.slice(menu.end), menu.start);
      const previous = recipients(group, recipientIds).length ? recipientIds : undefined;
      address([...new Set([...(previous || []), ...mentionIds(group, mention.id)])]);
      return;
    }
    if (!mention || 'path' in mention || mention.type === 'agent') return;
    const token = mention.type === 'secret' ? `{{secret:${mention.name}}}` : formatCapabilityReference(mention);
    const editor = editorRef.current;
    const insertion = insertComposerToken(editor?.value ?? state.draft, menu.start, menu.end, token);
    if (editor) {
      editor.focus();
      editor.replaceText(insertion.text, insertion.caret);
    } else {
      updateTemporary(id, { draft: insertion.text });
    }
    setComposerMenu(null);
    setComposerMenuIndex(0);
  }
  const hasUsableModel = state.modelSettled && Boolean(state.selection.modelRef) && !state.selection.unavailable;
  const submissionState = {
    draft: state.draft,
    imageCount: state.images.length,
    textFileCount: state.textFiles.length,
    modelRef: state.selection.modelRef,
    unavailable: readOnly || state.compacting || state.savingSettings || !hasUsableModel || (state.images.length > 0 && state.selection.supportsImages === false),
    busy: state.queued || stopping,
    readingImages: !!state.pendingImageRead,
  };
  const canSubmit = !readOnly && !stopping && canSendChat(state);
  function submit() {
    if (!canSubmit || state.queued) return;
    const command = state.draft.trimEnd();
    if (command === '/compact' || command === '/tools' || command === '/mcp' || command === '/plugin') {
      return runChatCommand(command.slice(1), state.draft.length);
    }
    setComposerMenu(null);
    resumeFollow();
    if (state.busy) updateTemporary(id, { queued: true });
    else void sendTemporary(id);
  }
  // Also cover typing, dictation and text drops. Never take text away from
  // an IME, a pending address, or a retry whose request must stay identical.
  useLayoutEffect(() => {
    if (composing || readOnly || unconfirmed || state.pendingImageRead || state.retryRequestId || state.queued) return;
    if (state.draft.includes('$[') || state.draft.includes('{{secret:')) return;
    const result = longChatText(state.draft, state.textFiles);
    if (!result) return;
    if (!result.file) {
      updateTemporary(id, { error: result.error });
      return;
    }
    // Undo in the newly empty editor must not restore and attach the same text twice.
    setEditorRevision(revision => revision + 1);
    setComposerMenu(null);
    updateTemporary(id, { draft: '', textFiles: [...state.textFiles, result.file], error: '' });
  }, [id, state.draft, state.textFiles, state.pendingImageRead, state.retryRequestId, state.queued, composing, readOnly, unconfirmed]);

  function openCapabilities() {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const start = editor.selectionStart;
    setComposerMenu({ kind: 'capability', query: '', start, end: start });
    setComposerMenuIndex(0);
  }
  const [dismissedRetry, setDismissedRetry] = useState<string>();
  const unfinished = group && !busy ? unfinishedGroupTurn(messages) : undefined;
  const failed = !group && !busy && (tailTurn?.kind === 'user' && state.error || tailTurn?.kind === 'assistant' &&
    (tailTurn.messages.at(-1)?.errorMessage || tailTurn.messages.at(-1)?.stopReason === 'error'));
  const failedQuestion = unfinished?.question ?? (failed ? messages.slice().reverse().find(item => item.role === 'user') : undefined);
  const retry = failedQuestion && !state.draft && !state.images.length && !state.textFiles.length &&
    !state.failedDraft && !state.pendingImageRead && !recipientIds && !chatQuote &&
    (!group || dismissedRetry !== failedQuestion.chatRequestId) &&
    <button type="button" className="dialog-text-action" onClick={editFailed}>编辑后重试</button>;
  const feedback = state.error;
  function showDraft(choice: 'restore' | 'keep' | 'next') {
    setComposerMenu(null);
    switchChatDraft(id, choice);
    editorRef.current?.focus();
  }
  function editFailed() {
    if (!failedQuestion) return;
    const draft = failedQuestion.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
    const images = failedQuestion.content.flatMap(block => block.type === 'image'
      ? [{ id: crypto.randomUUID(), name: '图片', data: block.data, mimeType: block.mimeType }] : []);
    updateTemporary(id, { draft, images, textFiles: failedQuestion.textFiles || [], error: '',
      chatQuote: failedQuestion.chatQuote, recipientIds: unfinished?.pending.map(member => member.id) });
    requestAnimationFrame(() => editorRef.current?.focus());
  }
  const activeReply = busy && !awaitingSpeaker && tailTurn?.kind === 'assistant' ? tailTurn : undefined;
  const botSpeaker = state.botId ? { name: bot?.name || state.botName || 'Bot', avatarId: bot?.avatarId } : undefined;
  if (state.historyStatus === 'loading') return <PageLoading>正在读取聊天…</PageLoading>;
  if (state.historyStatus === 'failed') return <section className="temporary-empty" aria-label="读取聊天">
    <strong>暂时无法打开这段对话</strong>
    <p role="alert">{state.error}</p>
    {approval.deny && <p>此对话有一项待授权操作。请重试以查看详情，或直接拒绝。</p>}
    <div className="temporary-retry-actions">
      <button type="button" className="secondary-button" onClick={() => updateTemporary(id, { historyStatus: 'loading', error: '' })}>重试</button>
      {approval.deny && <button type="button" className="secondary-button" onClick={approval.deny}>拒绝此次请求</button>}
    </div>
  </section>;
  return <section className={`temporary-chat${state.messages.length || group || state.botId ? '' : ' is-empty'}`} aria-label="聊天"
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={event => {
      const files = [...event.dataTransfer.files];
      if (!files.length) return;
      event.preventDefault();
      if (!readOnly) dropAttachments(event, () => addTemporaryImages(id, files));
    }}>
    <div className="transcript-viewport">
      <div className="temporary-scroll" ref={scroll} role="region" aria-label="聊天记录"
        onClickCapture={({ target, currentTarget }) => {
          handleDisclosureClick(target, currentTarget, pinned => {
            following.current = pinned;
            programmedScrollTop.current = null;
            lastScrollTop.current = currentTarget.scrollTop;
            onTranscriptScroll(currentTarget);
          });
        }}
        onWheel={event => {
          if (event.deltaY < 0 && !nestedScrollableConsumesWheel(event.target, event.currentTarget, event.deltaY)) pauseFollow();
        }}
        onTouchMove={pauseFollow}
        onScroll={event => onTranscriptScroll(event.currentTarget)}>
        <div className="chat-column">
          {!state.messages.length && !approval.card && (
            <div className="chat-space-welcome">
              {group ? !readOnly && <p>和大家打个招呼吧</p> : <>
                {bot && <SubagentAvatar name={bot.name} id={bot.avatarId} />}
                <h1 className="temporary-question">{bot?.name || state.botName || '想聊点什么？'}</h1>
                {bot?.description && <p>{bot.description}</p>}
              </>}
            </div>
          )}
          <ChatMetricsScope.Provider value={{ sessionId: 'temp:' + id, messages, busy, openCalls }}>
          {(state.messages.length > 0 || approval.card) && <div className="messages temporary-messages">
            <MarkdownMentions.Provider value={roomMentions}>
            {(() => {
              let userTurnIndex = 0;
              let question: ChatMessage | undefined;
              return turns.map((turn, index) => {
                if (turn.kind === 'user') {
                  question = turn.message;
                  const outlineIndex = userTurnIndex++;
                  const quote = turn.message.chatQuote;
                  const status = rows[outlineIndex].status;
                  const notice = ['未回复', '部分回复', '已停止', '失败'].includes(status) && status;
                  return (
                    <div key={rows[outlineIndex].id} data-temp-outline-index={outlineIndex} data-temp-outline-id={rows[outlineIndex].id}
                      data-chat-request={turn.message.chatRequestId} tabIndex={-1}>
                      {turn.message.chatRecipients && notice && <div className="group-delivery-status">{notice}</div>}
                      {quote && <GroupQuote quote={quote} onLocate={() => showQuote(quote)} />}
                      <ChatMessageView message={turn.message} renderPrefix={renderRecipients} renderFiles={renderTextFiles} renderActions={actions.user} />
                    </div>
                  );
                }
                const previousTurn = turns[index - 1];
                const requestId = previousTurn?.kind === 'user' && previousTurn.message.chatRequestId;
                const savedSpeaker = turn.messages[0]?.chatSpeaker;
                const sourceReply = savedSpeaker && addressedReply(question, turn.messages[0]);
                const speaker = savedSpeaker && (group?.members.find((m, i) => m.id === savedSpeaker.id &&
                  m.name === savedSpeaker.name && state.group?.members[i].avatarId === savedSpeaker.avatarId) ?? savedSpeaker);
                const replying = turn === activeReply;
                const author = speaker ?? botSpeaker;
                const canAddress = speaker && !readOnly && group?.members.some(m => m.id === speaker.id && !m.unavailable);
                return <AssistantTurnView
                  key={`assistant:${index}`}
                  bubble
                  headerNotes={speaker ? <>
                    {savedSpeaker?.summary && <span className="chat-reply-note">
                      {savedSpeaker.disagreement ? '本轮结论 · 成员判断有分歧' : '本轮结论'}
                    </span>}
                    {sourceReply && <button type="button" className="chat-reply-note room-reply-source"
                      aria-label={'查看回复来源 · ' + sourceReply.speakerName} title={'查看 ' + sourceReply.speakerName + ' 的原消息'}
                      onClick={() => showQuote(sourceReply)}>
                      <Reply aria-hidden /><span>回复 {sourceReply.speakerName}</span>
                    </button>}
                    {turn.messages[0]?.model && <span className="room-reply-model" title={turn.messages[0].model}>{turn.messages[0].model}</span>}
                  </> : bot && requestId && !(busy && turn === tailTurn) && <ChatMemoryNotes requestId={requestId}
                    memory={memory} onOpen={receipt => openMemory(bot.id, { chatId: id, requestId, receipt })} />}
                  author={author && <ChatSpeaker speaker={author}
                    onSelect={canAddress ? () => address([speaker.id]) : undefined} />}
                  renderActions={bot && requestId && !replying && !readOnly && !group
                    ? messages => renderAnswerActions(messages, undefined, requestId) : actions.answer}
                  stageOwnerKey={'temporary:' + id}
                  stageTurnId={`assistant:${index}`}
                  messages={turn.messages}
                  toolResults={toolResults}
                  startedAt={!speaker && previousTurn?.kind === 'user' ? previousTurn.message.timestamp : undefined}
                  busy={replying}
                  stepDisplay={stepDisplay}
                  stepCollapse={stepCollapse}
                />;
              });
            })()}
            </MarkdownMentions.Provider>
            {approval.card}
          </div>}
          </ChatMetricsScope.Provider>
          <ActivityStageSlot ownerKey={'temporary:' + id} />
        </div>
      </div>
      {!atBottom && <JumpToLatestButton onClick={resumeFollow} />}
      <ConversationGuide scopeKey={scopeKey} active={layoutReady !== false} feedRef={scroll} rows={rows} anchor={anchor}
        onLocate={(target, signal) => {
          const feed = scroll.current;
          if (signal.aborted || !feed?.clientHeight) return 'failed';
          const node = locate(feed, target);
          if (!node) return 'missing';
          pauseFollow();
          if (target.range || target.field !== 'question') return locateGuideTarget(feed, node, target, signal);
          // Keep the temporary prompt rail's top alignment for unfiltered jumps.
          const delta = node.getBoundingClientRect().top - feed.getBoundingClientRect().top;
          feed.scrollTo({
            top: feed.scrollTop + delta,
            behavior: localMotionEnabled() && Math.abs(delta) <= feed.clientHeight ? 'smooth' : 'instant',
          });
          return 'located';
        }} />
    </div>
    <div className="temporary-composer-dock">
      {readOnly ? <div className="chat-space-readonly">
        <span>{missing ? '这个 Bot 已删除，聊天记录仅供查看。' : nobody && !archived ? '房间里暂无可回复的成员。' : bot?.unavailable || '这段聊天已归档。'}</span>
        {archived && !missing && !bot?.unavailable ? <button type="button" className="secondary-button"
          onClick={() => void history.archive(id, false).catch(toast.error)}>恢复聊天</button>
          : nobody ? <button type="button" className="secondary-button" onClick={manageGroup}>管理房间成员</button>
          : <button type="button" className="secondary-button" onClick={() => history.startNew()}>新聊天</button>}
      </div> : <div className="composer-wrap">
        {settingsId === id && <ChatSettingsDialog key={id} id={id} chat={state} onClose={() => setSettingsId(undefined)} />}
        {composerMenu && !(unconfirmed && !composerOptionsCount) && <ComposerSuggestions
          menu={slash ? { ...composerMenu, kind: 'slash' } : composerMenu}
          agentLabel={group && composerMenu.kind === 'agent' ? '房间成员' : undefined}
          capabilityCategories={categories}
          capabilityHint={!categories.length ? regular.reason : undefined}
          capabilityAction={!busy && !state.compacting && !state.savingSettings && typeof window.piApi.temporarySetSettings === 'function' &&
            <button type="button" className="chat-capability-settings" onMouseDown={event => event.preventDefault()}
              onClick={() => { setComposerMenu(null); setSettingsId(id); }}>
              {group ? '房间设置' : '当前聊天设置'}
            </button>}
          commandOptions={commands}
          mentionOptions={suggestions.mentions}
          loading={suggestions.loading}
          error={suggestions.error || ''}
          activeIndex={composerMenuIndex}
          workspace=""
          onHover={setComposerMenuIndex}
          onSelect={selectComposerOption}
          onBack={backInCapabilityMenu}
          onOpenMethods={openMcpMethods}
          onRetry={suggestions.retry}
        />}
        {(feedback || (group && retry)) && <ComposerFeedback
          message={<>{feedback || '这轮有成员未回复，可只向他们重发。'} {group && retry}</>}
          tone={!feedback || state.error.startsWith('本轮已停止') || feedback === '消息发送已取消' ? 'info' : 'warning'}
          onDismiss={() => {
            setDismissedRetry(unfinished?.question.chatRequestId);
            updateTemporary(id, { error: '' });
          }} />}
        {state.failedDraft && <div className="chat-space-notice" role="status">
          <span>{hasInput(state) ? '上一条未送达，两份草稿都已保留。' : '上一条未送达，草稿已保留。'}</span>
          <button type="button" className="dialog-text-action" disabled={!!state.pendingImageRead}
            onClick={() => showDraft('restore')}>恢复未发送的消息</button>
          <button type="button" className="dialog-text-action" disabled={!!state.pendingImageRead}
            onClick={() => showDraft('keep')}>继续编辑当前草稿</button>
        </div>}
        {!busy && !state.failedDraft && !!state.otherDrafts?.length && <div className="chat-space-notice" role="status">
          <span>另有 {state.otherDrafts.length} 份草稿保存在本聊天。</span>
          <button type="button" className="dialog-text-action" disabled={!!state.pendingImageRead}
            onClick={() => showDraft('next')}>{hasInput(state) ? '切换草稿' : '恢复草稿'}</button>
        </div>}
        {!feedback && !state.failedDraft && !state.otherDrafts?.length && state.retryRequestId && <div className="chat-space-notice" role="status">
          <span>上一条消息已恢复到草稿，请确认后发送。</span>
        </div>}
        {!group && retry && <div className="chat-space-notice">
          <span>部分操作可能已执行，请核对后再发送。</span>{retry}
        </div>}
        {state.restoredQueue && !state.failedDraft && <div className="chat-space-notice" role="status">
          <span>上次排队的消息已恢复到草稿，请确认后发送。</span>
          <button type="button" className="dialog-text-action" onClick={() => updateTemporary(id, { restoredQueue: false })}>知道了</button>
        </div>}
        {state.queued && <div className="chat-space-notice" role="status">
          <span>回复结束后发送，编辑会取消排队。</span>
          <button type="button" className="dialog-text-action" onClick={() => updateTemporary(id, { queued: false })}>取消排队</button>
        </div>}
        {state.selection.unavailable && <p className="chat-space-notice" role="status">
          {state.needsModelSetup ? <>
            <span>连接一个模型就能开始聊天，草稿会保留。</span>
            {onManage && <button type="button" className="dialog-text-action" onClick={onManage}>模型设置</button>}
          </> : '原模型不可用，请为这段聊天切换模型。'}
        </p>}
        {state.images.some(image => image.name.startsWith('视频抽帧 · ')) &&
          <p className="chat-space-notice" role="status">视频仅发送 6 帧画面拼图，不含音频。点击缩略图可预览。</p>}
        {hasUsableModel && state.images.length > 0 && state.selection.supportsImages === false &&
          <p className="chat-space-notice" role="alert">当前模型不支持图片。请更换模型或移除图片。</p>}
        {busy && !waiting && !approval.card && <ChatReplyProgress
          key={run} startedAt={state.runStartedAt ?? rows.at(-1)?.timestamp} stopping={stopping} onLocate={showQuote}
          replies={activeReply?.messages} results={toolResults} name={botSpeaker?.name}
          group={group} messages={messages} speaking={speaking} choosing={choosing} considering={state.considering} reviewing={state.reviewing} waitingIds={state.waitingIds} />}
        <div ref={composerRef} className={`composer temporary-composer${state.busy ? ' is-working' : ''}`} data-dictating={dictationMode}>
          {!isInlineDictating && <ComposerAtmosphere key={id} effort={state.selection.effectiveThinkingLevel}
            typing={state.draft.length} busy={state.busy} obscured={!!composerMenu}
            streaming={tailTurn?.kind === 'assistant' && tailTurn.messages.at(-1)?.content.at(-1)?.type === 'text'} />}
          {isInlineDictating && <InlineDictationBar hasExistingText={Boolean(state.draft.trim())} />}
          <span className="sr-only" role="status" aria-atomic="true">
            {state.compacting ? '正在压缩上下文' : state.pendingImageRead ? '正在添加附件' : composerMenu && !suggestions.loading ? `${composerOptionsCount} 个候选项` : ''}
          </span>
          {(state.images.length > 0 || state.textFiles.length > 0) && <AttachmentStrip className="composer-attachments temporary-attachments" role="group" aria-label="待发送的附件">{state.images.map((image, index) => <ComposerImageAttachment
            key={image.id}
            images={images}
            index={index}
            onRemove={() => updateTemporary(id, { images: state.images.filter(item => item.id !== image.id) })}
          />)}
            {state.textFiles.map((file, index) => <TextFile key={index} file={file}
              onRemove={() => updateTemporary(id, { textFiles: state.textFiles.filter(item => item !== file) })} />)}
          </AttachmentStrip>}
          {group && chatQuote && <GroupQuote quote={chatQuote} onLocate={() => showQuote(chatQuote)} onRemove={cancelQuote} />}
          {unconfirmed && (!composerMenu || !composerOptionsCount) && <div className="group-addresses" role="status">
            <span>开头的 @ 还没有匹配到房间成员。</span>
            <button type="button" className="dialog-text-action" onClick={chooseAgain}>重新点名</button>
            <button type="button" className="dialog-text-action" onClick={() => {
              setComposerMenu(null);
              updateTemporary(id, { literalMention: unconfirmed });
              editorRef.current?.focus();
            }}>作为正文保留</button>
          </div>}
          <div className="composer-input">
            {group && <RecipientChips group={group} ids={recipientIds} onChange={address} />}
            <ComposerEditor
              ref={editorRef}
              value={state.draft}
              scope={`temporary:${id}:${editorRevision}`}
              disableAtReferences
              commandNames={EMPTY_COMMANDS}
              aria-label="聊天消息"
              aria-autocomplete="list"
              aria-controls={composerMenu && !(unconfirmed && !composerOptionsCount) ? 'composer-suggestions' : undefined}
              aria-activedescendant={composerMenu && composerOptionsCount > composerMenuIndex ? `composer-suggestion-${composerMenuIndex}` : undefined}
              spellCheck={false}
              placeholder={state.busy ? '可以先写下一条消息…' : group ? '发到房间，输入 @ 点名…'
                : bot ? '发消息给' + bot.name + '…' : state.messages.length ? '继续聊天…' : '输入消息…'}
              onChange={(value, cursor) => {
                const prefix = group && !composing && unresolvedMention(value, state.literalMention) &&
                  leadingRecipients(group, value, cursor);
                if (prefix && editorRef.current) {
                  editorRef.current.replaceText(prefix.text, prefix.caret);
                  address([...new Set([...(recipientIds || []), ...prefix.ids])]);
                  return;
                }
                updateTemporary(id, { draft: value });
                updateComposerMenu(value, cursor);
              }}
              onClick={() => {
                updateComposerMenu(state.draft, editorRef.current?.selectionStart ?? state.draft.length);
              }}
              onPaste={event => {
                const editor = editorRef.current;
                if (!editor || readOnly) return;
                const files = [...event.clipboardData.files];
                const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
                const { baseText, offset } = planComposerPaste(editor.value, editor.selectionStart, editor.selectionEnd, text);
                // Let the normal address parser see a leading @ before folding the body.
                const addressFirst = group && !baseText.slice(0, offset).trim() && /^\s*[@＠]/u.test(text);
                const result = !addressFirst && !state.pendingImageRead && !composing
                  ? longChatText(text, state.textFiles, baseText) : undefined;
                if (!files.length && !result?.file) return;
                event.preventDefault();
                if (result?.file) {
                  editor.replaceText(baseText, offset);
                  updateTemporary(id, { textFiles: [...state.textFiles, result.file], error: '' });
                  setComposerMenu(null);
                } else if (text) editor.replaceSelection(text);
                if (files.length) void addTemporaryImages(id, files);
              }}
              onKeyDown={event => {
                const isComposing = composing || isComposingKey(event.nativeEvent);
                if (composerMenu) {
                  const menuAction = composerKeyAction({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    isComposing,
                    busy: state.busy,
                    menuOpen: true,
                    optionCount: composerOptionsCount,
                    canOpenMethods: suggestions.mentions[composerMenuIndex]?.type === 'mcp-server',
                    pending: suggestions.loading || !!suggestions.error || composerMenu.kind === 'capability',
                  });
                  if (menuAction === 'previous' || menuAction === 'next' || menuAction === 'select' || menuAction === 'methods' || menuAction === 'close' || menuAction === 'wait') {
                    event.preventDefault();
                    if (menuAction === 'previous') setComposerMenuIndex(index => (index - 1 + composerOptionsCount) % composerOptionsCount);
                    else if (menuAction === 'next') setComposerMenuIndex(index => (index + 1) % composerOptionsCount);
                    else if (menuAction === 'select') {
                      const command = builtins[composerMenuIndex]?.name;
                      if (command && (event.key === 'Tab' || composerMenu.query !== command)) {
                        const token = '/' + command;
                        editorRef.current?.replaceText(token + state.draft.slice(composerMenu.end), token.length);
                        setComposerMenuIndex(0);
                      } else selectComposerOption(composerMenuIndex);
                    }
                    else if (menuAction === 'methods') openMcpMethods(composerMenuIndex);
                    else if (menuAction === 'close') {
                      if (composerMenu.capabilityType && (composerMenu.mcpServer || state.draft[composerMenu.start] !== '/')) backInCapabilityMenu();
                      else setComposerMenu(null);
                    }
                    return;
                  }
                }
                if (!isComposing && chatQuote && event.key === 'Escape') {
                  event.preventDefault();
                  cancelQuote();
                  return;
                }
                const action = temporaryChatEnterAction({
                  ...submissionState,
                  draft: editorRef.current?.value ?? state.draft,
                  key: event.key,
                  shiftKey: event.shiftKey,
                  altKey: event.altKey,
                  isComposing,
                  keyCode: event.nativeEvent.keyCode,
                });
                if (action !== 'none' || (state.queued && event.key === 'Enter' && !event.shiftKey && !isComposing)) event.preventDefault();
                if (action === 'send') submit();
              }}
              onCompositionStart={() => { setComposing(true); }}
              onCompositionEnd={() => { setComposing(false); }}
              onBlur={event => {
                setComposing(false);
                const nextTarget = event.relatedTarget as Node | null;
                if (composerMenu && (!nextTarget || !event.currentTarget.closest('.composer-wrap')?.querySelector('.composer-picker')?.contains(nextTarget))) {
                  setComposerMenu(null);
                }
              }}
            />
          </div>
          {state.mountedPlugins.length > 0 && (
            <AttachmentStrip className="temporary-mounted-plugins" role="group" aria-label="已挂载插件">
              {state.mountedPlugins.map((plugin) => (
                <span
                  key={plugin.id}
                  className="temporary-mounted-plugin"
                  title={state.settings.toolsDisabled || state.noTools ? `「${plugin.name}」已挂载，本次不会调用工具` : `已为本条聊天挂载「${plugin.name}」插件工具`}
                >
                  <PluginMark id={plugin.id} icon={plugin.iconDataUrl} />
                  <span className="temporary-mounted-plugin-name">{plugin.name}</span>
                  <button
                    type="button"
                    className="temporary-mounted-plugin-remove"
                    disabled={state.busy}
                    aria-label={`取消挂载 ${plugin.name}`}
                    title={`取消挂载 ${plugin.name}`}
                    onClick={() => void unmountTemporaryPlugin(id, plugin.id)}
                  >
                    <X aria-hidden="true" />
                  </button>
                </span>
              ))}
            </AttachmentStrip>
          )}
          <div className="composer-bar">
            <div className="composer-left">
              <input ref={upload} type="file" multiple hidden
                onChange={event => { if (event.target.files) void addTemporaryImages(id, [...event.target.files]); event.target.value = ''; }} />
              <button type="button" className="composer-attach-button" disabled={!!state.pendingImageRead || readOnly}
                title="添加附件 · 文档提取文字，视频提取画面" aria-label="添加附件"
                onClick={() => upload.current?.click()}>
                {state.pendingImageRead ? <LoadingIndicator /> : <Paperclip />}
              </button>
              <ChatComposerOptions key={id} id={id} chat={state} compression={compression} onSettings={() => setSettingsId(id)} />
              <button type="button" className="composer-attach-button"
                aria-label="技能和工具" title="技能和工具（/ 命令与技能，$ 浏览全部）"
                aria-haspopup="listbox" aria-expanded={composerMenu?.kind === 'capability'}
                onMouseDown={event => event.preventDefault()}
                onClick={() => composerMenu?.kind === 'capability' ? setComposerMenu(null) : openCapabilities()}>
                <Sparkles aria-hidden="true" />
              </button>
              {group && <RecipientMenu group={group} ids={recipientIds}
                onChange={ids => updateTemporary(id, { recipientIds: ids })} />}
            </div>
            <div className="composer-right">
              {!group && state.needsModelSetup && state.selection.unavailable
                && <button type="button" className="scratch-setup" onClick={() => setSetup(true)}>连接模型</button>}
              <ScratchModelPicker
                key={id}
                resolveChoice={resolveChoice}
                selection={state.selection}
                scope={group ? 'room' : state.botId ? 'bot' : 'ordinary'}
                follows={state.settings.modelMode !== 'fixed'}
                disabled={state.historyStatus !== 'ready' || !!state.savingSettings || !!state.compacting}
                deferredNotice={state.busy ? '当前回复不受影响，切换后从下一轮生效' : undefined}
                onChoose={chooseModel}
              />
              {dictation && (
                <button
                  type="button"
                  className={`composer-mic-button ${dictation.isActive ? 'is-active' : ''}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => dictation.toggleFromButton({ preferElement: editorRef.current?.element ?? null })}
                  aria-label={dictation.isActive ? '结束语音听写' : '语音听写'}
                  title={dictation.isActive
                    ? `点击结束听写 · ${dictation.shortcutLabel}`
                    : dictation.enabled && dictation.ready
                      ? `语音听写 · ${dictation.shortcutLabel}`
                      : '配置语音听写'}
                >
                  <Mic size={16} aria-hidden="true" />
                </button>
              )}
              {state.busy && canSubmit && !state.queued && <button type="button" className="icon-button"
                title="排队发送" aria-label="排队发送" onClick={submit}><ListEnd aria-hidden /></button>}
              {state.busy
                ? <button type="button" className="send-button is-stop" disabled={stopping} aria-label={stopping ? '正在停止回复' : '停止回复'} title={stopping ? '正在停止回复' : '停止回复'} onClick={() => void stop()}>{stopping ? <LoadingIndicator /> : <Square aria-hidden="true" />}</button>
                : <button type="button" className="send-button" aria-label="发送消息" title={!hasUsableModel ? '选择可用模型后才能发送' : undefined} disabled={!canSubmit} onClick={submit}><ArrowUp /></button>}
            </div>
          </div>
        </div>
        {setup && <Suspense fallback={<PageLoading>正在打开模型连接…</PageLoading>}>
          <ChatModelSetup onClose={() => { setSetup(false); editorRef.current?.focus(); }}
            onConnected={async modelRef => {
              const request = ++modelRequest.current;
              const settings = { ...state.settings, modelMode: 'fixed' as const };
              const model = await readChatModel(id, state.botId, { modelRef, thinkingLevel: 'default', settings }, recipientIds);
              if (!ownsModelRequest(request)) return;
              if (model.needsModelSetup) throw Error('模型还未就绪，请重试刷新。');
              if (model.selection.unavailable) updateTemporary(id, { ...model, error: '' });
              else await saveChatSettings(id, settings, model.selection);
            }} />
        </Suspense>}
        {!state.messages.length && !group && !bot && !state.botId && <div className="scratch-ideas">
          {!library.loading && !library.error && templates.map(template => {
            const matches = library.bots.filter(item => item.name === template.name);
            const existing = matches.length === 1 && !matches[0].unavailable && matches[0];
            return <button type="button" key={template.name}
              title={existing ? '继续和' + template.name + '聊天' : matches.length ? '从我的 Bot 中选择' : '用模板新建' + template.name}
              onClick={() => existing ? history.openBot(existing.id) : manage({ template, create: !matches.length })}>
              {template.name}
            </button>;
          })}
        </div>}
      </div>}
    </div>
  </section>;
}
