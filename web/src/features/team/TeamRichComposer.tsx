import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowUp,
  ListOrdered,
  AtSign,
  BookMinus,
  GitBranch,
  Gauge,
  Paperclip,
  Plus,
  Rocket,
  Mic,
  MicOff,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { ContextUsageChip, type ContextUsageProps } from '../conversation/composer/ContextUsageChip';
import { RoundContextPicker, type RoundContextOptions } from './RoundContextPicker';
import { ComposerEditor, type ComposerEditorHandle } from '../conversation/composer/ComposerEditor';
import { ComposerAtmosphere } from '../conversation/composer/ComposerAtmosphere';
import { ComposerEffortContext } from './composer-effort';
import { useMotionSuite } from '../../shared/ui/motion/MotionScene';
import type { ThinkingLevel } from '../../types/model-types';
import { ComposerSuggestions } from '../conversation/composer/ComposerSuggestions';
import {
  composerCapabilityCategories,
  composerMenuAt,
  type ComposerMenuState,
  type MentionCategory,
} from '../conversation/composer/composer-menu';
import {
  formatAgentReference,
  formatCapabilityReference,
  formatFileReference,
  insertComposerToken,
  normalizeComposerText,
} from '../conversation/composer/references';
import { useComposerSuggestions } from '../conversation/composer/useComposerSuggestions';
import { composerKeyAction } from '../conversation/composer/composer-submit';
import { useAttachmentDrop } from '../conversation/composer/useAttachmentDrop';
import { AttachmentStrip } from '../conversation/composer/AttachmentStrip';
import { ComposerFileAttachment } from '../conversation/composer/ComposerFileAttachment';
import { ComposerImageAttachment } from '../conversation/composer/ComposerImageAttachment';
import { useTeamAttachments, type TeamAttachmentDraft } from './useTeamAttachments';
import { memorySkip, skipMemoryOnce, subscribeMemoryDraft } from './thread-memory';
import { useCliMemoryReview } from './CliMemoryReview';
import type { CliMemorySelection } from '../../types/role-memory';
import { useDictation } from '../speech/DictationProvider';
import { InlineDictationBar } from '../speech/InlineDictationBar';
import type { ThreadFileRef, ThreadImageInput } from '../../types/team';
import './styles/team-composer.css';

export type TeamComposerSubmitPayload = {
  text: string;
  skipProjectMemory?: true;
  cliMemory?: CliMemorySelection;
  referencedFiles: ThreadFileRef[];
  images: ThreadImageInput[];
};

export type TeamRichComposerHandle = {
  focus: () => void;
  blur: () => void;
};

type TeamRichComposerProps = {
  scope: string;
  attachmentDraft?: TeamAttachmentDraft;
  memoryScope?: string;
  cliMemoryThreadId?: string;
  cwd?: string;
  value: string;
  onChange: (value: string, reason?: 'sent') => void;
  placeholder: string;
  ariaLabel?: string;
  disabled?: boolean;
  canSubmit?: boolean;
  submitting?: boolean;
  running?: boolean;
  streaming?: boolean;
  autoFocus?: boolean;
  showDictation?: boolean;
  submitAriaLabel?: string;
  className?: string;
  roundContext?: RoundContextOptions;
  contextUsage?: ContextUsageProps;
  delivery?: { disabled: boolean; prepare: () => void };
  tools?: ReactNode;
  footerExtra?: ReactNode;
  cliRole?: boolean;
  /** A text-only destination must not import local files, even via paste or drop. */
  textOnly?: boolean;
  onAttachmentBlocked?: () => void;
  statusRow?: ReactNode;
  onStop?: () => Promise<void> | void;
  onPreview?: (payload: TeamComposerSubmitPayload) => void;
  onSubmit: (payload: TeamComposerSubmitPayload) => Promise<boolean> | boolean;
};

const POPOVER_SELECTOR = [
  'dialog',
  '[role="dialog"]',
  '[role="listbox"]',
  '[role="menu"]',
  '.thread-picker',
  '.pi-select-menu',
  '.thread-model-menu',
  '.composer-picker',
  '.context-usage-panel',
  '.studio-lightbox',
].join(',');

export const TeamRichComposer = forwardRef<TeamRichComposerHandle, TeamRichComposerProps>(function TeamRichComposer({
  scope,
  attachmentDraft,
  memoryScope,
  cliMemoryThreadId,
  cwd = '',
  value,
  onChange,
  placeholder,
  ariaLabel = '输入消息',
  disabled = false,
  canSubmit,
  submitting = false,
  running = false,
  streaming = false,
  autoFocus = false,
  showDictation = true,
  submitAriaLabel,
  className = '',
  roundContext,
  contextUsage,
  delivery,
  tools,
  footerExtra,
  cliRole = false,
  textOnly = false,
  onAttachmentBlocked,
  statusRow,
  onStop,
  onPreview,
  onSubmit,
}, forwardedRef) {
  const dictation = useDictation();
  const formRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const skip = useSyncExternalStore(subscribeMemoryDraft, () => memorySkip(memoryScope));
  const { review, dialog } = useCliMemoryReview(memoryScope ? cliMemoryThreadId : undefined);
  function toggleMemory() {
    if (!memoryScope || disabled || submitting) return;
    if (skip) skip.clear();
    else skipMemoryOnce(memoryScope);
    setMenu(null);
    editorRef.current?.focus();
  }

  const [effort, setEffort] = useState<ThinkingLevel>();
  const trackEffort = useMotionSuite() !== 'custom';
  const addButton = useRef<HTMLButtonElement>(null);
  const [tool, setTool] = useState<'menu' | 'context' | 'usage' | null>(null);
  const [requestedMenu, setMenu] = useState<ComposerMenuState | null>(null);
  const menu = textOnly || (cliRole && requestedMenu?.kind !== 'file') ? null : requestedMenu;
  const [menuIndex, setMenuIndex] = useState(0);
  const { images: pendingImages, files: pendingFiles, setImages: setPendingImages,
    setFiles: setPendingFiles, importing, add } = useTeamAttachments(scope, textOnly ? undefined : attachmentDraft);

  const isInlineDictating = Boolean(
    showDictation
    && dictation?.isActive
    && dictation.activeTargetElement
    && formRef.current?.contains(dictation.activeTargetElement),
  );
  const dictationMode = isInlineDictating
    ? (dictation?.phase === 'transcribing' || dictation?.phase === 'cleaning' ? 'processing' : 'listening')
    : undefined;

  // Return focus smoothly to the editor once inline dictation finishes.
  const wasInlineDictatingRef = useRef(false);
  useEffect(() => {
    if (wasInlineDictatingRef.current && !isInlineDictating) {
      window.requestAnimationFrame(() => editorRef.current?.focus());
    }
    wasInlineDictatingRef.current = isInlineDictating;
  }, [isInlineDictating]);

  useEffect(() => { setMenu(null); setTool(null); }, [scope, cliRole, textOnly]);
  const toolUnavailable = (tool === 'context' && !roundContext) || (tool === 'usage' && !contextUsage);
  useEffect(() => {
    if (isInlineDictating || toolUnavailable) setTool(null);
  }, [isInlineDictating, toolUnavailable]);

  useEffect(() => {
    if (!autoFocus) return;
    const raf = window.requestAnimationFrame(() => editorRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [autoFocus]);

  // Keep suggestions open while interacting with their popovers.
  useEffect(() => {
    if (!menu) return;
    const onOutside = (event: Event) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (formRef.current?.contains(target)) return;
      const popover = target.closest(POPOVER_SELECTOR);
      if (popover && popover !== formRef.current?.closest('dialog')) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => document.removeEventListener('pointerdown', onOutside, true);
  }, [menu]);

  useImperativeHandle(forwardedRef, () => ({
    focus: () => {
      window.requestAnimationFrame(() => editorRef.current?.focus());
    },
    blur: () => {
      setTool(null);
      setMenu(null);
      editorRef.current?.element?.blur();
    },
  }), []);

  // CLI roles accept literal commands. Only project file suggestions are shared.
  const suggestions = useComposerSuggestions(menu, cwd);
  const commandNames = useMemo(
    () => new Set(cliRole ? [] : suggestions.commands.map(c => c.name)),
    [cliRole, suggestions.commands],
  );
  const optionCount = menu
    ? (menu.kind === 'slash'
      ? suggestions.commandOptions.length
      : menu.kind === 'capability' && !menu.capabilityType
        ? composerCapabilityCategories.length
        : suggestions.mentions.length)
    : 0;

  useEffect(() => {
    setMenuIndex(0);
  }, [menu?.kind, menu?.capabilityType, menu?.mcpServer?.id, menu?.directory, menu?.query, optionCount]);

  const handleEditorChange = (nextValue: string, caret: number) => {
    onChange(nextValue);
    if (!textOnly) setMenu(prev => composerMenuAt(nextValue, caret, prev, cliRole ? { kinds: ['file'] } : undefined));
  };

  const openTriggerMenu = (sigil: '@' | '$') => {
    if (disabled || submitting) return;
    const editor = editorRef.current;
    if (!editor) return;
    const curText = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.focus();
    const kind = sigil === '@' ? 'file' : 'capability';
    const previous = start === end ? composerMenuAt(curText, start) : null;
    if (previous && !previous.query && (previous.kind === 'file' || previous.kind === 'capability')) {
      if (previous.kind !== kind) return switchMenuCategory(kind, previous);
      setMenu(previous);
      setMenuIndex(0);
      return;
    }
    const before = curText.slice(0, start);
    const after = curText.slice(end);
    const prefix = before && !/[\s(（[【]$/u.test(before) ? ' ' : '';
    const inserted = `${prefix}${sigil}`;
    const next = before + inserted + after;
    const nextCaret = before.length + inserted.length;
    editor.replaceText(next, nextCaret);
    onChange(next);
    setMenu({ kind, query: '', start: nextCaret - 1, end: nextCaret });
    setMenuIndex(0);
  };

  const switchMenuCategory = (category: MentionCategory, source = menu) => {
    if (!source) return;
    const editor = editorRef.current;
    const sigil = category === 'file' ? '@' : category === 'agent' ? '#' : '$';
    const curText = editor?.value ?? value;
    const next = curText.slice(0, source.start) + sigil + curText.slice(source.end);
    const nextCaret = source.start + 1;
    if (editor) {
      editor.focus();
      editor.replaceText(next, nextCaret);
    }
    onChange(next);
    setMenu({ kind: category, query: '', start: source.start, end: nextCaret });
    setMenuIndex(0);
  };

  const openMcpMethods = (index: number) => {
    if (!menu || menu.kind !== 'capability') return;
    const item = suggestions.mentions[index];
    if (!item || item.type !== 'mcp-server') return;
    setMenu({
      ...menu,
      mcpServer: { id: item.id, name: item.name, parentQuery: menu.query },
      query: '',
    });
    setMenuIndex(0);
  };

  const menuBack = () => {
    if (menu?.kind === 'file' && menu.fileParent) {
      setMenu(menu.fileParent);
      setMenuIndex(0);
      editorRef.current?.focus();
      return;
    }
    if (!menu || menu.kind !== 'capability') return;
    if (menu.mcpServer) {
      setMenu({ ...menu, mcpServer: undefined, query: menu.mcpServer.parentQuery });
      setMenuIndex(0);
      return;
    }
    if (menu.capabilityType) {
      setMenu({ ...menu, capabilityType: undefined, query: '' });
      setMenuIndex(0);
    }
  };

  const selectMenuOption = (index: number, referenceDirectory = false) => {
    if (!menu) return;
    if (menu.kind === 'capability' && !menu.capabilityType) {
      const cat = composerCapabilityCategories[index];
      if (!cat) return;
      setMenu({ ...menu, capabilityType: cat.type });
      setMenuIndex(0);
      return;
    }
    let token = '';
    if (menu.kind === 'slash') {
      const cmd = suggestions.commandOptions[index];
      if (!cmd) return;
      token = `/${cmd.name}`;
    } else {
      const mention = suggestions.mentions[index];
      if (!mention) return;
      if (mention.type === 'directory' && !referenceDirectory) {
        setMenu({ ...menu, query: '', directory: mention.path, fileParent: menu });
        setMenuIndex(0);
        editorRef.current?.focus();
        return;
      }
      token = mention.type === 'secret' ? `{{secret:${mention.name}}}` : 'path' in mention
        ? formatFileReference(mention.path + (mention.type === 'directory' ? '/' : ''))
        : mention.type === 'agent'
          ? formatAgentReference(mention)
          : formatCapabilityReference(mention);
    }
    const editor = editorRef.current;
    const insertion = insertComposerToken(editor?.value ?? value, menu.start, menu.end, token);
    onChange(insertion.text);
    if (editor) {
      editor.focus();
      editor.replaceText(insertion.text, insertion.caret);
    }
    setMenu(null);
  };

  const hasTypedText = Boolean(value.trim());
  const readyToSend = (canSubmit ?? true) && !disabled && !submitting && !importing && hasTypedText;

  async function triggerSubmit(preview = false) {
    const cleaned = normalizeComposerText(editorRef.current?.value ?? value).trim();
    if (!cleaned || disabled || submitting || importing || canSubmit === false) return;
    setMenu(null);
    const filesSnapshot = pendingFiles.slice();
    const imagesSnapshot: ThreadImageInput[] = pendingImages.map(img => ({ dataUrl: img.src, alt: img.alt }));
    const cliMemory = !skip && memoryScope && cliMemoryThreadId ? await review(cleaned) : undefined;
    if (cliMemory === null || (cliMemoryThreadId && normalizeComposerText(editorRef.current?.value ?? value).trim() !== cleaned)) return;
    const payload: TeamComposerSubmitPayload = {
      text: cleaned,
      ...(cliMemory && { cliMemory }),
      ...(skip && { skipProjectMemory: true }),
      referencedFiles: filesSnapshot,
      images: imagesSnapshot,
    };
    if (preview) return onPreview?.(payload);
    const ok = await onSubmit(payload);
    if (ok) {
      skip?.clear();
      onChange('', 'sent');
      setPendingFiles(current => current.filter(file => !pendingFiles.includes(file)));
      setPendingImages(current => current.filter(image => !pendingImages.includes(image)));
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingKey(event.nativeEvent)) return;
    if (menu) {
      const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (plain && menu.kind === 'file') {
        if (event.key === 'ArrowRight' && suggestions.mentions[menuIndex]?.type === 'directory') {
          event.preventDefault();
          selectMenuOption(menuIndex);
          return;
        }
        if (menu.fileParent && (event.key === 'ArrowLeft' || event.key === 'Backspace')) {
          event.preventDefault();
          menuBack();
          return;
        }
      }
      const action = composerKeyAction({
        key: event.key, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
        altKey: event.altKey, isComposing: false, busy: running, menuOpen: true, optionCount,
        canOpenMethods: suggestions.mentions[menuIndex]?.type === 'mcp-server',
        pending: menu.kind === 'file' || suggestions.loading || Boolean(suggestions.error || menu.capabilityType),
      });
      if (action === 'close') {
        event.preventDefault();
        event.stopPropagation();
        if (menu.kind === 'capability' && (menu.mcpServer || menu.capabilityType)) {
          menuBack();
        } else {
          setMenu(null);
        }
        return;
      }
      if (action === 'next' || action === 'previous') {
        event.preventDefault();
        setMenuIndex(i => (i + (action === 'next' ? 1 : -1) + optionCount) % optionCount);
        return;
      }
      if (action === 'methods') {
        event.preventDefault();
        openMcpMethods(menuIndex);
        return;
      }
      if (event.key === 'ArrowLeft' && plain
        && menu.kind === 'capability' && (menu.mcpServer || menu.capabilityType) && !menu.query) {
        event.preventDefault();
        menuBack();
        return;
      }
      if (action === 'select' || action === 'wait') {
        event.preventDefault();
        if (action === 'select') selectMenuOption(menuIndex, event.key === 'Tab');
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void triggerSubmit();
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (!files.length || disabled || submitting) return;
    event.preventDefault();
    if (textOnly) return onAttachmentBlocked?.();
    void add(files);
  };

  const dropAttachments = useAttachmentDrop(formRef, scope, Boolean(textOnly || disabled || submitting || importing || isInlineDictating));
  const handleDrop = (event: ReactDragEvent<HTMLFormElement>) => {
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    event.preventDefault();
    if (textOnly) return onAttachmentBlocked?.();
    if (!disabled && !submitting) dropAttachments(event, () => add(files));
  };

  const dictationBusy = Boolean(dictation?.isActive);
  const canDictate = Boolean(showDictation && dictation && !disabled && !submitting);
  const effectiveSendLabel = submitAriaLabel || '发送';
  const showFusedVoice = canDictate && (dictationBusy || (!hasTypedText && !running));

  const triggerDictation = (e?: { stopPropagation?: () => void }) => {
    e?.stopPropagation?.();
    if (!dictation) return;
    dictation.toggleFromButton({ preferElement: editorRef.current?.element ?? null });
  };

  function toolActions(): MenuAction[] {
    const locked = disabled || submitting;
    const items: MenuAction[] = [
      { label: '添加附件', icon: Paperclip, disabled: locked || importing, run: () => void add() },
    ];
    if (cwd) items.push({ label: '引用项目文件', icon: AtSign, shortcut: ['@'], disabled: locked, run: () => openTriggerMenu('@') });
    if (!cliRole) items.push({ label: '引用技能、MCP 或插件', icon: Sparkles, shortcut: ['$'], disabled: locked, run: () => openTriggerMenu('$') });
    if (roundContext) items.push({ label: '选择上下文', icon: GitBranch, dividerBefore: true,
      disabled: roundContext.disabled, run: () => setTool('context') });
    if (contextUsage) items.push({ label: '上下文用量', icon: Gauge, dividerBefore: !roundContext, run: () => setTool('usage') });
    if (memoryScope) items.push({ label: '本次跳过记忆', icon: BookMinus, checked: !!skip, disabled: locked,
      dividerBefore: !roundContext && !contextUsage, run: toggleMemory });
    if (delivery) items.push({ label: '自动交付', icon: Rocket, dividerBefore: true, disabled: delivery.disabled, run: delivery.prepare });
    return items;
  }

  const footerContent = (
    <div className="weave-composer-footer">
      <div className="weave-composer-tools">
        {!textOnly && <>
          <button ref={addButton} type="button" className="weave-composer-tool-btn weave-composer-add"
            aria-label="添加与更多" title="添加与更多" aria-haspopup="menu" aria-expanded={tool === 'menu'}
            disabled={(disabled || submitting) && !contextUsage && !roundContext && !delivery}
            onClick={() => { setMenu(null); setTool(tool === 'menu' ? null : 'menu'); }}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              setMenu(null);
              setTool('menu');
            }}>
            <Plus size={18} aria-hidden />
          </button>
          {tool === 'menu' && addButton.current && <ActionMenu anchor={addButton.current} placement="above"
            label="添加与更多" items={toolActions()} onClose={() => setTool(null)} />}
          {roundContext && <RoundContextPicker {...roundContext} open={tool === 'context'}
            onOpenChange={open => setTool(open ? 'context' : null)} />}
          {contextUsage && <ContextUsageChip {...contextUsage} opener={addButton} open={tool === 'usage'}
            onOpenChange={open => setTool(open ? 'usage' : null)} />}
        </>}
        {tools}
        {onPreview && <button type="button" className="weave-composer-tool-btn" aria-label="发送预览"
          disabled={!readyToSend} onClick={() => void triggerSubmit(true)}><ListOrdered size={16} />预览</button>}
      </div>

      <div className="weave-composer-actions">
        <ComposerEffortContext.Provider value={trackEffort ? setEffort : null}>
          {footerExtra}
        </ComposerEffortContext.Provider>
        {running && onStop && (
          <button
            type="button"
            className="weave-composer-stop"
            title="停止当前生成"
            aria-label="停止当前生成"
            onClick={() => void onStop()}
          >
            <Square size={12} />
          </button>
        )}
        {showFusedVoice ? (
          <button
            type="button"
            className={`weave-composer-voice-btn${dictationBusy ? ' is-recording' : ''}`}
            aria-label={dictationBusy ? '停止语音输入' : '语音输入'}
            title={dictationBusy ? '停止语音输入' : `点击语音输入 · 输入文字后自动切换为${effectiveSendLabel}`}
            onClick={triggerDictation}
          >
            {dictationBusy ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
        ) : (!running || readyToSend) ? (
          <button
            type="submit"
            className="weave-composer-send"
            disabled={!readyToSend}
            aria-label={effectiveSendLabel}
            title={`${effectiveSendLabel}（Enter 发送 · Shift + Enter 换行）`}
          >
            <ArrowUp size={15} />
          </button>
        ) : null}
      </div>
    </div>
  );

  return (
    <><form
      ref={formRef}
      className={`weave-composer weave-composer--chat${className ? ` ${className}` : ''}`}
      data-dictating={dictationMode}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
      }}
      onDrop={handleDrop}
      onSubmit={(e) => {
        e.preventDefault();
        void triggerSubmit();
      }}
    >

      {!isInlineDictating && <ComposerAtmosphere key={scope} effort={trackEffort ? effort : undefined}
        typing={value.length} busy={running || submitting} streaming={streaming} obscured={!!menu || !!tool} />}
      {isInlineDictating && (
        <InlineDictationBar hasExistingText={hasTypedText} />
      )}

      {menu && !isInlineDictating && (
        <ComposerSuggestions
          menu={menu}
          commandOptions={suggestions.commandOptions}
          mentionOptions={suggestions.mentions}
          loading={suggestions.loading}
          error={suggestions.error}
          activeIndex={menuIndex}
          workspace={cwd}
          onHover={setMenuIndex}
          onSelect={selectMenuOption}
          onCategory={cliRole ? undefined : switchMenuCategory}
          onBack={menuBack}
          onOpenMethods={openMcpMethods}
          onRetry={suggestions.retry}
        />
      )}

      {skip && <button type="button" className="weave-memory-skip" onClick={toggleMemory} disabled={disabled || submitting}
        aria-label="取消本次跳过项目经验与团队共识" title="本次不读取项目经验与团队共识，也不生成记忆建议。点击取消">
        <BookMinus size={13} aria-hidden />本次跳过经验与共识<X size={13} aria-hidden />
      </button>}
      {(pendingImages.length > 0 || pendingFiles.length > 0) && (
        <AttachmentStrip className="weave-composer-attachments composer-attachments" role="group" aria-label="待发送附件">
          {pendingImages.map((image, index) => <ComposerImageAttachment key={image.id} images={pendingImages} index={index}
            onRemove={() => setPendingImages(previous => previous.filter(item => item.id !== image.id))} />)}
          {pendingFiles.map(file => <ComposerFileAttachment key={file.path} file={{ ...file, source: file.kind, cwd }}
            onRemove={() => setPendingFiles(previous => previous.filter(item => item.path !== file.path))} />)}
        </AttachmentStrip>
      )}

      <div className="weave-composer-main">
        <ComposerEditor
          ref={editorRef}
          value={value}
          scope={scope}
          cwd={cwd || undefined}
          disableAtReferences={textOnly}
          commandNames={commandNames}
          placeholder={placeholder}
          readOnly={disabled || submitting}
          aria-label={ariaLabel}
          aria-description={textOnly ? '仅发送文字和所选摘录。Enter 发送，Shift + Enter 换行。' : cliRole ? 'Enter 发送，Shift + Enter 换行。输入 @ 引用文件。'
            : 'Enter 发送，Shift + Enter 换行。输入 @ 引用文件、# 引用 Bot、$ 引用技能或工具。'}
          aria-autocomplete={textOnly ? 'none' : 'list'}
          aria-controls={menu && !isInlineDictating ? 'composer-suggestions' : undefined}
          aria-activedescendant={menu && !isInlineDictating && menuIndex < optionCount ? `composer-suggestion-${menuIndex}` : undefined}
          className="weave-composer-editor"
          onChange={handleEditorChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
      </div>

      {footerContent}
      {statusRow}
    </form>{dialog}</>
  );
});
