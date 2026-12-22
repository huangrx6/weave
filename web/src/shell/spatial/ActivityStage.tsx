import { ArrowUpRight, Globe, Maximize2, Minimize2, Minus, Monitor, PanelRightOpen, Shield, X } from 'lucide-react';
import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { DesktopControlPreview, useDesktopPreview } from '../../features/desktop-control/DesktopControlPreview';
import { errorText } from '../../shared/lib/error-text';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ToolWindowState } from '../../types/tool-window';
import { AgentBrowserPreview, browserStage, type PreviewStatus } from './AgentBrowserPreview';
import '../styles/activity-stage.css';

function Control({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button className="window-nav-btn" type="button" aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

// Store the position within the free space, so resizing a panel or the
// preview keeps the whole stage reachable.
function useStagePosition() {
  const offset = useRef({ x: 0, y: 0 });
  const [position, setPosition] = useState<{ x: number; y: number }>();
  function start(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    const rect = event.currentTarget.parentElement!.getBoundingClientRect();
    offset.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const stage = event.currentTarget.parentElement!;
    const area = stage.parentElement!.getBoundingClientRect();
    const ratio = (value: number, space: number) => space > 0 ? Math.max(0, Math.min(100, value / space * 100)) : 0;
    setPosition({
      x: ratio(event.clientX - offset.current.x - area.left, area.width - stage.offsetWidth),
      y: ratio(event.clientY - offset.current.y - area.top, area.height - stage.offsetHeight),
    });
  }
  return {
    style: position && { inset: position.y + '% auto auto ' + position.x + '%', transform: 'translate(-' + position.x + '%, -' + position.y + '%)' },
    handlers: { onPointerDown: start, onPointerMove: move, onDoubleClick: () => setPosition(undefined) },
  };
}

export function ActivityStage({ ownerKey, state }: { ownerKey?: string; state: ToolWindowState | null }) {
  const desktop = useDesktopPreview(ownerKey);
  const browser = ownerKey ? browserStage(ownerKey, state) : undefined;
  if (!ownerKey || (!desktop && !browser)) return null;
  // A hidden preview can be reopened via the panel. Returning from the panel
  // starts a fresh preview without carrying dismissal across conversations.
  return <StageView key={ownerKey + ':' + (browser?.page.id || '')} ownerKey={ownerKey} browser={browser} desktop={desktop} />;
}

function StageView({ ownerKey, browser, desktop }: {
  ownerKey: string;
  browser: ReturnType<typeof browserStage>;
  desktop: ReturnType<typeof useDesktopPreview>;
}) {
  const [selected, select] = useState<'desktop' | 'browser'>('browser');
  const [webStatus, setWebStatus] = useState<PreviewStatus>('连接中');
  const [hiddenWeb, hideWeb] = useState(false);
  const [hiddenApp, hideApp] = useState<string>();
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const toast = useSettingsToast();
  const position = useStagePosition();
  const desktopId = desktop && desktop.sessionId + ':' + desktop.runId;
  const app = desktopId !== hiddenApp ? desktop : undefined;
  const web = hiddenWeb ? undefined : browser;

  const showWeb = web && (!app || selected === 'browser');
  const large = !showWeb && expanded && !compact;
  const expand = () => {
    setCompact(false);
    if (showWeb) {
      void window.piApi.openToolWindow({ kind: 'browser', tabId: web.page.id })
        .catch(error => toast(errorText(error), 'error'));
    } else setExpanded(!large);
  };
  const focus = async () => {
    if (!app) return;
    const { sessionId, windowId, appName, bundleId } = app;
    try {
      const result = await window.piApi.desktopControlFocusWindow({ sessionId, windowId, appName, bundleId });
      if (!result.ok) toast(result.error || '无法切换到应用', 'error');
    } catch (error) { toast(errorText(error), 'error'); }
  };
  let content;
  if (showWeb) {
    const { page, status } = web;
    const grant = page.browserGrant;
    content = {
      Icon: grant ? Shield : Globe,
      name: grant?.name || '浏览器',
      title: grant && grant.name + ' · 仅限 ' + grant.origin,
      status: status.state === 'running' && webStatus !== '实时' ? 'idle' : status.state,
      activity: status.state === 'needs_you' ? '需要你处理' : status.state === 'paused' ? '已接管' : compact ? '已收起' : webStatus,
      label: status.needsYou || page.customTitle || page.title || '网页',
      frame: <AgentBrowserPreview key={page.id} id={page.id} ownerKey={ownerKey} onStatusChange={setWebStatus} />,
      hide: () => hideWeb(true),
    };
  } else if (app) {
    content = {
      Icon: Monitor,
      name: app.appName || '电脑操控',
      title: app.appName,
      status: app.status,
      activity: app.status === 'error' ? '操作异常' : app.staged ? '后台操控' : '实时',
      label: app.errorMessage || [app.action, app.title].filter(Boolean).join(' · '),
      frame: <DesktopControlPreview key={desktopId + ':' + app.windowId} source={app} expanded={large} />,
      hide: () => hideApp(desktopId),
    };
  } else return null;

  const { Icon, status, label } = content;
  const expandLabel = showWeb ? '在右侧面板查看网页' : large ? '还原窗口预览' : '放大窗口预览';
  return <aside className={'activity-stage ' + (showWeb ? 'agent-browser-preview' : 'desktop-control-preview')}
    aria-label={showWeb ? 'AI 浏览器预览' : '电脑操控预览'} data-compact={compact || undefined}
    data-expanded={large || undefined} style={position.style}
    data-attention={status === 'needs_you' || status === 'error' || undefined} data-status={status}>
    <header {...position.handlers} title="拖动调整位置，双击复位">
      <Icon size={16} aria-hidden="true" />
      <strong title={content.title}>{content.name}</strong>
      <span className="activity-stage-state">{content.activity}</span>
      <div className="activity-stage-controls">
        {web && app && <Control label={showWeb ? '查看电脑操控' : '查看浏览器'} onClick={() => select(showWeb ? 'desktop' : 'browser')}>
          {showWeb ? <Monitor /> : <Globe />}
        </Control>}
        <Control label={compact ? '显示实时画面' : '最小化预览'} onClick={() => setCompact(!compact)}>
          {compact ? <Maximize2 /> : <Minus />}
        </Control>
        <Control label={expandLabel} onClick={expand}>{showWeb ? <PanelRightOpen /> : large ? <Minimize2 /> : <Maximize2 />}</Control>
        <Control label="隐藏预览" onClick={content.hide}><X /></Control>
      </div>
    </header>
    {!compact && <>
      <button type="button" className={'activity-stage-frame' + (showWeb ? ' agent-browser-frame' : '')}
        onClick={expand} aria-label={showWeb ? '放大实时画面' : '切换窗口预览大小'} title={expandLabel}>
        {content.frame}
      </button>
      <footer>
        <span title={label}>{label}</span>
        {!showWeb && <button type="button" onClick={focus} title="将应用窗口切到前台">切到前台<ArrowUpRight size={13} /></button>}
      </footer>
    </>}
  </aside>;
}
