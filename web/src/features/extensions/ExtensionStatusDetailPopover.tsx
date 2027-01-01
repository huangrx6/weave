/**
 * 统一的扩展详情弹层（如底栏的实时指标）。
 */
import { readPopoverSpacing } from '../../shared/ui/spacing';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { StudioMetricsPanel } from '../usage/StudioMetricsPanel';
import { restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import { PopoverSurface, resolveContentCanvasBounds } from '../../shared/ui/PopoverSurface';
import { useStatusBarPopover } from '../../shared/ui/useStatusBarPopover';
import type { ChatMessage } from '../../types/chat-types';
import type { ExtensionUiItem } from '../../types/extension-types';
import { ExtensionSlot } from './ExtensionSlot';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import type { ExtensionSummaryContext } from './ExtensionSummaries';
import {
  ExtensionViewPanel,
  type ExtensionViewSize,
  type ExtensionViewWorkspace,
  type OpenTemporaryChatOptions,
} from './ExtensionViewPanel';
import './styles/extension-detail-popover.css';

export type ExtensionStatusDetailPopoverProps = {
  placement: 'header' | 'statusbar';
  topLayer?: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  panel?: ExtensionUiItem;
  context: ExtensionSummaryContext;
  workspaces: ExtensionViewWorkspace[];
  sessionMessages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRequestEvents?: (conversationId?: string) => void;
  onOpenTemporaryChat: (options?: OpenTemporaryChatOptions) => void;
  onClose: () => void;
};

function detailTitle(panel?: ExtensionUiItem, sessionId?: string): string {
  if (!panel) return '';
  if (panel.extensionId === 'builtin:studio-metrics') {
    return sessionId?.startsWith('thread:') ? '线程指标' : '会话统计';
  }
  return panel.title || '';
}

export function ExtensionStatusDetailPopover({
  placement,
  topLayer = false,
  anchorRef,
  panel: current,
  context,
  workspaces,
  sessionMessages,
  turnActive,
  onOpenRequestEvents,
  onOpenTemporaryChat,
  onClose,
}: ExtensionStatusDetailPopoverProps) {
  const { surface, rendered: panel, phase } = useStatusBarPopover(current);
  const returnFocus = useRef<HTMLElement | null>(null);
  const compactSize = useRef<ExtensionViewSize>();
  const panelId = current?.id;

  function closeAndRestoreFocus() {
    onClose();
    restoreDismissedFocus(returnFocus.current);
  }

  useLayoutEffect(() => {
    if (!panelId || !surface.current) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const popover = surface.current;
    const container = topLayer
      ? null
      : popover.closest(placement === 'header' ? 'header' : 'footer');
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(panelId)
      : panelId.replace(/"/g, '\\"');
    const findTrigger = () => {
      if (topLayer) {
        const matched = document.querySelector<HTMLElement>(`[data-extension-detail="${escaped}"]`);
        if (matched && matched.getBoundingClientRect().width > 0) return matched;
        if (anchorRef?.current && anchorRef.current.isConnected) return anchorRef.current;
        if (returnFocus.current && returnFocus.current.isConnected) return returnFocus.current;
        return null;
      }
      if (returnFocus.current && container?.contains(returnFocus.current)) return returnFocus.current;
      if (!container) return null;
      return container.querySelector<HTMLElement>(`[data-extension-detail="${escaped}"]`);
    };
    const alignWithTrigger = () => {
      const trigger = findTrigger();
      const { gap, inset, edge, canvasInset } = readPopoverSpacing();
      if (topLayer) {
        const rect = trigger?.getBoundingClientRect();
        const popoverWidth = popover.offsetWidth || 340;
        if (placement === 'statusbar' || trigger?.closest('.studio-status-bar')) {
          const leftAnchor = rect?.left ?? inset;
          const left = Math.max(inset, Math.min(leftAnchor, window.innerWidth - popoverWidth - inset));
          const bottom = rect ? Math.max(inset, window.innerHeight - rect.top + gap) : inset;
          const availableHeight = rect ? Math.floor(rect.top - gap - inset) : window.innerHeight - inset * 2;
          popover.style.left = `${left}px`;
          popover.style.right = 'auto';
          popover.style.top = 'auto';
          popover.style.bottom = `${bottom}px`;
          popover.style.maxHeight = `${Math.max(180, Math.min(560, availableHeight))}px`;
          return;
        }
        const top = rect ? Math.round(rect.bottom + gap) : 48;
        const rightOffset = rect ? Math.max(inset, window.innerWidth - rect.right) : inset;
        const maxRight = Math.max(inset, window.innerWidth - popoverWidth - inset);
        const availableHeight = Math.floor(window.innerHeight - top - inset);
        popover.style.top = `${top}px`;
        popover.style.bottom = 'auto';
        popover.style.left = 'auto';
        popover.style.right = `${Math.min(rightOffset, maxRight)}px`;
        popover.style.maxHeight = `${Math.max(180, Math.min(560, availableHeight))}px`;
        return;
      }
      if (!container || !trigger || !container.contains(trigger)) return;
      const containerRect = container.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      if (placement === 'header') {
        const canvasBounds = resolveContentCanvasBounds(container, canvasInset);
        const rightOffset = Math.max(canvasInset, containerRect.right - triggerRect.right);
        const maxRight = Math.max(canvasInset, container.clientWidth - popover.offsetWidth - canvasInset);
        popover.style.right = `${Math.min(rightOffset, maxRight)}px`;
        const availableHeight = Math.floor(canvasBounds.bottom - canvasBounds.top);
        if (availableHeight >= 180) {
          popover.style.maxHeight = `${Math.min(560, availableHeight)}px`;
        }
      } else {
        const left = triggerRect.left - containerRect.left;
        popover.style.left = `${Math.max(edge, Math.min(left, container.clientWidth - popover.offsetWidth - edge))}px`;
      }
    };
    alignWithTrigger();
    window.addEventListener('resize', alignWithTrigger);
    popover.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Element) || surface.current?.contains(event.target)) return;
      if (event.target.closest<HTMLElement>('[data-extension-detail]')?.dataset.extensionDetail === panelId) return;
      onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      closeAndRestoreFocus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', alignWithTrigger);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [panelId, placement, topLayer, anchorRef, onClose, surface]);

  if (!panel) return null;

  const panelTitle = detailTitle(panel, context.sessionId);
  const surfaceClassName = [
    'studio-status-details',
    placement === 'header' ? 'is-header-popover' : '',
    placement === 'statusbar' ? 'is-status-popover' : '',
    topLayer ? 'is-top-layer' : '',
  ].filter(Boolean).join(' ');

  const popoverNode = (
    <PopoverSurface
      ref={surface}
      topLayer={topLayer}
      role="dialog"
      aria-label={panelTitle}
      tabIndex={-1}
      className={surfaceClassName}
      data-status-popover={phase}
      data-size={panel.size}
      heading={<><ExtensionStatusIcon item={panel} />{panelTitle}</>}
      onClose={closeAndRestoreFocus}
    >
      {panel.extensionId === 'builtin:studio-metrics' ? (
        <StudioMetricsPanel
          sessionId={context.sessionId}
          messages={sessionMessages}
          turnActive={turnActive}
          onOpenRequestEvents={onOpenRequestEvents ? (cid) => {
            onClose();
            onOpenRequestEvents(cid);
          } : undefined}
        />
      ) : panel.view ? (
        <ExtensionViewPanel
          {...context}
          title={panel.title}
          view={panel.view}
          compactSize={panel.size === 'compact' ? compactSize : undefined}
          workspaces={workspaces}
          generation={context.surface.syncedAt}
          onOpenTemporaryChat={onOpenTemporaryChat}
          onClose={closeAndRestoreFocus}
        />
      ) : (
        <div className="studio-status-details-body">
          <ExtensionSlot
            {...context}
            slot="session.detail"
            selectedItemId={panel.id}
            presentation="page"
            showHeading={false}
            snapshot={context.surface}
          />
        </div>
      )}
    </PopoverSurface>
  );

  if (topLayer && typeof document !== 'undefined') {
    const portalTarget = anchorRef?.current?.closest('.spatial-shell')
      ?? document.querySelector('.spatial-shell')
      ?? document.body;
    return createPortal(popoverNode, portalTarget);
  }

  return popoverNode;
}
