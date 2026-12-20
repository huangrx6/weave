import { Globe, Shield, Maximize2, Minus, PanelRightOpen, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { AgentTabStateProjection, ToolTab, ToolWindowState } from '../../types/tool-window';

function LiveFrame({ id, ownerKey }: { id: string; ownerKey: string }) {
  const [frame, setFrame] = useState('');
  useEffect(() => {
    let stopped = false;
    let timer: number;
    const capture = async () => {
      if (!document.hidden) {
        const next = await window.piApi.agentBrowserPreview(ownerKey, id).catch(() => null);
        if (!stopped && next) setFrame(next);
      }
      if (!stopped) timer = window.setTimeout(capture, 350);
    };
    void capture();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [id, ownerKey]);
  return frame ? <img src={frame} alt="" draggable={false} /> : <span>正在读取画面…</span>;
}

function Preview({ page, status, ownerKey }: { page: ToolTab; status: AgentTabStateProjection; ownerKey: string }) {
  const toast = useSettingsToast();
  const [mode, setMode] = useState<'live' | 'compact' | 'hidden'>('live');
  const expand = () => {
    void window.piApi.openToolWindow({ kind: 'browser', tabId: page.id })
      .catch(error => toast(errorText(error), 'error'));
  };
  const compact = mode === 'compact';
  const grant = page.browserGrant;
  const title = status.state === 'needs_you' ? '需要你处理' : status.state === 'paused' ? '已接管网页' : 'AI 正在浏览';
  const label = status.needsYou || page.customTitle || page.title;
  if (mode === 'hidden') return null;
  return <aside className="agent-browser-preview" aria-label="AI 浏览器预览" data-compact={compact || undefined}>
    <header>
      {grant ? <Shield size={15} aria-hidden="true" /> : <Globe size={15} aria-hidden="true" />}
      <strong title={grant && `${grant.name} · 仅限 ${grant.origin}`}>
        {title}{grant && ` · ${grant.name}`}
      </strong>
      <button className="window-nav-btn" type="button" aria-label={compact ? '显示实时画面' : '最小化预览'}
        onClick={() => setMode(compact ? 'live' : 'compact')}>{compact ? <Maximize2 /> : <Minus />}</button>
      <button className="window-nav-btn" type="button" aria-label="在右侧面板查看网页" onClick={expand}><PanelRightOpen /></button>
      <button className="window-nav-btn" type="button" aria-label="隐藏预览" title="隐藏预览，可从右侧新标签页重新打开"
        onClick={() => setMode('hidden')}><X /></button>
    </header>
    {!compact && <button type="button" className="agent-browser-frame" onClick={expand} aria-label="放大实时画面">
      <LiveFrame id={page.id} ownerKey={ownerKey} />
      <small title={label}>{label}</small>
    </button>}
  </aside>;
}

export function AgentBrowserPreview({ ownerKey, state }: { ownerKey: string; state: ToolWindowState | null }) {
  const pages = state?.agentPages?.filter(page =>
    page.agentOwnerKey === ownerKey
    && ['running', 'needs_you', 'paused'].includes(state.agentTabStates?.[page.id]?.state || ''));
  const page = pages?.sort((a, b) => (state?.agentTabStates?.[b.id]?.updatedAt || 0)
    - (state?.agentTabStates?.[a.id]?.updatedAt || 0))[0];
  const status = page && state?.agentTabStates?.[page.id];
  return page && status && state?.agentStageStates?.[page.id] === 'parked' ? <Preview key={page.id} ownerKey={ownerKey} page={page} status={status} /> : null;
}
