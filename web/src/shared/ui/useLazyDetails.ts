import { useCallback, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { afterDisclosureResize } from './useDisclosure';

// Native details animates its own height. Keep lazy content through the exit
// only, so closing does not collapse the animation's intrinsic height to zero.
export function useLazyDetails(initiallyOpen = false) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [phase, setPhase] = useState<'open' | 'closing' | 'closed'>(initiallyOpen ? 'open' : 'closed');
  const setOpen = useCallback((next: boolean) => {
    setPhase(current => next ? 'open' : current === 'open' ? 'closing' : current);
  }, []);

  useLayoutEffect(() => {
    if (phase !== 'closing') return;
    const element = ref.current;
    if (!element) return setPhase('closed');
    return afterDisclosureResize(element, () => {
      if (!element.open) setPhase('closed');
    });
  }, [phase]);

  const open = phase === 'open';
  const onToggle = (event: SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open);
  return { open, setOpen, present: phase !== 'closed', props: { ref, open, onToggle } };
}
