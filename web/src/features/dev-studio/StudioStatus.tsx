import { Activity, CirclePause } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import type { SpatialRoute } from '../../shell/spatial/spatial-types';
import type { StudioSummary } from '../../types/dev-studio';

export type StudioTreeControl = { open: boolean; toggle: () => void };

export const StudioFileContext = createContext<{
  file?: { cwd: string; path: string };
  consume: () => void;
  setTreeControl?: (control: StudioTreeControl | null) => void;
  setThreadDirectory?: (cwd: string | undefined) => void;
}>({ consume: () => {} });

// Only the visible conversation publishes its resolved local directory.
export function useThreadDirectory(cwd?: string) {
  const { setThreadDirectory } = useContext(StudioFileContext);
  useLayoutEffect(() => {
    if (!cwd || !setThreadDirectory) return;
    setThreadDirectory(cwd);
    return () => setThreadDirectory(undefined);
  }, [cwd, setThreadDirectory]);
}

// Only active sessions need a route back to the working copy that launched them.
// Keep this bridge independent of the editor bundle.
const origins = new Map<string, SpatialRoute>();
export function rememberOrigin(root: string, project: string, threadId?: string) {
  if (origins.size >= 100) origins.delete(origins.keys().next().value!);
  origins.set(root, threadId ? { level: 'board', threadId, cwd: project, tab: 'code' }
    : { level: 'project', cwd: project, tab: 'code' });
}

export function StudioStatus({ onOpen, active }: { onOpen: (target: SpatialRoute) => void; active: boolean }) {
  const [summaries, set] = useState(new Map<string, StudioSummary>());
  useEffect(() => window.piApi.onDevStudioChanged?.((cwd, summary) => {
    if (!summary) return;
    set(previous => {
      const old = previous.get(cwd);
      if (old?.running === summary.running && old.paused === summary.paused) return previous;
      const next = new Map(previous);
      if (summary.running || summary.paused) next.set(cwd, summary);
      else next.delete(cwd);
      return next;
    });
  }), []);
  if (active || !summaries.size) return null;
  const entries = [...summaries.entries()].sort((a,b) => b[1].paused - a[1].paused);
  const [cwd, summary] = entries[0];
  const label = summary.paused ? '返回暂停位置' : '返回运行服务';
  return <button type="button" className="window-nav-btn studio-project-trigger" title={label + ' · ' + cwd}
    aria-label={label} onClick={() => onOpen(origins.get(cwd) ?? {level: 'project', cwd, tab: 'code'})}>
    {summary.paused ? <CirclePause /> : <Activity />}<span>{summary.paused ? '调试暂停' : '服务运行中'}</span>
  </button>;
}
