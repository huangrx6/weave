import { useEffect, useRef, useState } from 'react';
import { usePreviewCapture } from '../../shared/lib/usePreviewCapture';
import type { ToolWindowState } from '../../types/tool-window';

export type PreviewStatus = '连接中' | '重试中' | '实时';

export function AgentBrowserPreview({ id, ownerKey, revision, enabled, onStatusChange }: {
  id: string;
  ownerKey: string;
  revision?: number;
  enabled: boolean;
  onStatusChange: (status: PreviewStatus) => void;
}) {
  const [frame, setFrame] = useState<string | null>();
  const image = useRef<HTMLImageElement>(null);
  const target = usePreviewCapture(async current => {
    const next = await window.piApi.agentBrowserPreview(ownerKey, id).catch(() => null);
    if (!current()) return false;
    if (!next) {
      onStatusChange('重试中');
      setFrame(previous => previous ?? null);
      return false;
    }
    if (image.current?.src === next && image.current.naturalWidth) onStatusChange('实时');
    else setFrame(next);
    return true;
  }, revision, enabled, 550, 135);
  useEffect(() => () => onStatusChange('连接中'), [onStatusChange, enabled]);
  if (!enabled) return null;
  return <span className="activity-stage-image" ref={target}>
    {frame ? <img ref={image} src={frame} alt="" draggable={false} onLoad={() => onStatusChange('实时')}
      onError={() => { setFrame(null); onStatusChange('重试中'); }} />
      : frame === null ? '暂未收到画面，正在重试…' : '正在读取画面…'}
  </span>;
}

export function browserStage(ownerKey: string, state: ToolWindowState | null) {
  const page = state?.agentPages?.filter(page => page.agentOwnerKey === ownerKey
    && ['running', 'needs_you', 'paused'].includes(state.agentTabStates?.[page.id]?.state || ''))
    .sort((a, b) => (state.agentTabStates?.[b.id]?.updatedAt || 0) - (state.agentTabStates?.[a.id]?.updatedAt || 0))[0];
  const status = page && state?.agentTabStates?.[page.id];
  const mount = page && state?.agentStageStates?.[page.id];
  if (page && status && mount) return { page, status, docked: mount === 'slot' };
}
