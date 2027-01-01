import { Globe, Maximize2, Minus, Monitor, MoreHorizontal, PanelRight, PanelRightClose, Pin, PinOff, Shield } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { ActivityControls, type ControlAction, type ControlMode } from '../../shared/ui/ActivityControls';
import { useActivityAnchor } from '../../shared/ui/ActivityStageSlot';
import { usePanelDock, usePanelNavigation } from '../../shared/ui/PanelDock';
import { ReplyCard } from '../../shared/ui/ReplyCard';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { DesktopControlPreview, useDesktopPreview } from '../../features/desktop-control/DesktopControlPreview';
import { errorText } from '../../shared/lib/error-text';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ToolWindowState } from '../../types/tool-window';
import { AgentBrowserPreview, browserStage, type PreviewStatus } from './AgentBrowserPreview';
import '../styles/activity-stage.css';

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
  return <StageView key={ownerKey} ownerKey={ownerKey} browser={browser} desktop={desktop} globalPaused={state?.globalPaused} />;
}

const drawer = '电脑操控预览';
const desktopActions: Record<string, string> = {
  '点击': '点击窗口控件', '输入': '填写窗口内容', '滚动': '滚动查看窗口', '拖拽': '拖动窗口内容',
  '快捷键': '使用快捷键', '截取窗口': '查看窗口内容',
};

function StageView({ ownerKey, browser, desktop, globalPaused }: {
  ownerKey: string;
  browser: ReturnType<typeof browserStage>;
  desktop: ReturnType<typeof useDesktopPreview>;
  globalPaused?: boolean;
}) {
  const [selection, select] = useState<'desktop' | 'browser'>();
  const [webStatus, setWebStatus] = useState<PreviewStatus>('连接中');
  const [appStatus, setAppStatus] = useState('连接中');
  const [pinned, pin] = useState(false);
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState<HTMLElement>();
  const [offscreen, setOffscreen] = useState(false);
  const [pending, setPending] = useState<{ target: string; action: ControlAction }>();
  const toast = useSettingsToast();
  const dock = usePanelDock();
  const navigation = usePanelNavigation();
  const position = useStagePosition();
  const card = useRef<HTMLElement>(null);
  const web = browser && (!desktop || (selection ? selection === 'browser'
    : browser.status.state === 'needs_you' || (browser.status.updatedAt || 0) > desktop.updatedAt)) ? browser : undefined;
  const app = web ? undefined : desktop;
  const anchor = useActivityAnchor(ownerKey, web ? 'browser' : 'desktop', web?.status.toolCallId || app?.toolCallId);
  const target = web?.page.id || [app?.sessionId, app?.runId, app?.windowId, app?.bundleId].join(':');
  const operation = pending?.target === target ? pending.action : undefined;
  const docked = web ? web.docked : expanded && navigation.activeLabel === drawer && !dock?.showSource;
  const mode: ControlMode = web ? web.status.takingOver ? 'taking' : web.status.stopped ? 'stopped'
    : web.status.state === 'paused' ? 'manual' : web.status.state === 'needs_you' ? 'needs_you' : 'running'
    : app?.control || 'running';
  const needsAttention = mode === 'needs_you' || mode === 'uncertain' || app?.status === 'error';
  const preview = !compact && !docked && mode === 'running';
  const currentTarget = useRef(target);
  useLayoutEffect(() => {
    currentTarget.current = target;
    return () => { currentTarget.current = ''; };
  }, [target]);

  useEffect(() => {
    if (!app) setExpanded(false);
    if (!browser || !desktop) select(undefined);
  }, [!!app, !!browser, !!desktop]);
  useEffect(() => {
    const node = card.current;
    if (!node || !needsAttention || pinned || docked) return;
    const observer = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting));
    observer.observe(node);
    return () => { observer.disconnect(); setOffscreen(false); };
  }, [anchor, needsAttention, pinned, docked]);
  useEffect(() => { setMenu(undefined); }, [anchor, target, pinned]);

  function expand() {
    setCompact(false);
    if (web) {
      void window.piApi.openToolWindow({ kind: 'browser', tabId: web.page.id })
        .catch(error => toast(errorText(error), 'error'));
    } else if (expanded) navigation.activate(drawer);
    else setExpanded(true);
  }
  async function handoff(action: ControlAction) {
    const request = { target, action };
    setPending(request);
    try {
      if (web) {
        const next = await window.piApi.browserControlPause({ tabId: web.page.id, paused: action !== 'resume', stop: action === 'stop' });
        if (action === 'take' && currentTarget.current === target && next.pausedTabs.includes(target)
          && !next.tabStates?.[target]?.takingOver && !next.tabStates?.[target]?.stopped) expand();
      } else if (app?.runId) {
        const { sessionId, runId, appName, bundleId, windowId } = app;
        const result = await window.piApi.desktopControlHandoff({ sessionId, runId, windowId, appName, bundleId, action });
        if (!result.ok) toast(result.error || '无法交接窗口', 'error');
      }
    } catch (error) { toast(errorText(error), 'error'); }
    finally { setPending(value => value === request ? undefined : value); }
  }

  const grant = web?.page.browserGrant;
  const Icon = web ? grant ? Shield : Globe : Monitor;
  const name = web ? grant?.name || '应用内浏览器' : app?.appName || '电脑操控';
  const pageTitle = web?.page.customTitle || web?.page.title;
  const title = web ? web.status.needsYou || (mode === 'running' && web.status.label !== 'AI 思考下一步…' && web.status.label)
    || pageTitle || '查看网页' : app?.errorMessage || (mode !== 'running' ? '电脑操控'
      : (app && desktopActions[app.action]) || app?.action || '查看窗口');
  const detail = web ? grant?.origin || (pageTitle !== title ? pageTitle : '') : '';
  const state = mode === 'taking' ? operation === 'stop' ? '正在停止' : '正在接管'
    : mode === 'stopped' ? '已停止' : web && globalPaused ? '全部已暂停'
    : mode === 'manual' ? '由你操作' : mode === 'needs_you' ? '需要你处理'
    : mode === 'uncertain' ? '控制权未确认' : app?.status === 'error' ? '操作异常'
    : docked ? '已在右侧打开' : compact ? '已收起' : web ? webStatus
    : appStatus !== '实时' ? appStatus : app?.staged ? '后台操控' : '前台操控';
  const controls = <ActivityControls browser={!!web} mode={mode} pending={operation}
    globalPaused={!!web && globalPaused} onAction={handoff} />;
  const expandLabel = web ? '在右侧面板查看网页' : '放大窗口预览';
  const desktopFrame = (large: boolean) => app && mode === 'running' &&
    <DesktopControlPreview key={target} source={app} expanded={large} onStatusChange={setAppStatus} />;
  const stage = <ReplyCard as="section" ref={card} className={'activity-stage ' + (docked ? 'activity-stage-summary'
    : web ? 'agent-browser-preview' : 'desktop-control-preview')}
    aria-label={web ? 'AI 浏览器预览' : drawer} data-compact={!preview || undefined} data-pinned={pinned || undefined}
    data-attention={needsAttention || undefined} data-status={mode} style={pinned ? position.style : undefined}>
    <header {...(pinned ? position.handlers : {})} title={pinned ? '拖动调整位置，双击复位' : undefined}>
      <div className="activity-stage-heading" data-overflow-hint="fields">
        <strong data-hint-text="">{title}</strong>
        <div className="activity-stage-caption">
          <Icon aria-hidden="true" />
          <span>{name}</span>
          {detail && <span className="activity-stage-detail" data-hint-text="">{detail}</span>}
          <span className="activity-stage-state" role="status">{state}</span>
        </div>
      </div>
      <div className="activity-stage-controls">
        {browser && desktop && <button type="button" className="icon-button is-compact"
          aria-label={web ? '查看电脑操控' : '查看浏览器'} title={web ? '查看电脑操控' : '查看浏览器'}
          onClick={() => select(web ? 'desktop' : 'browser')}>{web ? <Monitor /> : <Globe />}</button>}
        {docked ? <button type="button" className="icon-button is-compact" aria-label="收回到回答" title="收回到回答"
          onClick={() => navigation.setOpen?.(false)}><PanelRightClose /></button> : <>
          {controls}
          {compact && mode === 'running' && <button type="button" className="icon-button is-compact"
            aria-label="显示实时画面" title="显示实时画面" onClick={() => setCompact(false)}><Maximize2 /></button>}
          {!preview && web && <button type="button" className="icon-button is-compact" aria-label={expandLabel}
            title={expandLabel} onClick={expand}><PanelRight /></button>}
          <button type="button" className="icon-button is-compact" aria-label="预览选项" title="预览选项"
            aria-haspopup="menu" aria-expanded={!!menu} onClick={event => setMenu(event.currentTarget)}><MoreHorizontal /></button>
        </>}
      </div>
    </header>
    {menu && !docked && <ActionMenu anchor={menu} placement="below" align="end" onClose={() => setMenu(undefined)} items={[
      { label: pinned ? '放回回答' : '钉在窗口上', icon: pinned ? PinOff : Pin, run: () => pin(!pinned) },
      ...(preview ? [{ label: '最小化预览', icon: Minus, run: () => setCompact(true) }] : []),
    ]} />}
    <button type="button" className={'activity-stage-frame' + (web ? ' agent-browser-frame' : '')}
      hidden={!preview} onClick={expand} aria-label={web ? '放大实时画面' : expandLabel} title={expandLabel}>
      {web && mode === 'running' ? <AgentBrowserPreview key={JSON.stringify([target, web.page.url, grant])}
        id={target} ownerKey={ownerKey} revision={web.status.previewRevision} enabled={preview} onStatusChange={setWebStatus} />
        : preview && desktopFrame(false)}
    </button>
  </ReplyCard>;
  return <>
    {pinned ? stage : anchor && createPortal(stage, anchor)}
    {offscreen && <button className="secondary-button activity-stage-return" type="button" onClick={() => {
      card.current?.scrollIntoView({ block: 'nearest' });
      card.current?.querySelector('button')?.focus({ preventScroll: true });
    }}>{name} · {state}</button>}
    {app && expanded && <SideDrawer label={drawer} title={app.appName} icon={Monitor} layout="workspace" itemKey={target}
      onClose={() => setExpanded(false)} className="desktop-control-inspector"
      heading={<div className="activity-stage-inspector-bar"><strong>{title}</strong>
        <span role="status">{mode === 'running' ? appStatus === '实时' ? '只读预览' : appStatus : state}</span>{controls}</div>}>
      {docked && <div className="activity-stage-frame">{desktopFrame(true) || <span>
        {mode === 'manual' ? '交回控制权后恢复画面' : mode === 'uncertain' ? '请先核对窗口中的结果' : '已暂停显示窗口'}
      </span>}</div>}
    </SideDrawer>}
  </>;
}
