import { useContext, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Maximize, Minimize, X, type LucideIcon } from 'lucide-react';
import { isComposingKey, restoreDismissedFocus } from '../lib/keyboard-navigation';
import { MIN_PANEL_WIDTH } from './panel-width';
import { usePanelWidth } from './usePanelWidth';
import { RightPanelGrip } from './RightPanelGrip';
import { revealContent } from '../lib/motion';
import { changeStudioPage } from '../lib/studio-transition';
import { PanelScopeContext, usePanelDock, usePanelEntry } from './PanelDock';
import '../styles/side-drawer.css';

export type SideDrawerClose = (afterClose?: () => void) => void;
type Controls = { requestClose: SideDrawerClose; expanded: boolean };
export type PanelLayout = 'reading' | 'form' | 'list' | 'workspace';
export type SideDrawerProps = {
  id?: string;
  label: string;
  title?: string;
  icon?: LucideIcon;
  heading?: ReactNode | ((controls: Controls) => ReactNode);
  closeLabel?: string;
  closeDisabled?: boolean;
  itemKey?: string;
  layout?: PanelLayout;
  className?: string;
  onClose: () => void;
  beforeClose?: () => boolean | Promise<boolean>;
  beforeEscape?: () => boolean;
  children: ReactNode | ((controls: Controls) => ReactNode);
};

// Modal-owned inspectors stay in the parent dialog's focus scope.
function transitionPanelLayout(stage: Element | null | undefined, commit: () => void) {
  if (stage?.matches('.spatial-stage')) void changeStudioPage('panel', commit);
  else commit();
}

export function SideDrawer({
  id, label, title = label, icon: Icon, heading, closeLabel = '关闭详情', closeDisabled,
  itemKey, layout = 'reading', className = '', onClose, beforeClose, beforeEscape, children,
}: SideDrawerProps) {
  // Rebind an existing workbench tab in the same commit so that switching
  // members never leaves an empty dock. Resolve modal ownership after unmount.
  const dock = usePanelDock();
  const scope = useContext(PanelScopeContext);
  const [parentDialog, setParentDialog] = useState<HTMLDialogElement | null | undefined>(() =>
    scope || dock?.bodyHost && dock.entries.some(entry => entry.label === label) && !document.activeElement?.closest('dialog:modal')
      ? null : undefined);
  const [fullscreen, setFullscreen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [visible, setVisible] = useState(true);
  const marker = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const busy = useRef(false);
  const latest = useRef({ onClose, beforeClose, beforeEscape });
  latest.current = { onClose, beforeClose, beforeEscape };

  const requestClose = useCallback<SideDrawerClose>(async afterClose => {
    if (busy.current) return;
    busy.current = true;
    let accepted = false;
    try {
      if (latest.current.beforeClose && !await latest.current.beforeClose()) return;
      if (!panel.current) return;
      accepted = true;
      transitionPanelLayout(panel.current.closest('.spatial-stage'), () => {
        if (!panel.current) return;
        latest.current.onClose();
        afterClose?.();
      });
    } finally {
      if (!accepted) busy.current = false;
    }
  }, []);

  const { host, bodyHost, active, fullscreen: dockFullscreen, source, railOpen, setSourceActions } = usePanelEntry(
    label,
    visible && parentDialog === null,
    itemKey,
    requestClose,
    { title, icon: Icon, closeDisabled, canClose: beforeClose, commitClose: onClose },
  );
  const dockedInWorkbench = parentDialog === null && Boolean(bodyHost);
  const owner = parentDialog || host || document.body;
  const workspace = parentDialog || host?.parentElement;
  useLayoutEffect(() => {
    if (parentDialog !== undefined) return;
    const dialog = document.activeElement?.closest<HTMLDialogElement>('dialog:modal') ?? null;
    transitionPanelLayout(dialog ? null : host?.parentElement, () => {
      if (marker.current) setParentDialog(dialog);
    });
  }, [host, parentDialog]);
  const width = usePanelWidth(workspace, railOpen, dockedInWorkbench);
  const shown = parentDialog !== undefined && visible && (!!parentDialog || active);
  const effectiveFullscreen = dockedInWorkbench ? dockFullscreen : fullscreen;
  const expanded = effectiveFullscreen || width.compact || !workspace;
  const mode = !expanded ? 'split' : showSource && workspace ? 'source' : 'detail';
  const resizable = !expanded && width.panelMaxWidth > MIN_PANEL_WIDTH;
  const sourceTitle = parentDialog?.querySelector('h2')?.textContent || source || '工作区';

  const switchPage = useCallback((source: boolean) => {
    transitionPanelLayout(panel.current?.closest('.spatial-stage'), () => {
      setShowSource(source);
      if (!source) panel.current?.focus({ preventScroll: true });
    });
  }, []);

  // A different record can reuse an already visible inspector. Do not restart
  // the split transition or remount the editor when its data refreshes.
  const selection = itemKey ?? label;
  const previous = useRef(selection);
  useLayoutEffect(() => {
    const changed = previous.current !== selection;
    previous.current = selection;
    if (!shown) return;
    if (showSource && !expanded) setShowSource(false);
    if (!changed) return;
    if (mode === 'source' && !dockedInWorkbench) return switchPage(false);
    return revealContent(panel.current?.querySelector('[data-panel-content], [role="tabpanel"], .detail-body, .panel-body-scroll') ?? panel.current);
  }, [selection, expanded, mode, showSource, shown, switchPage, dockedInWorkbench]);

  useLayoutEffect(() => {
    const base = marker.current?.closest<HTMLElement>('.spatial-base');
    if (!base) return;
    const measure = () => setVisible(!base.hidden);
    const observer = new MutationObserver(measure);
    observer.observe(base, { attributes: true, attributeFilter: ['hidden'] });
    measure();
    return () => observer.disconnect();
  }, []);

  const origin = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && previous !== document.body && !frameRef.current?.contains(previous) && !panel.current?.contains(previous)) {
      origin.current = previous;
    }
    const trigger = origin.current;
    const row = trigger?.closest<HTMLElement>('.resource-item, .plugin-package-card, [data-panel-row]');
    row?.setAttribute('data-panel-trigger', '');
    const frame = frameRef.current || panel.current?.closest('.rw-frame') || panel.current;
    // The shared tab bar lives outside the panel. Keep keyboard navigation
    // there across tab changes and include its close button on dismissal.
    if (!previous?.matches('[role="tab"]') || !frame?.contains(previous)) {
      panel.current?.focus({ preventScroll: true });
    }
    return () => {
      row?.removeAttribute('data-panel-trigger');
      if (trigger?.isConnected && (frame?.contains(document.activeElement) || document.activeElement === document.body)) {
        // Expanded content temporarily makes the source inert until the frame leaves the DOM.
        queueMicrotask(() => {
          if (document.activeElement === document.body) restoreDismissedFocus(trigger);
        });
      }
    };
  }, [shown, owner, itemKey]);

  const toggleSize = useCallback(() => {
    if (busy.current) return;
    transitionPanelLayout(panel.current?.closest<HTMLElement>('.spatial-stage'), () => {
      setShowSource(false);
      setFullscreen(value => !value);
    });
  }, []);

  useLayoutEffect(() => {
    if (!shown) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('[popover]:popover-open:not([role="tooltip"]), [role="menu"], [data-status-popover="open"]')) return;
      if ((Array.from(document.querySelectorAll('dialog:modal')).at(-1) ?? null) !== (parentDialog ?? null)) return;
      if (dockedInWorkbench) {
        if (latest.current.beforeEscape?.()) {
          event.preventDefault();
          return;
        }
        return;
      }
      event.preventDefault();
      if (parentDialog) event.stopPropagation();
      if (fullscreen && !width.compact) return toggleSize();
      if (latest.current.beforeEscape?.()) return;
      requestClose();
    };
    // Let the active editor consume Escape before the workbench's window listener.
    document.addEventListener('keydown', escape, !!parentDialog);
    return () => document.removeEventListener('keydown', escape, !!parentDialog);
  }, [shown, fullscreen, width.compact, requestClose, toggleSize, parentDialog, dockedInWorkbench]);

  const panelStyle = { '--panel-width': parentDialog || !host ? width.panelWidth + 'px' : width.splitWidth } as CSSProperties;
  const toggle = expanded ? '退出全屏视图' : '放大面板';
  const controls = { requestClose, expanded };

  if (dockedInWorkbench && bodyHost) {
    return <>
      <span hidden ref={marker} />
      {parentDialog !== undefined && visible && createPortal(
        <aside
          id={id}
          role="tabpanel"
          tabIndex={-1}
          hidden={!active}
          {...(!active && { inert: '' })}
          className={('pi-side-drawer is-workbench-tab ' + className).trim()}
          data-page={expanded || undefined}
          data-expanded={expanded || undefined}
          data-layout={layout}
          aria-label={label}
          ref={panel}
        >
          {heading && (
            <div className="studio-panel-subhead">
              {typeof heading === 'function' ? heading(controls) : heading}
            </div>
          )}
          {typeof children === 'function' ? children(controls) : children}
        </aside>,
        bodyHost,
      )}
    </>;
  }

  return <>
    <span hidden ref={marker} />
    {shown && createPortal(
      <div ref={frameRef} className="studio-panel-frame" data-standalone={!host && !parentDialog || undefined}
        data-mode={mode} data-expanded={expanded || undefined}
        style={panelStyle}>
        {resizable && <RightPanelGrip label="调整详情宽度" {...width.grip} />}
        <aside id={id} role="region" tabIndex={-1} className={('pi-side-drawer ' + className).trim()}
          data-page={expanded || undefined} data-expanded={expanded || undefined} data-layout={layout}
          aria-label={label} ref={panel}>
          <header className="studio-panel-heading">
            {expanded && workspace && <>
              <button type="button" className="studio-panel-tab workbench-tab is-source" title={sourceTitle}
                aria-pressed={mode === 'source'} onClick={() => { if (!showSource) switchPage(true); }}>{sourceTitle}</button>
              <ChevronRight className="studio-panel-separator" aria-hidden="true" />
            </>}
            {mode === 'source' && <button type="button" className="studio-panel-tab workbench-tab" title={title}
              aria-pressed={false} onClick={() => switchPage(false)}>{title}</button>}
            <div className="studio-panel-identity" hidden={mode === 'source'}>
              {heading ? typeof heading === 'function' ? heading(controls) : heading : <>
                {Icon && <Icon className="studio-panel-mark" aria-hidden="true" />}
                <strong title={title}>{title}</strong>
              </>}
            </div>
            <div className="studio-panel-actions">
              {mode === 'source' && !parentDialog && <div className="studio-source-actions" ref={setSourceActions} />}
              {workspace && !width.compact && (
                <button type="button" className="window-nav-btn"
                  title={toggle} aria-label={toggle} onClick={toggleSize}>
                  {expanded ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
                </button>
              )}
              <button type="button" className="window-nav-btn" title={closeLabel} aria-label={closeLabel}
                disabled={closeDisabled} onClick={() => requestClose()}>
                <X aria-hidden="true" />
              </button>
            </div>
          </header>
          {typeof children === 'function' ? children(controls) : children}
        </aside>
      </div>, owner)}
  </>;
}
