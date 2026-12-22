import { useEffect, useRef, useState } from 'react';
import type { ToolWindowState } from '../../types/tool-window';

export type PreviewStatus = '连接中' | '重试中' | '实时';

export function AgentBrowserPreview({ id, ownerKey, onStatusChange }: {
  id: string;
  ownerKey: string;
  onStatusChange: (status: PreviewStatus) => void;
}) {
  const [frame, setFrame] = useState<string | null>();
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    let stopped = false;
    let timer: number;
    const capture = async () => {
      if (!document.hidden) {
        const next = await window.piApi.agentBrowserPreview(ownerKey, id).catch(() => null);
        if (stopped) return;
        if (!next) {
          onStatusChange('重试中');
          setFrame(previous => previous ?? null);
        } else if (image.current?.src === next && image.current.naturalWidth) {
          // Identical frames after a missed poll do not fire another load event.
          onStatusChange('实时');
        } else setFrame(next);
      }
      if (!stopped) timer = window.setTimeout(capture, 350);
    };
    void capture();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      onStatusChange('连接中');
    };
  }, [id, ownerKey, onStatusChange]);
  if (!frame) return <span>{frame === null ? '暂未收到画面，正在重试…' : '正在读取画面…'}</span>;
  return <img ref={image} src={frame} alt="" draggable={false} onLoad={() => onStatusChange('实时')}
    onError={() => { setFrame(null); onStatusChange('重试中'); }} />;
}

export function browserStage(ownerKey: string, state: ToolWindowState | null) {
  const page = state?.agentPages?.filter(page => page.agentOwnerKey === ownerKey
    && ['running', 'needs_you', 'paused'].includes(state.agentTabStates?.[page.id]?.state || ''))
    .sort((a, b) => (state.agentTabStates?.[b.id]?.updatedAt || 0) - (state.agentTabStates?.[a.id]?.updatedAt || 0))[0];
  const status = page && state?.agentTabStates?.[page.id];
  if (page && status && state?.agentStageStates?.[page.id] === 'parked') return { page, status };
}
