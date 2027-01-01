import type { MouseEvent } from 'react';

// The next request can appear under the pointer during the same double click.
// Keyboard and assistive activations have detail 0 and remain immediate.
export function guardDecisionClick(event: MouseEvent<HTMLElement>) {
  if (event.detail <= 1) return;
  event.preventDefault();
  event.stopPropagation();
}
