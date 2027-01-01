import { useLayoutEffect, useRef, type RefObject, type KeyboardEvent } from 'react';
import { isComposingKey, restoreDismissedFocus } from '../lib/keyboard-navigation';
import { localMotionEnabled, onMotionInterrupted } from '../lib/motion';
import '../styles/modal-motion.css';

/** Confirm, form, picker, editor, and multi-pane workspace, in increasing order. */
export type DialogSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type ModalDismiss = (finish: () => void) => Promise<void>;

/** One focus lifecycle for settings forms and resource details, including nested dialogs. */
export function useModalDialog(open = true) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onKeyDown = useModalKeyboard(dialogRef);

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current!;
    const previous = document.activeElement as HTMLElement | null;
    // Escape changes the global modality before native close restores focus.
    // Remember how this particular dialog was opened, including nested ones.
    const keyboardOpener = document.documentElement.dataset.focusModality === 'keyboard'
      && previous?.matches(':focus-visible');
    dialog.showModal();
    // Chromium's showModal() auto-focuses the first focusable descendant when nothing sets
    // autofocus, which is usually the header close (×) button and draws a spurious focus ring.
    // Move initial focus to the dialog container itself unless an editable field or explicit
    // [autofocus] element claimed it; callers like SettingsDialog and ConfirmShell still apply
    // their own initial focus right afterward, while Esc/Tab trapping and focus restoration work.
    const landed = document.activeElement as HTMLElement | null;
    const keepInitialFocus = Boolean(
      landed && dialog.contains(landed) && landed.matches('[autofocus], input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"]'),
    );
    if (!keepInitialFocus) {
      if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
      dialog.focus({ preventScroll: true });
    }
    return () => {
      delete dialog.dataset.modalClosing;
      const active = document.activeElement;
      const restore = active === document.body || active === dialog || dialog.contains(active);
      dialog.close();
      if (restore && previous?.isConnected) restoreDismissedFocus(previous, keyboardOpener);
    };
  }, [open]);

  const dismiss: ModalDismiss = async (finish) => {
    const dialog = dialogRef.current;
    if (!dialog?.open || dialog.hasAttribute('data-modal-closing')) return;
    dialog.dataset.modalClosing = '';
    // Do not wait on nested spinners, tooltips, or an unrelated field transition.
    const surface = dialog.querySelector(':scope > :is(.detail-dialog, .confirm-card)') ?? dialog;
    const exits = surface.getAnimations().filter(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === 'opacity');
    if (exits.length && localMotionEnabled()) {
      // Chromium may suspend an occluded window before the exit gets a final frame.
      // A completed save must still release the dialog and return to its picker.
      await new Promise<void>(resolve => {
        const release = onMotionInterrupted(done);
        const timer = window.setTimeout(done, 500);
        function done() {
          window.clearTimeout(timer);
          release();
          resolve();
        }
        void Promise.allSettled(exits.map(animation => animation.finished)).then(done);
      });
    }
    if (dialog.isConnected && dialog.open && dialog.hasAttribute('data-modal-closing')) finish();
  };

  return { dialogRef, onKeyDown, dismiss };
}

/** Sheet contents are portalled into the dialog, so they bind this same handler at their root. */
export function useModalKeyboard(dialogRef: RefObject<HTMLDialogElement | null>) {
  const composingEscape = useRef(false);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    // Chromium can dispatch a trusted native cancel even when Escape belongs to IME.
    // Suppress that cancellation only; let the IME receive its normal key default.
    const onCancel = (event: Event) => {
      if (!composingEscape.current) return;
      composingEscape.current = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dialog.addEventListener('cancel', onCancel, true);
    return () => dialog.removeEventListener('cancel', onCancel, true);
  }, [dialogRef]);

  return function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return;
    // React portal events can bubble through an outer dialog; only the owner traps focus.
    if ((event.target as Element).closest('dialog') !== dialogRef.current) return;
    if (dialogRef.current?.hasAttribute('data-modal-closing')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    composingEscape.current = event.key === 'Escape' && isComposingKey(event.nativeEvent);
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current!;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), details > summary:first-of-type, [tabindex]',
    )].filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0);
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      first.focus();
    }
  };
}
