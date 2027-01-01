import type { ReactNode } from 'react';

function classes(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ');
}

export function SettingsResourceCard({
  children,
  className,
  disabled = false,
  selected = false,
  expanded = false,
}: {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  selected?: boolean;
  expanded?: boolean;
}) {
  return <article
    className={classes(
      'settings-resource-card',
      className,
      disabled && 'is-disabled',
      selected && 'is-selected',
      expanded && 'is-expanded',
    )}
  >
    {children}
  </article>;
}
