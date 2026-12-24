import { useLayoutEffect, useRef, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, SlidersHorizontal, X } from 'lucide-react';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { thinkingLabels, type ThinkingLevel } from '../../types/model-types';
import './styles/model-picker-dialog.css';

export function ModelPickerTrigger({ icon, label, caption, effort, hint, open, disabled, onOpen, className = '' }: {
  icon: ReactNode;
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
  return <button className={`thread-model-trigger ${className}`.trim()} type="button" disabled={disabled}
    aria-label={label} aria-haspopup="dialog" aria-expanded={open}
    title={[caption, intensity, hint].filter(Boolean).join(' · ')} onClick={onOpen}>
    {icon}<span>{caption}</span>{intensity && <strong>{intensity}</strong>}
  </button>;
}

function navigateModels(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;
  const { key, target } = event;
  if (target instanceof Element && target.closest('.pi-select, .pi-select-menu')) return;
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
export function ModelPickerDialog({ title, navigation, navScrollTop, heading, search, sourceFilter, sourceQuotas, children, tuning, feedback, saving, browseSources,
  confirmDisabled, onManage, onBack, onClose, onConfirm }: {
  title: string;
  navigation?: ReactNode;
  navScrollTop?: MutableRefObject<number>;
  heading: string;
  search?: ReactNode;
  sourceFilter?: ReactNode;
  sourceQuotas?: ReactNode;
  browseSources?: boolean;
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
  const { dialogRef, onKeyDown } = useModalDialog();
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    if (navScrollTop && navScrollTop.current > 0) nav.scrollTop = navScrollTop.current;
    // Keep the active source visible when the window is resized.
    const revealSelection = () => nav.querySelector('button[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [navScrollTop]);
  useLayoutEffect(() => {
    dialogRef.current?.querySelector<HTMLInputElement>('.thread-picker-search input:not(:disabled)')?.focus({ preventScroll: true });
  }, [dialogRef]);
  return createPortal(<dialog className="thread-picker" aria-label={title} ref={dialogRef} onKeyDown={onKeyDown}
    onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
    onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
    <div className="thread-picker-content">
      <header>
        {onBack && <button type="button" className="icon-button" disabled={saving} aria-label="返回智能体配置"
          title="返回智能体配置" onClick={onBack}><ArrowLeft size={16} /></button>}
        <strong title={title}>{title}</strong>
        <button type="button" className="icon-button" disabled={saving} aria-label="关闭" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="thread-picker-body" data-locked={!browseSources && !navigation} data-sources={browseSources || undefined}>
        {browseSources ? (
          <section className="thread-picker-directory" aria-label="模型目录" onKeyDown={navigateModels}>
            <div className="thread-picker-tools">{search}{sourceFilter}</div>
            <nav className="thread-picker-sources" aria-label="模型来源">{children}</nav>
            {sourceQuotas}
          </section>
        ) : <>
          {navigation && (
            <aside className="thread-picker-sidebar">
              <nav
                ref={navRef}
                onScroll={e => {
                  if (navScrollTop) navScrollTop.current = e.currentTarget.scrollTop;
                }}
              >
                {navigation}
              </nav>
              {sourceQuotas}
            </aside>
          )}
          <section className="thread-picker-models" aria-label={heading} onKeyDown={navigateModels}>
            <div className="thread-picker-heading"><h3 title={heading}>{heading}</h3>{sourceFilter}</div>
            {search}
            {children}
          </section>
        </>}
        {tuning}
      </div>
      <footer>
        {onManage && <button type="button" className="thread-picker-manage" disabled={saving}
          onClick={() => { onClose(); onManage(); }}><SlidersHorizontal size={15} />管理常用模型</button>}
        {feedback}
        <button type="button" className="spatial-secondary-btn" disabled={saving} onClick={onClose}>取消</button>
        <button type="button" className="spatial-primary-btn" disabled={saving || confirmDisabled} onClick={onConfirm}>确定</button>
      </footer>
    </div>
  </dialog>, document.body);
}
