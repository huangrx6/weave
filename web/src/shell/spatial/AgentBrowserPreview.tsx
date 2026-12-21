import { useEffect, useState } from 'react';
import type { ToolWindowState } from '../../types/tool-window';

export function AgentBrowserPreview({ id, ownerKey, onReadyChange }: {
  id: string;
  ownerKey: string;
  onReadyChange: (ready: boolean) => void;
}) {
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
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      onReadyChange(false);
    };
  }, [id, ownerKey, onReadyChange]);
  return frame ? <img src={frame} alt="" draggable={false} onLoad={() => onReadyChange(true)} /> : <span>正在读取画面…</span>;
}

export function browserStage(ownerKey: string, state: ToolWindowState | null) {
  const page = state?.agentPages?.filter(page => page.agentOwnerKey === ownerKey
    && ['running', 'needs_you', 'paused'].includes(state.agentTabStates?.[page.id]?.state || ''))
    .sort((a, b) => (state.agentTabStates?.[b.id]?.updatedAt || 0) - (state.agentTabStates?.[a.id]?.updatedAt || 0))[0];
  const status = page && state?.agentTabStates?.[page.id];
  if (page && status && state?.agentStageStates?.[page.id] === 'parked') return { page, status };
}
