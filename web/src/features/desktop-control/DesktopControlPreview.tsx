import { MousePointer2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePreviewCapture } from '../../shared/lib/usePreviewCapture';

type DesktopPreview = Parameters<Parameters<Window['piApi']['onDesktopControlPreview']>[0]>[0] & { frameAt?: number };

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
      const previous = last?.windowId === event.windowId && last.bundleId === event.bundleId && last.appName === event.appName && (!event.runId || last.runId === event.runId) ? last : undefined;
      // Focusing an app can finish after the run has already closed.
      if (!event.runId && !previous) return current;
      const clear = event.clearFrame || (event.control && event.control !== 'running');
      const next = new Map(current);
      next.delete(event.sessionId);
      next.set(event.sessionId, {
        ...event, runId: event.runId || previous?.runId,
        control: event.control ?? previous?.control,
        toolCallId: event.toolCallId ?? previous?.toolCallId,
        staged: event.staged ?? previous?.staged,
        title: event.title || previous?.title || '',
        imageDataUrl: clear ? undefined : event.imageDataUrl || previous?.imageDataUrl,
        frameAt: clear ? undefined : event.imageDataUrl ? event.updatedAt : previous?.frameAt,
        panels: clear ? undefined : event.imageDataUrl ? event.panels : previous?.panels,
      });
      return next;
    });
  }), []);
  return ownerKey ? [...sessions.values()].reverse().find(event => event.ownerKey === ownerKey) : undefined;
}

type Frame = Pick<DesktopPreview, 'imageDataUrl' | 'panels'>;

export function DesktopControlPreview({ source, expanded, onStatusChange }: {
  source: DesktopPreview;
  expanded: boolean;
  onStatusChange: (status: string) => void;
}) {
  const [frame, setFrame] = useState<Frame>(source);
  const [blocked, block] = useState('');
  const version = useRef(source);
  const timestamp = useRef<number>();
  useLayoutEffect(() => {
    const prior = version.current;
    version.current = source;
    if (source.clearFrame) {
      setFrame({});
      timestamp.current = undefined;
      block(source.errorMessage || '窗口画面不可用');
      onStatusChange('画面不可用');
    } else if (source.imageDataUrl && (source === prior || source.frameAt !== prior.frameAt || source.imageDataUrl !== prior.imageDataUrl)) {
      // A cursor-only update can carry a cached model screenshot. Never
      // replace a newer live capture with that old image.
      setFrame(source);
      timestamp.current = expanded ? undefined : source.frameAt;
      block('');
      onStatusChange('实时');
    }
  }, [source, expanded, onStatusChange]);
  const target = usePreviewCapture(async current => {
    const { sessionId, runId, windowId, appName, bundleId } = source;
    const shot = await window.piApi.desktopControlPreviewCapture({
      sessionId, runId, windowId, appName, bundleId, maxEdge: expanded ? 1440 : 640, ifUpdatedAfter: timestamp.current,
    }).catch(() => null);
    if (!current() || version.current !== source) return false;
    if (!shot?.ok) {
      if (shot?.clearFrame) {
        setFrame({});
        block(shot.error || '窗口画面不可用');
      }
      onStatusChange(shot?.clearFrame ? '画面不可用' : '重试中');
      return false;
    }
    if (shot.imageDataUrl) {
      timestamp.current = shot.updatedAt;
      setFrame(shot);
    }
    onStatusChange('实时');
    return true;
  }, source.updatedAt, !blocked, expanded ? 550 : 900, 200);
  return <span ref={target} className="activity-stage-image">
    {blocked || (!frame.imageDataUrl ? '正在读取窗口…' : <>
      <span className="activity-stage-window">
        <img src={frame.imageDataUrl} alt="" draggable={false} />
        {source.cursor && <MousePointer2 className="activity-stage-cursor"
          style={{ left: source.cursor.normX / 10 + '%', top: source.cursor.normY / 10 + '%' }} />}
      </span>
      {frame.panels?.map(panel => <img className="activity-stage-popup" key={panel.windowId} src={panel.imageDataUrl} alt="应用弹窗" draggable={false} />)}
    </>)}
  </span>;
}
