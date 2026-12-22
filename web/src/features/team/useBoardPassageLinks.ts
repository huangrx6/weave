import { useState, type FocusEvent } from 'react';

type Citation = { source?: number; item?: string };

// An item points to one paragraph. Only the paragraph itself points back to
// the group of items citing it. A citation-less item still has its own identity.
export function useBoardPassageLinks() {
  const [active, setActive] = useState<Citation>();
  function linkPassage(source: number | undefined, item?: string) {
    const linked = active && (item && active.item
      ? item === active.item
      : source != null && source === active.source);
    const activate = () => setActive({ source, item });
    const clear = () => setActive(current => current?.item === item && current?.source === source ? undefined : current);
    return {
      'data-linked': linked || undefined,
      onMouseEnter: activate,
      onMouseLeave: clear,
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.target.matches(':focus-visible')) activate();
      },
      onBlur: clear,
    };
  }
  return { linkPassage, active };
}

export type LinkPassage = ReturnType<typeof useBoardPassageLinks>['linkPassage'];
