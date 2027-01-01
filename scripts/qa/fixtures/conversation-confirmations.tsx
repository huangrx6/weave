import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ConversationConfirmations, useConfirmationInbox, useConversationConfirmation,
} from '../../../web/src/features/permissions/ConversationConfirmations';
import type { PermissionConfirmRequest as Request, PermissionConfirmResponse } from '../../../web/src/types/permission-types';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

// Delay the initial bridge read until after live requests and dismissals.
const arrivals = new Set<(request: Request) => void>();
const dismissals = new Set<(id: string) => void>();
const responses: PermissionConfirmResponse[] = [];
const queued = new Map<string, Request>();
const arrive = (request: Request) => arrivals.forEach(listener => listener(request));
let reads = 0, failSend = false;
let snapshot = Promise.withResolvers<Request[]>();
Object.assign(window, {
  piApi: {
    onConfirmRequest(listener) { arrivals.add(listener); return () => arrivals.delete(listener); },
    onConfirmDismissed(listener) { dismissals.add(listener); return () => dismissals.delete(listener); },
    pendingConfirmations() { reads++; return snapshot.promise; },
    confirmResponse(result) {
      if (failSend) {
        failSend = false;
        throw new Error('simulated transport error');
      }
      responses.push(result);
      const next = queued.get(result.id);
      if (!next) return;
      queued.delete(result.id);
      arrive(next);
    },
  } satisfies Pick<Window['piApi'], 'onConfirmRequest' | 'onConfirmDismissed' | 'pendingConfirmations' | 'confirmResponse'>,
  probe: {
    ready: () => arrivals.size === 1 && dismissals.size === 1,
    arrive,
    queue: (id: string, next: Request) => queued.set(id, next),
    dismiss: (id: string) => dismissals.forEach(listener => listener(id)),
    reads: () => reads,
    failRead() {
      snapshot.reject(new Error('simulated snapshot error'));
      snapshot = Promise.withResolvers<Request[]>();
    },
    restore: (items: Request[]) => snapshot.resolve(items),
    failSend() { failSend = true; },
    responses,
  },
});

function View({ source, active }: { source: string; active: boolean }) {
  const { card, destination } = useConversationConfirmation(source);
  return <section hidden={!active} data-source={source} data-target={destination?.requestId}>{card}</section>;
}

function Fixture() {
  const { requests, locate } = useConfirmationInbox();
  const [active, setActive] = useState('thread:t');
  return <main style={{ padding: 16, height: '100%', overflow: 'auto' }}>
    <nav aria-label="收件箱">
      {requests.map(({ id, owner }) => owner && <button key={id} onClick={() => {
        setActive(owner.key);
        locate({ key: owner.key, requestId: id });
      }}>{owner.title}</button>)}
    </nav>
    <View source="thread:t" active={active === 'thread:t'} />
    <View source="temporary:a" active={active === 'temporary:a'} />
    <View source="temporary:b" active={active === 'temporary:b'} />
    <textarea aria-label="草稿" />
  </main>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><ConversationConfirmations><Fixture /></ConversationConfirmations></StrictMode>,
);
