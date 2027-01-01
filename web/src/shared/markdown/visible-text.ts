// Use the rendered prose and code, excluding controls and hidden alternatives.
const ignored = 'button, [hidden], [aria-hidden="true"], .markdown-code-bar, .markdown-diagram-loading, .markdown-diagram-error';

export function visibleTextNodes(block: HTMLElement) {
  const nodes: Text[] = [];
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.length && !node.parentElement?.closest(ignored) &&
        node.parentElement?.checkVisibility({ visibilityProperty: true })) nodes.push(node);
  }
  return nodes;
}
