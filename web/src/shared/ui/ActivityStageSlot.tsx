import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

type Source = 'browser' | 'desktop';
type Slot = { ownerKey?: string; turnId?: string; calls?: Array<{ id: string; kind: Source }> };
type Anchor = Slot & { element: HTMLElement };

// Only the stage subscribes. Incremental tool updates must not invalidate all
// the other replies or remount a native browser view.
function createSlots() {
  let anchors: Anchor[] = [];
  const listeners = new Set<() => void>();
  function notify() { listeners.forEach(listener => listener()); }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => anchors,
    attach(anchor: Anchor) {
      anchors = [...anchors, anchor];
      notify();
      return () => {
        anchors = anchors.filter(value => value !== anchor);
        notify();
      };
    },
  };
}

const Registry = createContext<ReturnType<typeof createSlots> | null>(null);

export function ActivityStageProvider({ children }: { children: ReactNode }) {
  const [registry] = useState(createSlots);
  return <Registry.Provider value={registry}>{children}</Registry.Provider>;
}

export function ActivityStageSlot({ ownerKey, turnId, calls }: Slot) {
  const registry = useContext(Registry);
  const ref = useRef<HTMLDivElement>(null);
  const identity = JSON.stringify(calls || []);
  useLayoutEffect(() => {
    if (registry && ref.current) return registry.attach({ ownerKey, turnId, calls: JSON.parse(identity), element: ref.current });
  }, [registry, ownerKey, turnId, identity]);
  return registry ? <div ref={ref} className="activity-stage-slot" /> : null;
}

export function useActivityAnchor(ownerKey: string, kind: Source, callId?: string) {
  const registry = useContext(Registry)!;
  const anchors = useSyncExternalStore(registry.subscribe, registry.snapshot);
  const available = anchors.filter(anchor => anchor.ownerKey === ownerKey
    && anchor.element.isConnected && !anchor.element.closest('[hidden]'));
  const active = available.filter(anchor => !!anchor.turnId);
  const replies = active.filter(anchor => anchor.calls?.some(call => call.kind === kind));
  const match = callId && replies.find(anchor => anchor.calls?.some(call => call.kind === kind && call.id === callId));
  // A window can report its first frame before the next tool event reaches
  // the transcript. Keep the one unambiguous live reply during that switch.
  const unambiguous = active.length === 1 ? active[0] : !callId && replies.length === 1 ? replies[0] : undefined;
  return (match || unambiguous || available.find(anchor => !anchor.turnId))?.element;
}
