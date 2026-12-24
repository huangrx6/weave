// A scrollTop in a 576px card does not describe the same passage in a full
// width reply. Pin the visible paragraph (or list item, code or table row)
// and the fraction of it above the viewport, only on an explicit view change.
const blocks = 'p, h1, h2, h3, h4, h5, h6, tr, pre, li:not(:has(p, li)), .turn-file-row, .turn-todo-toggle';
export type Passage = { index: number; text: string; offset: number; clipped: number };

export function capturePassage(view: HTMLElement, message: HTMLElement) {
  const frame = view.getBoundingClientRect();
  if (!frame.height || !message.offsetHeight) return;
  const scale = frame.height / view.offsetHeight;
  const nodes = message.querySelectorAll<HTMLElement>(blocks);
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    const box = node.getBoundingClientRect();
    if (!box.height || box.bottom <= frame.top + 1 || box.top >= frame.bottom) continue;
    return {
      index, text: node.textContent?.trim().slice(0, 80) || '',
      offset: Math.max(0, (box.top - frame.top) / scale),
      clipped: Math.max(0, (frame.top - box.top) / box.height),
    };
  }
}

export function restorePassage(view: HTMLElement, message: HTMLElement, passage: Passage) {
  const frame = view.getBoundingClientRect();
  if (!frame.height) return false;
  const nodes = message.querySelectorAll<HTMLElement>(blocks);
  const matches = (node: HTMLElement) => node.offsetHeight && node.textContent?.trim().startsWith(passage.text);
  const original = nodes[passage.index];
  const node = original && matches(original) ? original : Array.from(nodes).find(matches);
  if (!node) return false;
  const box = node.getBoundingClientRect();
  const offset = Math.min(passage.offset, view.clientHeight / 3);
  view.scrollTop += (box.top + passage.clipped * box.height - frame.top) * view.offsetHeight / frame.height - offset;
  return true;
}
