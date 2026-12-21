import { MousePointer2 } from 'lucide-react';
import { useEffect, useState } from 'react';

type DesktopPreview = Parameters<Parameters<Window['piApi']['onDesktopControlPreview']>[0]>[0];

// Keep just the latest event for each live execution. Changing conversation
// selects another stage without changing the session used for app permissions.
export function useDesktopPreview(ownerKey?: string) {
  const [sessions, setSessions] = useState(() => new Map<string, DesktopPreview>());
  useEffect(() => window.piApi.onDesktopControlPreview(event => {
    setSessions(current => {
      const last = current.get(event.sessionId);
      if (event.status === 'closed') {
        if (!last || last.runId !== event.runId) return current;
        const next = new Map(current);
        next.delete(event.sessionId);
        return next;
      }
      if (!event.windowId || !event.ownerKey) return current;
      const previous = last?.windowId === event.windowId && (!event.runId || last.runId === event.runId) ? last : undefined;
      // Focusing an app can finish after the run has already closed.
      if (!event.runId && !previous) return current;
      const next = new Map(current);
      next.delete(event.sessionId);
      next.set(event.sessionId, {
        ...event, runId: event.runId || previous?.runId,
        staged: event.staged ?? previous?.staged,
        title: event.title || previous?.title || '',
        imageDataUrl: event.imageDataUrl || previous?.imageDataUrl,
        panels: event.imageDataUrl ? event.panels : previous?.panels,
      });
      return next;
    });
  }), []);
  return ownerKey ? [...sessions.values()].reverse().find(event => event.ownerKey === ownerKey) : undefined;
}

export function DesktopControlPreview({ source, expanded }: { source: DesktopPreview; expanded: boolean }) {
  const [frame, setFrame] = useState(source);
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    let timer: number;
    let timestamp = source.imageDataUrl && !expanded ? source.updatedAt : undefined;
    setFrame(source);
    setError('');
    const capture = async () => {
      if (!document.hidden) {
        const { sessionId, windowId, appName, bundleId } = source;
        const shot = await window.piApi.desktopControlPreviewCapture({
          sessionId, windowId, appName, bundleId, maxEdge: expanded ? 1440 : 640, ifUpdatedAfter: timestamp,
        }).catch(() => null);
        if (stopped) return;
        if (!shot?.ok) {
          setError(shot?.error || '窗口画面暂不可用');
          return;
        }
        if (shot.imageDataUrl) {
          timestamp = shot.updatedAt;
          setFrame({ ...source, imageDataUrl: shot.imageDataUrl, panels: shot.panels });
        }
      }
      if (!stopped) timer = window.setTimeout(capture, 500);
    };
    timer = window.setTimeout(capture, timestamp ? 500 : 0);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [source, expanded]);
  if (error) return <span>{error}</span>;
  if (!frame.imageDataUrl) return <span>正在读取窗口…</span>;
  return <>
    <span className="activity-stage-window">
      <img src={frame.imageDataUrl} alt="" draggable={false} />
      {source.cursor && <MousePointer2 key={source.updatedAt} className="activity-stage-cursor"
        style={{ left: source.cursor.normX / 10 + '%', top: source.cursor.normY / 10 + '%' }} />}
    </span>
    {frame.panels?.map(panel => <img className="activity-stage-popup" key={panel.windowId} src={panel.imageDataUrl} alt="应用弹窗" draggable={false} />)}
  </>;
}
