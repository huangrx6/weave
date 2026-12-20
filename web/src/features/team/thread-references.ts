import { useEffect } from 'react';

// A destination may still be loading its lazy bundle when a reference arrives.
const pending = new Map<string, string[]>();
const listeners = new Set<() => void>();
export function appendThreadReference(id: string, text: string) {
  pending.set(id, [...(pending.get(id) ?? []), text]);
  listeners.forEach(notify => notify());
}

export function useThreadReferences(id: string, update: (change: (previous: string) => string) => void) {
  useEffect(() => {
    const consume = () => {
      const references = pending.get(id);
      if (!references) return;
      pending.delete(id);
      update(previous => [previous, ...references].filter(Boolean).join('\n\n'));
    };
    listeners.add(consume);
    consume();
    return () => { listeners.delete(consume); };
  }, [id, update]);
}
