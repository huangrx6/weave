import type { ReactNode } from 'react';
import { ExtensionStatusDetailPopover } from '../../features/extensions/ExtensionStatusDetailPopover';
import { ExtensionStatusIcon } from '../../features/extensions/ExtensionStatusIcon';
import type { ExtensionSummaryContext } from '../../features/extensions/ExtensionSummaries';
import type { ExtensionViewWorkspace, OpenTemporaryChatOptions } from '../../features/extensions/ExtensionViewPanel';
import { resolveExtensionPanelTarget } from '../../features/extensions/extension-tray';
import type { ChatMessage } from '../../types/chat-types';
import type { ExtensionUiItem } from '../../types/extension-types';

export type WorkspaceStatusProps = {
  gitControls?: ReactNode;
  metricsItem?: ExtensionUiItem;
  extensions: ExtensionSummaryContext;
  panel?: ExtensionUiItem;
  workspaces: ExtensionViewWorkspace[];
  sessionMessages?: readonly ChatMessage[];
  turnActive?: boolean;
  onOpenRequestEvents?: (conversationId?: string) => void;
  onOpenTemporaryChat: (options?: OpenTemporaryChatOptions) => void;
  onClosePanel: () => void;
};

export function WorkspaceStatus({
  gitControls,
  metricsItem,
  extensions,
  panel,
  workspaces,
  sessionMessages,
  turnActive,
  onOpenRequestEvents,
  onOpenTemporaryChat,
  onClosePanel,
}: WorkspaceStatusProps) {
  const metricsTarget = metricsItem
    ? resolveExtensionPanelTarget(metricsItem, extensions.surface.items)
    : undefined;
  const hasMetrics = Boolean(metricsItem && metricsTarget);

  if (!gitControls && !hasMetrics && !panel) return null;

  return (
    <footer className="studio-status-bar" aria-label="工作台状态">
      <div className="studio-status-context" aria-label="当前工作状态">
        <div className="studio-status-context-git">{gitControls}</div>
        {metricsItem && metricsTarget && (
          <button
            type="button"
            className="studio-status-metrics"
            title="线程实时指标（吞吐、缓存、耗时与费用）"
            aria-label="打开线程实时指标"
            data-extension-detail={metricsTarget.id}
            aria-haspopup="dialog"
            aria-expanded={panel?.id === metricsTarget.id}
            onClick={() => extensions.onOpenPanel(metricsTarget.id)}
          >
            <ExtensionStatusIcon item={metricsItem} />
            <span>线程指标</span>
          </button>
        )}
        <ExtensionStatusDetailPopover
          placement="statusbar"
          topLayer
          panel={panel}
          context={extensions}
          workspaces={workspaces}
          sessionMessages={sessionMessages}
          turnActive={turnActive}
          onOpenRequestEvents={onOpenRequestEvents}
          onOpenTemporaryChat={onOpenTemporaryChat}
          onClose={onClosePanel}
        />
      </div>
    </footer>
  );
}
