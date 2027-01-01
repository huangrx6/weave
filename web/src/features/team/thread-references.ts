import { useEffect } from 'react';

// A destination may still be loading its lazy bundle when a reference arrives.
const pending = new Map<string, string[]>();
const listeners = new Map<string, () => void>();
type UpdateDraft = (change: (previous: string) => string) => void;

export function appendThreadReference(id: string, text: string) {
  pending.set(id, [...(pending.get(id) ?? []), text]);
  listeners.get(id)?.();
}

export function subscribeThreadReferences(id: string | undefined, update: UpdateDraft) {
  if (!id) return;
  const consume = () => {
    const references = pending.get(id);
    if (!references) return;
    pending.delete(id);
    update(previous => [previous, ...references].filter(Boolean).join('\n\n'));
  };
  listeners.set(id, consume);
  consume();
  return () => {
    if (listeners.get(id) === consume) listeners.delete(id);
  };
}

export function useThreadReferences(id: string | undefined, update: UpdateDraft) {
  useEffect(() => subscribeThreadReferences(id, update), [id, update]);
}
