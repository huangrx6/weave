import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ToolConfirmCard, ToolConfirmDialog, type ConfirmRequest, type ConfirmResult } from '../../shared/ui/ConfirmDialog';
import { toast } from '../../shared/ui/Toast';

// A navigation intent is transient. It must never become the reply target or a saved route.
type Destination = { key: string; eventId?: string; requestId?: string };
// Local render identity only. An updated request must not inherit a pointer-down,
// keyboard focus or pending dialog animation from its previous contents.
type LiveRequest = ConfirmRequest & { renderKey: number; sendFailed?: boolean };
const restoreDelays = [500, 2000];
// Match the main process: one visible head per conversation, plus one unowned queue.
const queueKey = (request: ConfirmRequest) => request.owner?.key || '';
type Confirmations = {
  requests: LiveRequest[];
  respond: (request: LiveRequest, result: ConfirmResult) => boolean;
  destination?: Destination;
  locate: (target: Destination) => void;
  handled: (target: Destination) => void;
};

const Context = createContext<Confirmations>({
  requests: [], respond: () => false, locate() {}, handled() {},
});

export function ConversationConfirmations({ children }: { children: ReactNode }) {
  const [requests, setRequests] = useState<LiveRequest[]>([]);
  const [destination, locate] = useState<Destination>();
  const handled = useCallback((target: Destination) => locate(current => current === target ? undefined : current), []);
  const pending = useRef(new Map<string, LiveRequest>());
  const sequence = useRef(0);
  const duringRead = useRef<Set<string>>();
  const dismiss = useCallback((id: string) => {
    duringRead.current?.add(id);
    if (pending.current.delete(id)) setRequests([...pending.current.values()]);
    locate(current => current?.requestId === id ? undefined : current);
  }, []);
  const respond = useCallback((request: LiveRequest, result: ConfirmResult) => {
    const { id } = request;
    if (pending.current.get(id) !== request) return false;
    try {
      window.piApi.confirmResponse({ id, ...result });
    } catch {
      // Never replay an approval. Remount to release the dialog's closing
      // state and drop any broader permission selected before the failure.
      if (pending.current.get(id) === request) {
        pending.current.set(id, { ...request, renderKey: ++sequence.current, sendFailed: true });
        setRequests([...pending.current.values()]);
      }
      return false;
    }
    if (pending.current.get(id) === request) dismiss(id);
    return true;
  }, [dismiss]);

  useEffect(() => {
    const live = pending.current;
    // Listen before reading the snapshot. A remote decision, timeout or local click
    // during that read must not bring a stale prompt back after a reload.
    const closed = new Set<string>();
    const seenQueues = new Set([...live.values()].map(queueKey));
    duringRead.current = closed;
    const add = (request: ConfirmRequest) => {
      const key = queueKey(request);
      if (duringRead.current === closed) {
        if (closed.has(request.id)) return;
        seenQueues.add(key);
      }
      const previous = [...live.values()].find(item => queueKey(item) === key);
      if (previous && previous.id !== request.id) dismiss(previous.id);
      live.set(request.id, { ...request, renderKey: ++sequence.current });
      setRequests([...live.values()]);
    };
    const off = window.piApi.onConfirmRequest(add);
    const offDismiss = window.piApi.onConfirmDismissed?.(dismiss);
    let timer: number | undefined;
    async function restore(attempt = 0) {
      // Keep the same live event history across retries. A successor can
      // arrive and close before a later snapshot returns.
      let snapshot: ConfirmRequest[];
      try {
        snapshot = await window.piApi.pendingConfirmations?.() ?? [];
      } catch {
        if (duringRead.current !== closed) return;
        if (attempt < restoreDelays.length) {
          timer = window.setTimeout(() => void restore(attempt + 1), restoreDelays[attempt]);
          return;
        }
        toast.warning('未能恢复待授权操作，请重新加载窗口。');
        snapshot = [];
      }
      if (duringRead.current !== closed) return;
      for (const request of snapshot) {
        if (!seenQueues.has(queueKey(request)) && !live.has(request.id)) add(request);
      }
      duringRead.current = undefined;
    }
    void restore();
    return () => { duringRead.current = undefined; window.clearTimeout(timer); off(); offDismiss?.(); };
  }, [dismiss]);

  const fallback = requests.find(item => !item.owner);
  return <Context.Provider value={{ requests, respond, destination, locate, handled }}>
    {children}
    {fallback && <ToolConfirmDialog key={fallback.renderKey} request={fallback} sendFailed={fallback.sendFailed}
      onRespond={result => respond(fallback, result)} />}
  </Context.Provider>;
}

export function useConfirmationInbox() {
  return useContext(Context);
}

// Only an explicit navigation should move focus. Keep the first Tab inside
// the request, without making Enter an implicit approval or moving outer panes.
export function revealConfirmation(feed: HTMLElement | null, selector: string) {
  const card = feed?.querySelector<HTMLElement>(selector);
  if (!feed?.clientHeight || !card?.getClientRects().length) return;
  const box = card.getBoundingClientRect();
  const inset = box.height > feed.clientHeight ? 12 : (feed.clientHeight - box.height) / 2;
  feed.scrollTop += box.top - feed.getBoundingClientRect().top - inset;
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
  // Synchronize following before ResizeObserver runs, even if scrollTop was unchanged.
  return { card, atBottom: feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2 };
}

export function useConversationConfirmation(key: string) {
  const { requests, respond, destination, handled, locate } = useConfirmationInbox();
  const request = requests.find(item => item.owner?.key === key);
  // Streaming updates elsewhere in the feed should not reparse the same command.
  const card = useMemo(() => request && <ToolConfirmCard key={request.renderKey} request={request} sendFailed={request.sendFailed}
    onRespond={result => respond(request, result)} />, [request, respond]);
  const reveal = request && (() => locate({ key, requestId: request.id }));
  const deny = request && (() => {
    // This shortcut is available even if the conversation failed to load.
    if (!respond(request, { accepted: false })) toast.error('未能拒绝该操作，请检查待授权请求。');
  });
  return { request, card, reveal, deny, destination: destination?.key === key ? destination : undefined, handled };
}
