import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type KeyboardEvent } from 'react';
import { isComposingKey, menuFocusIndex } from '../lib/keyboard-navigation';

type Props = Omit<ComponentPropsWithoutRef<'div'>, 'onKeyDown'> & { role: 'radiogroup' | 'tablist' };

function choices(group: HTMLElement) {
  return Array.from(group.querySelectorAll<HTMLButtonElement>('button:is([role="radio"], [role="tab"]):enabled'))
    .filter(item => item.getAttribute('aria-disabled') !== 'true' && !item.hidden);
}

/** Keep a single Tab stop even when no preset matches a custom value. */
export function ChoiceGroup({ role, ...props }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const items = choices(ref.current!);
    const selected = items.find(item => item.matches('[aria-checked="true"], [aria-selected="true"]')) ?? items[0];
    for (const item of items) item.tabIndex = item === selected ? 0 : -1;
  });

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey || isComposingKey(event.nativeEvent)) return;
    const items = choices(event.currentTarget);
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const vertical = props['aria-orientation'] === 'vertical';
    const radio = role === 'radiogroup';
    const horizontalKey = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const verticalKey = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (!radio && (vertical ? horizontalKey : verticalKey)) return;
    const key = horizontalKey ? (event.key === 'ArrowLeft' ? 'ArrowUp' : 'ArrowDown') : event.key;
    const next = menuFocusIndex(key, index, items.length, true);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const target = items[next];
    target.focus();
    if (target !== items[index]) target.click();
  }

  return <div {...props} ref={ref} role={role} onKeyDown={navigate} />;
}
