import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LoadingState } from '../../../shared/ui/LoadingState';
import type { BoardExplanation } from '../space/board-contract';
import type { BoardSession } from '../space/board-session';
import { materialKey } from '../space/materials';
import { diagramMarkup } from './diagram';

type Props = { session: BoardSession; row: BoardExplanation; onClose: () => void; onPrevious?: () => void };
type RenderState = 'loading' | 'error' | 'rendered' | 'incomplete';

export function DiagramView({ session, row, onClose, onPrevious }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [port, setPort] = useState<MessagePort>();
  const [status, setStatus] = useState<RenderState>('loading');
  const [body, setBody] = useState<{ text: string; complete: boolean }>();
  const [failure, setFailure] = useState(false);
  const [scheme, setScheme] = useState(document.documentElement.dataset.theme);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const node = frame.current!;
    let active = true;
    let channel: MessageChannel | undefined;
    const observe = new MutationObserver(() => setScheme(document.documentElement.dataset.theme));
    observe.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const timeout = window.setTimeout(() => setStatus('error'), 15000);
    const receive = (event: MessageEvent) => {
      if (!active || event.source !== node.contentWindow || channel) return;
      if (event.data?.type === 'pi-sandbox:ready') {
        void import('virtual:weave-board-diagram').then(({ default: html }) => {
          if (active) node.contentWindow?.postMessage({ type: 'pi-sandbox:render', html }, '*');
        }).catch(() => { if (active) setStatus('error'); });
      } else if (event.data === 'weave:diagram-ready') {
        clearTimeout(timeout);
        channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          if (data === 'close') close.current();
          if (data === 'error' || data === 'incomplete' || data === 'rendered') setStatus(data);
        };
        node.contentWindow?.postMessage('weave:diagram-connect', '*', [channel.port2]);
        setPort(channel.port1);
      }
    };
    window.addEventListener('message', receive);
    node.src = 'pi-ext://sandbox/preview.html';
    return () => {
      active = false;
      observe.disconnect();
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      channel?.port1.close();
    };
  }, []);

  // Keep a single read in flight. The next read takes the newest authorized
  // snapshot, including after a missing notification or a non-append update.
  useLayoutEffect(() => {
    let active = true;
    let revision = 0;
    let reading = false;
    let timer = 0;
    const load = async () => {
      if (!active || reading) return;
      timer = 0;
      reading = true;
      const stamp = revision;
      try {
        const response = await session.client.readSource({ ...session.scope, ref: row.source });
        if (!active) return;
        if (materialKey(response) !== materialKey(row.source) || response.status === 'unavailable') throw Error();
        const text = diagramMarkup(response.blocks.find(block => block.role === 'answer')?.text ?? '');
        setFailure(false);
        setBody({ text, complete: response.status === 'complete' });
      } catch {
        if (active) { setBody(undefined); setFailure(true); }
      } finally {
        reading = false;
        if (active && stamp !== revision) timer = window.setTimeout(load, 60);
      }
    };
    let seq = row.seq;
    const unsubscribe = session.subscribe(() => {
      const next = session.snapshot().explanations.find(item => item.requestId === row.requestId);
      if (!next || next.seq === seq) return;
      seq = next.seq;
      revision++;
      if (!reading && !timer) {
        timer = window.setTimeout(load, next.state === 'running' ? 60 : 0);
      }
    });
    void load();
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [session, row.requestId]);

  const excessive = (body?.text.length ?? 0) > 131072;
  useEffect(() => {
    if (!body || !port || excessive) return;
    port.postMessage({ source: body.text, streaming: !body.complete, scheme: scheme === 'dark' ? 'dark' : 'light' });
  }, [port, body, scheme, excessive]);

  const waiting = row.state === 'running' || row.state === 'queued' || row.state === 'stopping';
  const broken = excessive || status === 'error' || failure || (body?.complete && !body.text);
  return <div className="ws-diagram-view" data-render={status}>
    {broken ? <p role="alert">图解暂时无法显示，请切回原文或重新生成。</p>
      : status === 'incomplete' && <p role="status">图解未完整绘制，已保留可读内容。</p>}
    {onPrevious && (broken || status === 'incomplete' || row.state === 'paused' || row.state === 'unknown') &&
      <button className="text-button" onClick={onPrevious}>查看上次图解</button>}
    {!broken && !body?.text && (!body || waiting) && <LoadingState variant="panel">等待图解内容…</LoadingState>}
    <iframe title="交互图解" ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer"
      hidden={!!broken || !body?.text} />
  </div>;
}
