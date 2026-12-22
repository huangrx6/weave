import { useLayoutEffect, useRef, type ReactNode } from 'react';

type Props = { label: string; children: ReactNode; onClose: () => void };

/** Each sheet owns a native modal layer. Closing it restores the previous layer's focus. */
export function ModalSheet({ label, children, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('.rc-sheet-header button:last-child')?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog ref={ref} className="rc-sheet-backdrop" aria-label={label}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]'
        )).filter(node => node.tabIndex >= 0 && node.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (!first || !last) return;
        const active = document.activeElement;
        if (!controls.includes(active as HTMLElement) || active === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      {children}
    </dialog>
  );
}
