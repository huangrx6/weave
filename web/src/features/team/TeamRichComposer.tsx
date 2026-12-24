import { useComposerMotion } from './useComposerMotion';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowUp,
  AtSign,
  FileCode2,
  FileText,
  Folder,
  Mic,
  MicOff,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { ComposerEditor, type ComposerEditorHandle } from '../conversation/composer/ComposerEditor';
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
import { ConversationImagePreview } from '../conversation/transcript/ConversationImageGallery';
import { useDictation } from '../speech/DictationProvider';
import { InlineDictationBar } from '../speech/InlineDictationBar';
import { useToast } from '../../shared/ui/Toast';
import type { ThreadFileRef, ThreadImageInput } from '../../types/team';
import './styles/team-composer.css';

export type PendingComposerImage = {
  id: string;
  dataUrl: string;
  alt: string;
};

export type TeamComposerSubmitPayload = {
  text: string;
  referencedFiles: ThreadFileRef[];
  images: ThreadImageInput[];
};

export type TeamRichComposerHandle = {
  focus: () => void;
  blur: () => void;
  insertText: (text: string) => void;
};

type TeamRichComposerProps = {
  scope: string;
  cwd?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  collapsedPlaceholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  canSubmit?: boolean;
  submitting?: boolean;
  running?: boolean;
  collapsible?: boolean;
  autoFocus?: boolean;
  showDictation?: boolean;
  submitAriaLabel?: string;
  variant?: 'chat' | 'launch';
  className?: string;
  tools?: ReactNode;
  footerExtra?: ReactNode;
  statusRow?: ReactNode;
  onStop?: () => Promise<void> | void;
  onSubmit: (payload: TeamComposerSubmitPayload) => Promise<boolean> | boolean;
};

const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const ACCEPTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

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

function readImageFile(file: File): Promise<PendingComposerImage> {
  if (file.size > MAX_IMAGE_BYTES || !ACCEPTED_IMAGE_MIMES.has(file.type)) {
    return Promise.reject(new Error('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      dataUrl: String(reader.result || ''),
      alt: file.name.replace(/\.[^.]+$/, '') || '图片',
    });
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

export const TeamRichComposer = forwardRef<TeamRichComposerHandle, TeamRichComposerProps>(function TeamRichComposer({
  scope,
  cwd = '',
  value,
  onChange,
  placeholder,
  collapsedPlaceholder,
  ariaLabel = '输入消息',
  disabled = false,
  canSubmit,
  submitting = false,
  running = false,
  collapsible = false,
  autoFocus = false,
  showDictation = true,
  submitAriaLabel,
  variant = 'chat',
  className = '',
  tools,
  footerExtra,
  statusRow,
  onStop,
  onSubmit,
}, forwardedRef) {
  const toast = useToast();
  const dictation = useDictation();
  const formRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<ComposerEditorHandle>(null);

  const [focused, setFocused] = useState(false);
  const [menu, setMenu] = useState<ComposerMenuState | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const [pendingFiles, setPendingFiles] = useState<ThreadFileRef[]>([]);
  const [pendingImages, setPendingImages] = useState<PendingComposerImage[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  const hasContent = Boolean(value.trim() || pendingFiles.length > 0 || pendingImages.length > 0);
  const isInlineDictating = Boolean(
    showDictation
    && dictation?.isActive
    && dictation.activeTargetElement
    && formRef.current?.contains(dictation.activeTargetElement),
  );
  const dictationMode = isInlineDictating
    ? (dictation?.phase === 'transcribing' || dictation?.phase === 'cleaning' ? 'processing' : 'listening')
    : undefined;
  // Project launch keeps the execution and model selectors accessible when compact.
  const expanded = !collapsible || focused || hasContent || Boolean(menu) || isInlineDictating;

  useComposerMotion(formRef, variant, expanded);

  // Return focus smoothly to the editor once inline dictation finishes.
  const wasInlineDictatingRef = useRef(false);
  useEffect(() => {
    if (wasInlineDictatingRef.current && !isInlineDictating) {
      if (collapsible) setFocused(true);
      window.requestAnimationFrame(() => editorRef.current?.focus());
    }
    wasInlineDictatingRef.current = isInlineDictating;
  }, [isInlineDictating, collapsible]);

  // Clear pending attachments when switching threads/scopes
  const prevScopeRef = useRef(scope);
  useEffect(() => {
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope;
      setPendingFiles([]);
      setPendingImages([]);
      setMenu(null);
    }
  }, [scope]);

  // Autofocus when requested (e.g. Project Home quick launch)
  useEffect(() => {
    if (!autoFocus) return;
    const raf = window.requestAnimationFrame(() => editorRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [autoFocus]);

  // Close menus and collapse an empty project launcher on outside click.
  useEffect(() => {
    if (!focused && !menu) return;
    // The launch form sits above the cards. Let a click land before moving its target.
    const outsideEvent = variant === 'launch' ? 'click' : 'pointerdown';
    const onOutside = (event: Event) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (formRef.current?.contains(target)) return;
      if (target.closest(POPOVER_SELECTOR)) return;
      setMenu(null);
      if (collapsible) {
        setFocused(false);
        editorRef.current?.element?.blur();
      }
    };
    document.addEventListener(outsideEvent, onOutside, true);
    return () => document.removeEventListener(outsideEvent, onOutside, true);
  }, [focused, menu, collapsible, variant]);

  useImperativeHandle(forwardedRef, () => ({
    focus: () => {
      if (collapsible) setFocused(true);
      window.requestAnimationFrame(() => editorRef.current?.focus());
    },
    blur: () => {
      setMenu(null);
      if (collapsible) setFocused(false);
      editorRef.current?.element?.blur();
    },
    insertText: (snippet: string) => {
      if (collapsible) setFocused(true);
      const editor = editorRef.current;
      if (editor) {
        editor.focus();
        editor.replaceSelection(snippet);
      } else {
        onChange(value ? `${value}${snippet}` : snippet);
      }
    },
  }), [collapsible, onChange, value]);

  // Full Weave suggestion engine: @file, $skill/mcp/plugin, #agent, /command
  const suggestions = useComposerSuggestions(menu, cwd);
  const commandNames = useMemo(
    () => new Set(suggestions.commands.map(c => c.name)),
    [suggestions.commands],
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
  }, [menu?.kind, menu?.capabilityType, menu?.mcpServer?.id, menu?.query, optionCount]);

  const handleAddImageFiles = useCallback(async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter(f => f.type.startsWith('image/'));
    if (!incoming.length) return;
    const room = Math.max(0, MAX_IMAGES - pendingImages.length);
    if (room === 0) {
      toast.warning(`每条消息最多附加 ${MAX_IMAGES} 张图片`);
      return;
    }
    const added: PendingComposerImage[] = [];
    for (const file of incoming.slice(0, room)) {
      try {
        added.push(await readImageFile(file));
      } catch (err) {
        toast.error(err);
      }
    }
    if (added.length) {
      setPendingImages(prev => [...prev, ...added].slice(0, MAX_IMAGES));
      if (collapsible) setFocused(true);
    }
  }, [pendingImages.length, toast, collapsible]);

  const handleEditorChange = (nextValue: string, caret: number) => {
    onChange(nextValue);
    setMenu(prev => composerMenuAt(nextValue, caret, prev));
  };

  const openTriggerMenu = (sigil: '@' | '$') => {
    if (disabled || submitting) return;
    if (menu && (menu.kind === 'file' || menu.kind === 'capability') && !menu.query) {
      const kind = sigil === '@' ? 'file' : 'capability';
      if (kind !== menu.kind) switchMenuCategory(kind);
      else {
        setMenu(null);
        editorRef.current?.focus();
      }
      return;
    }
    if (collapsible) setFocused(true);
    window.requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const curText = editor.value;
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      const previous = start === end ? composerMenuAt(curText, start) : null;
      if (previous && !previous.query && previous.kind === (sigil === '@' ? 'file' : 'capability')) {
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
      setMenu({
        kind: sigil === '@' ? 'file' : 'capability',
        query: '',
        start: nextCaret - 1,
        end: nextCaret,
      });
      setMenuIndex(0);
    });
  };

  const switchMenuCategory = (category: MentionCategory) => {
    if (!menu) return;
    const editor = editorRef.current;
    const sigil = category === 'file' ? '@' : category === 'agent' ? '#' : '$';
    const curText = editor?.value ?? value;
    const next = curText.slice(0, menu.start) + sigil + curText.slice(menu.end);
    const nextCaret = menu.start + 1;
    if (editor) {
      editor.focus();
      editor.replaceText(next, nextCaret);
    }
    onChange(next);
    setMenu({ kind: category, query: '', start: menu.start, end: nextCaret });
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

  const selectMenuOption = (index: number) => {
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

  const readyToSend = (canSubmit ?? true) && !disabled && !submitting && Boolean(value.trim());

  const triggerSubmit = useCallback(async () => {
    const cleaned = normalizeComposerText(editorRef.current?.value ?? value).trim();
    if (!cleaned || disabled || submitting || canSubmit === false) return;
    setMenu(null);
    const filesSnapshot = pendingFiles.slice();
    const imagesSnapshot: ThreadImageInput[] = pendingImages.map(img => ({ dataUrl: img.dataUrl, alt: img.alt }));
    const ok = await onSubmit({
      text: cleaned,
      referencedFiles: filesSnapshot,
      images: imagesSnapshot,
    });
    if (ok) {
      onChange('');
      setPendingFiles([]);
      setPendingImages([]);
      if (collapsible) {
        editorRef.current?.element?.blur();
        setFocused(false);
      }
    }
  }, [value, disabled, submitting, canSubmit, pendingFiles, pendingImages, onSubmit, onChange, collapsible]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (menu) {
      const action = composerKeyAction({
        key: event.key, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
        altKey: event.altKey, isComposing: false, busy: running, menuOpen: true, optionCount,
        canOpenMethods: suggestions.mentions[menuIndex]?.type === 'mcp-server',
        pending: suggestions.loading || Boolean(suggestions.error || menu.capabilityType),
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
      if (event.key === 'ArrowLeft' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
        && menu.kind === 'capability' && (menu.mcpServer || menu.capabilityType) && !menu.query) {
        event.preventDefault();
        menuBack();
        return;
      }
      if (action === 'select' || action === 'wait') {
        event.preventDefault();
        if (action === 'select') selectMenuOption(menuIndex);
        return;
      }
    }
    if (event.key === 'Escape') {
      if (collapsible) {
        event.preventDefault();
        setFocused(false);
        editorRef.current?.element?.blur();
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void triggerSubmit();
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const files = event.clipboardData?.files;
    if (!files || files.length === 0) return;
    const images = Array.from(files).filter(f => f.type.startsWith('image/'));
    if (images.length > 0) {
      event.preventDefault();
      void handleAddImageFiles(images);
    }
  };

  const handleDrop = (event: ReactDragEvent<HTMLFormElement>) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const images = Array.from(files).filter(f => f.type.startsWith('image/'));
    if (images.length > 0) {
      event.preventDefault();
      void handleAddImageFiles(images);
    }
  };

  const dictationBusy = Boolean(dictation?.isActive);
  const canDictate = Boolean(showDictation && dictation && !disabled && !submitting);
  const hasTypedText = Boolean(value.trim());
  const effectiveSendLabel = submitAriaLabel || '发送';
  const showFusedVoice = canDictate && (dictationBusy || (!hasTypedText && !running));
  const effectivePlaceholder = !expanded && collapsedPlaceholder
    ? collapsedPlaceholder
    : placeholder;

  const triggerDictation = (e?: { stopPropagation?: () => void }) => {
    e?.stopPropagation?.();
    if (!dictation) return;
    if (collapsible) setFocused(true);
    dictation.toggleFromButton({ preferElement: editorRef.current?.element ?? null });
  };

  const previewSlides = useMemo(
    () => pendingImages.map(img => ({ src: img.dataUrl, alt: img.alt })),
    [pendingImages],
  );

  const footerContent = (
    <div className="weave-composer-footer">
      <div className="weave-composer-tools">
        <div className="weave-composer-shortcuts">
          <button
            type="button"
            className={`weave-composer-tool-btn${menu?.kind === 'capability' ? ' is-open' : ''}`}
            disabled={disabled || submitting}
            aria-label="引用技能、MCP 或插件"
            aria-expanded={menu?.kind === 'capability'}
            aria-haspopup="listbox"
            title="引用技能、MCP、插件（快捷输入 $）"
            onClick={() => openTriggerMenu('$')}
          >
            <Sparkles size={16} />
          </button>

          {cwd && (
            <button
              type="button"
              className={`weave-composer-tool-btn${menu?.kind === 'file' ? ' is-open' : ''}`}
              disabled={disabled || submitting}
              aria-label="引用项目文件"
              aria-expanded={menu?.kind === 'file'}
              aria-haspopup="listbox"
              title="在正文内 @ 引用项目文件或文件夹（快捷输入 @，粘贴或拖入图片）"
              onClick={() => openTriggerMenu('@')}
            >
              <AtSign size={16} />
            </button>
          )}
        </div>
        {tools}
      </div>

      <div className="weave-composer-actions">
        {footerExtra}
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
        {variant === 'launch' && !expanded ? (
          <button type="button" className="weave-composer-send" aria-label="新建对话"
            onClick={() => editorRef.current?.focus()}><ArrowUp size={16} /></button>
        ) : showFusedVoice ? (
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
    <form
      ref={formRef}
      className={`weave-composer weave-composer--${variant}${className ? ` ${className}` : ''}`}
      data-expanded={expanded ? 'true' : 'false'}
      data-dictating={dictationMode}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
      }}
      onDrop={handleDrop}
      onFocus={(e) => {
        if (!collapsible) return;
        if (variant === 'launch' && !(e.target as Element).closest('.composer-editor')) return;
        setFocused(true);
      }}
      onClick={(e) => {
        if (collapsible && !expanded && !(e.target as Element).closest('button')) {
          setFocused(true);
          window.requestAnimationFrame(() => editorRef.current?.focus());
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void triggerSubmit();
      }}
    >

      {variant === 'launch' && <span className="weave-composer-shell" aria-hidden="true" />}
      {isInlineDictating && (
        <InlineDictationBar hasExistingText={Boolean(value.trim())} />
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
          onCategory={switchMenuCategory}
          onBack={menuBack}
          onOpenMethods={openMcpMethods}
          onRetry={suggestions.retry}
        />
      )}

      {(pendingImages.length > 0 || pendingFiles.length > 0) && (
        <div className="weave-composer-attachments" role="list" aria-label="待发送附件">
          {pendingImages.map((img, idx) => (
            <div key={img.id} className="weave-composer-image-chip" role="listitem">
              <button
                type="button"
                className="weave-composer-image-open"
                title={`${img.alt} · 点击预览`}
                aria-label={`预览图片 ${img.alt}`}
                onClick={() => setPreviewIndex(idx)}
              >
                <img src={img.dataUrl} alt={img.alt} draggable={false} />
              </button>
              <button
                type="button"
                className="weave-composer-chip-remove"
                aria-label={`移除图片 ${img.alt}`}
                title="移除"
                onClick={() => setPendingImages(prev => prev.filter(item => item.id !== img.id))}
              >
                <X size={11} />
              </button>
            </div>
          ))}
          {pendingFiles.map(file => {
            const key = `${file.kind}:${file.path}`;
            return (
              <span key={key} className="weave-composer-file-chip" role="listitem" title={file.path}>
                {file.isDirectory ? <Folder size={13} /> : file.kind === 'workspace' ? <FileCode2 size={13} /> : <FileText size={13} />}
                <span className="weave-composer-file-name">{file.isDirectory ? `${file.name}/` : file.name}</span>
                <button
                  type="button"
                  className="weave-composer-file-remove"
                  aria-label={`移除 ${file.name}`}
                  onClick={() => setPendingFiles(prev => prev.filter(item => `${item.kind}:${item.path}` !== key))}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="weave-composer-main">
        <ComposerEditor
          ref={editorRef}
          value={value}
          scope={scope}
          cwd={cwd || undefined}
          commandNames={commandNames}
          placeholder={effectivePlaceholder}
          readOnly={disabled || submitting}
          aria-label={ariaLabel}
          aria-description="Enter 发送，Shift + Enter 换行。输入 @ 引用文件、# 引用智能体、$ 引用技能或工具。"
          aria-autocomplete="list"
          aria-controls={menu && !isInlineDictating ? 'composer-suggestions' : undefined}
          aria-activedescendant={menu && !isInlineDictating && menuIndex < optionCount ? `composer-suggestion-${menuIndex}` : undefined}
          className={`weave-composer-editor${!expanded ? ' is-collapsed' : ''}`}
          onChange={handleEditorChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
      </div>

      {footerContent}
      {statusRow}

      {previewIndex !== null && previewSlides.length > 0 && (
        <ConversationImagePreview
          images={previewSlides}
          index={Math.min(previewIndex, previewSlides.length - 1)}
          onIndexChange={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      )}
    </form>
  );
});
