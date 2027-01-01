export type EditKind = 'insert' | 'delete' | 'paste';

// Listen on the editor's container, so replacing the contenteditable does not
// leave a stale subscription. No key codes, text, selection or clipboard reads.
export function bindTypingEvents(host: HTMLElement, handle: (kind: EditKind, at: number) => void) {
  const events = new AbortController();
  let compositionAt = -Infinity, committedAt = -Infinity;
  let clipboardAt = -Infinity;
  function observe(event: Event) {
    const target = event.target as HTMLElement;
    if (!target.matches('.composer-editor, .appearance-atmosphere-preview input') ||
        target.matches('[aria-readonly=true], [readonly], [disabled]')) return;
    const at = event.timeStamp;
    if (event.type === 'compositionend') {
      if (at - compositionAt < 50) committedAt = at;
      compositionAt = -Infinity;
      return;
    }
    // The rich editor handles cut and paste itself. Native inputs can also
    // emit a matching input event, which must not count as a second edit.
    if (event.type === 'paste' || event.type === 'cut') {
      clipboardAt = at;
      handle(event.type === 'paste' ? 'paste' : 'delete', at);
      return;
    }
    const { inputType, isComposing } = event as InputEvent;
    if (!inputType) return;
    if (inputType === 'insertFromPaste' || inputType === 'deleteByCut') {
      if (at - clipboardAt > 90) handle(inputType === 'deleteByCut' ? 'delete' : 'paste', at);
    } else if (inputType.startsWith('delete')) {
      handle('delete', at);
    } else if (inputType === 'insertText' || inputType === 'insertCompositionText' || inputType === 'insertFromComposition') {
      // Count intermediate IME edits, but not a second copy of the final commit.
      if (at - committedAt < 35) return;
      if (isComposing || inputType === 'insertCompositionText') compositionAt = at;
      handle('insert', at);
    } else if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      handle('insert', at);
    }
  }
  for (const name of ['input', 'paste', 'cut', 'compositionend']) {
    host.addEventListener(name, observe, { capture: true, signal: events.signal });
  }
  return () => events.abort();
}
