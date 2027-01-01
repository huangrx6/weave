import { useLayoutEffect, useRef, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronDown, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { thinkingLabels, type ThinkingLevel } from '../../types/model-types';
import './styles/model-picker-dialog.css';
import './styles/catalog-directory.css';

export function ModelPickerTrigger({ icon, label, caption, effort, hint, open, disabled, onOpen, field, showChevron, className = '' }: {
  icon: ReactNode;
  field?: boolean;
  showChevron?: boolean;
  label: string;
  caption: string;
  effort?: ThinkingLevel;
  hint?: string;
  open: boolean;
  disabled?: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const intensity = effort && effort !== 'default' ? thinkingLabels[effort] : '';
  const description = [caption, intensity, hint].filter(Boolean).join(' · ');
  return <button className={`thread-model-trigger ${field ? 'model-field-trigger' : ''} ${className}`.trim()} type="button" disabled={disabled}
    aria-label={label} aria-haspopup="dialog" aria-expanded={open}
    aria-description={description} title={description} onClick={onOpen}>
    {icon}<span>{caption}</span>{intensity && <strong>{intensity}</strong>}
    {field ? <ChevronRight aria-hidden /> : showChevron && <ChevronDown size="var(--icon-xs)" aria-hidden />}
  </button>;
}

function navigateModels(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
  const { key, target } = event;
  const input = target instanceof HTMLInputElement;
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && (input || (key !== 'Home' && key !== 'End'))) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-list button:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(target as HTMLButtonElement);
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
    : key === 'ArrowDown' ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
  items[next].focus();
}

/** The caller owns a staged choice. Only confirmation may change the active conversation. */
export function ModelPickerDialog({ title, navigation, navScrollTop, heading, tools, children, tuning, feedback, saving, directory,
  confirmDisabled, onManage, onBack, onClose, onConfirm }: {
  title: string;
  navigation?: ReactNode;
  navScrollTop?: MutableRefObject<number>;
  heading: string;
  tools?: ReactNode;
  directory?: { focusThinking?: boolean; loading?: boolean; query: string; custom?: boolean; search: (value: string) => void; usage?: { index: number; content: ReactNode }; closeUsage: () => void };
  children: ReactNode;
  tuning?: ReactNode;
  feedback?: ReactNode;
  saving: boolean;
  confirmDisabled?: boolean;
  onManage?: () => void;
  onBack?: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const closePicker = () => void dismiss(onClose);
  const navRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    if (navScrollTop && navScrollTop.current > 0) nav.scrollTop = navScrollTop.current;
    // Keep the active source visible when the window is resized.
    const revealSelection = () => nav.querySelector('button[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [navScrollTop]);
  const hasDirectory = !!directory;
  const showHeader = !directory || !!navigation || directory.loading;
  const usageIndex = directory?.usage?.index;
  const usageTrigger = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // The summary unmounts while showing details. Restore the original opener
    // even after browsing several other periods in the detail pane.
    if (usageIndex !== undefined && usageTrigger.current === undefined) {
      usageTrigger.current = usageIndex;
      dialog.querySelector<HTMLButtonElement>('.catalog-usage button')?.focus({ preventScroll: true });
    }
    if (usageIndex === undefined && usageTrigger.current !== undefined) {
      const opener = usageTrigger.current;
      usageTrigger.current = undefined;
      if (dialog.ownerDocument.activeElement === document.body || dialog.ownerDocument.activeElement === dialog) {
        const trigger = dialog.querySelector<HTMLButtonElement>(`[data-quota-index="${opener}"]:enabled`)
          ?? dialog.querySelector<HTMLButtonElement>('.thread-picker-quotas button:enabled');
        trigger?.focus();
      }
    }
  }, [dialogRef, usageIndex]);
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!hasDirectory || focused.current || window.matchMedia('(pointer: coarse)').matches) return;
    if (directory?.loading) return;
    focused.current = true;
    const dialog = dialogRef.current;
    if (dialog && document.activeElement !== dialog && document.activeElement !== document.body && document.activeElement !== searchRef.current) return;
    const slider = directory?.focusThinking && dialog?.querySelector<HTMLElement>('[role="slider"]');
    (slider || searchRef.current)?.focus({ preventScroll: !slider });
  }, [dialogRef, hasDirectory, directory?.focusThinking, directory?.loading]);

  function clearSearch() {
    directory?.search('');
    searchRef.current?.focus({ preventScroll: true });
  }

  function dismissLayer() {
    if (saving) return;
    if (directory?.usage) directory.closeUsage();
    else if (directory?.query) clearSearch();
    else closePicker();
  }

  function handleKeys(event: KeyboardEvent<HTMLDialogElement>) {
    onKeyDown(event);
    if (!directory || event.defaultPrevented || isComposingKey(event.nativeEvent) ||
      (event.target as Element).closest('dialog') !== event.currentTarget) return;
    // Handle subviews before Chromium can close the entire dialog on repeated Escape.
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissLayer();
      return;
    }
    if (saving || directory.loading) return;
    const input = searchRef.current;
    const shortcut = event.ctrlKey || event.metaKey;
    if (event.key === 'Enter' && !directory.usage) {
      if (shortcut) {
        event.preventDefault();
        event.stopPropagation();
        if (!confirmDisabled && !event.repeat) onConfirm();
        return;
      }
      // Enter in the filter only stages a match. Applying it remains explicit.
      if (event.target === input && directory.query.trim()) {
        event.preventDefault();
        const first = event.currentTarget.querySelector<HTMLButtonElement>('.model-list button:not(:disabled)');
        first?.focus();
        first?.click();
        return;
      }
    }
    const find = shortcut && event.key.toLowerCase() === 'f';
    const type = event.target !== input && !shortcut && !event.altKey && event.key.length === 1 && event.key !== ' ';
    if (find || type) {
      event.preventDefault();
      event.stopPropagation();
      directory.closeUsage();
      input?.focus({ preventScroll: true });
      if (find) input?.select();
      else directory.search(event.key);
    } else if (event.target === event.currentTarget && event.key.startsWith('Arrow')) navigateModels(event);
  }

  const back = onBack && <button type="button" className="icon-button" disabled={saving} aria-label="返回 Bot 配置"
    title="返回 Bot 配置" onClick={onBack}><ArrowLeft size={16} /></button>;
  const close = <button type="button" className="icon-button thread-picker-close" disabled={saving} aria-label="关闭" onClick={closePicker}><X size={17} /></button>;
  const manage = onManage && <button type="button" className="thread-picker-manage dialog-text-action" disabled={saving}
    onClick={() => void dismiss(() => { onClose(); onManage(); })}><SlidersHorizontal size={16} />管理常用模型</button>;
  const footer = <>
    {feedback && <div className="thread-picker-feedback">{feedback}</div>}
    <footer className="dialog-frame-footer">
      {manage && <div className="dialog-footer-start">{manage}</div>}
      <button type="button" className="spatial-secondary-btn" disabled={saving} onClick={closePicker}>取消</button>
      <button type="button" className="spatial-primary-btn" disabled={saving || confirmDisabled}
        aria-keyshortcuts={directory ? 'Control+Enter Meta+Enter' : undefined}
        title={directory ? '确认选择（⌘ / Ctrl + Enter）' : undefined} onClick={onConfirm}>{saving ? '保存中…' : '确定'}</button>
    </footer>
  </>;
  return createPortal(<dialog className="thread-picker native-dialog-motion modal-surface" data-dialog-size="lg"
    aria-label={title} ref={dialogRef} onKeyDown={handleKeys}
    onCancel={e => { e.preventDefault(); dismissLayer(); }}
    onClick={e => { if (e.target === e.currentTarget && !saving) closePicker(); }}>
    <div className="thread-picker-content">
      {showHeader && <header className="dialog-frame-header">{back}<h2 title={title}>{title}</h2>{close}</header>}
      <div className="thread-picker-body" data-sources={hasDirectory || undefined}>
        {navigation && <aside className="thread-picker-sidebar">
          <nav ref={navRef} aria-label="执行者" onScroll={e => {
            if (navScrollTop) navScrollTop.current = e.currentTarget.scrollTop;
          }}>{navigation}</nav>
        </aside>}
        {directory?.loading ? <LoadingState variant="panel" className="thread-picker-loading">正在读取模型…</LoadingState> : directory ? <>
          <section className="thread-picker-directory" aria-label="模型目录" onKeyDown={navigateModels}>
            <div className="thread-picker-tools">
              {!showHeader && back}<strong title={heading}>{heading}</strong>
              {tools}
            </div>
            <div className="search-field thread-picker-search">
              <Search aria-hidden="true" />
              <input ref={searchRef} aria-label="搜索模型" placeholder={directory.custom ? "搜索模型或输入模型 ID…" : "搜索模型、来源或 ID…"} name="model-search" autoComplete="off"
                spellCheck={false} value={directory.query} disabled={saving} maxLength={200} onChange={e => directory.search(e.target.value)} />
              {directory.query && <button type="button" className="icon-button" onClick={clearSearch}
                disabled={saving} aria-label="清空搜索" title="清空搜索"><X size={14} aria-hidden /></button>}
            </div>
            <nav className="thread-picker-sources" aria-label="模型来源">{children}</nav>
          </section>
          {directory.usage?.content ?? <div className="catalog-model-pane">{!showHeader && close}{tuning}{footer}</div>}
        </> : (
          <section className="thread-picker-models" aria-label={heading}>
            <div className="thread-picker-heading"><h3 title={heading}>{heading}</h3></div>
            {children}
          </section>
        )}
      </div>
      {!directory && footer}
    </div>
  </dialog>, document.body);
}
