import type { Element, ElementContent, Root, RootContent } from 'hast';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const quoteEnd: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' };

// Markdown can split one quotation across several emphasis nodes. Carry its
// delimiter through inline markup, but never into the next paragraph.
function transform(node: Root | Element, pattern: RegExp, quote = ''): string {
  const next: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === 'element' && !['blockquote', 'code', 'pre', 'a'].includes(child.tagName)) {
      const inline = ['em', 'strong', 'del', 'span'].includes(child.tagName);
      const end = transform(child, pattern, inline ? quote : '');
      quote = inline ? end : '';
    }
    if (child.type !== 'text') {
      next.push(child);
      continue;
    }

    const { value } = child;
    let offset = 0;
    for (const match of value.matchAll(pattern)) {
      const token = match[0];
      if (quote) {
        if (token === quote) quote = '';
        continue;
      }
      if (token.length === 1) {
        quote = quoteEnd[token] ?? '';
        continue;
      }
      if (match.index > offset) next.push({ type: 'text', value: value.slice(offset, match.index) });
      next.push({
        type: 'element', tagName: 'mark', properties: { className: ['tr-inline-mention'] },
        children: [{ type: 'text', value: token }],
      });
      offset = match.index + token.length;
    }
    if (!offset) next.push(child);
    else if (offset < value.length) next.push({ type: 'text', value: value.slice(offset) });
  }
  if (node.type === 'root') node.children = next;
  else node.children = next.filter((child): child is ElementContent => child.type !== 'doctype');
  return quote;
}

// A mention is a shortcut to a member, never proof they replied.
export function createRehypeMentions(names: readonly string[]) {
  const ordered = [...new Set(names.map(name => name.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!ordered.length) return () => () => {};
  const pattern = new RegExp('["“”「」『』]|(?<![\\w.\\\\-])[@＠](?:' +
    ordered.map(escapeRegExp).join('|') + ')(?![\\w-])', 'giu');
  return () => (tree: Root) => { transform(tree, pattern); };
}
