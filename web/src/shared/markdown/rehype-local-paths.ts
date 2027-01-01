import { localHrefPath, pathToken, WINDOWS_DRIVE_ROOT } from '../files/file-path-links.ts';
import type { Element, ElementContent, Root, RootContent } from 'hast';

/**
 * Rehype plugin: turn local paths in rendered markdown into file links.
 *
 * Handles two shapes the model actually produces:
 *   - inline code, e.g. `travel/一周旅游计划.md` — the whole span is a path;
 *   - plain prose tokens such as 见 travel/notes.md — the token alone is a path.
 *
 * Code blocks (`pre`), existing links (`a`) and non-path prose are untouched.
 * The link carries `dataPath` so the renderer can confirm the path on disk and
 * open a preview instead of navigating the window.
 */

// Prefer a directory boundary over splitting a filename or its extension.
// A soft break adds no character to the path when it is selected or copied.
function pathLabel(value: string): ElementContent[] {
  const children: ElementContent[] = [];
  for (const part of value.split(/(?<=[/\\])/)) {
    if (children.length) children.push({ type: 'element', tagName: 'wbr', properties: {}, children: [] });
    children.push({ type: 'text', value: part });
  }
  return children;
}

function linkFor(value: string, children = pathLabel(value)): Element {
  return {
    type: 'element',
    tagName: 'a',
    properties: { dataPath: value, className: ['md-path-link'] },
    children,
  };
}

function splitText(value: string) {
  const parts: ElementContent[] = [];
  for (const chunk of value.split(/(\s+|[、，；])/u)) {
    if (!chunk) continue;
    if (/^\s+$/.test(chunk)) {
      parts.push({ type: 'text', value: chunk });
      continue;
    }
    const path = pathToken(chunk);
    if (!path) {
      parts.push({ type: 'text', value: chunk });
      continue;
    }
    // pathToken removes sentence punctuation from the link target. Keep
    // that suffix as adjacent prose, even when the file does not exist.
    parts.push(linkFor(path));
    if (path.length < chunk.length) parts.push({ type: 'text', value: chunk.slice(path.length) });
  }
  return parts;
}

function hasElementParent(ancestors: Element[], tagName: string) {
  return ancestors.some((node) => node.type === 'element' && node.tagName === tagName);
}

function transform(node: Root | Element, ancestors: Element[]) {
  if (!Array.isArray(node.children)) return;
  const next: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === 'text') {
      const insideProtected = hasElementParent(ancestors, 'pre')
        || hasElementParent(ancestors, 'code')
        || hasElementParent(ancestors, 'a');
      next.push(...(insideProtected ? [child] : splitText(child.value)));
      continue;
    }
    if (child.type === 'element') {
      if (child.tagName === 'a' && typeof child.properties.href === 'string') {
        // Preserve validated local targets before Markdown filters non-web schemes.
        const local = localHrefPath(child.properties.href);
        if (local && (WINDOWS_DRIVE_ROOT.test(local) || /^file:\/\//i.test(child.properties.href))) child.properties.dataPath = local;
      }
      const text = child.children?.length === 1 && child.children[0].type === 'text'
        ? child.children[0].value
        : '';
      if (child.tagName === 'code' && text && !hasElementParent(ancestors, 'pre') && !hasElementParent(ancestors, 'a')) {
        const path = pathToken(text);
        if (path) {
          next.push(linkFor(path, [{ ...child, children: pathLabel(text) }]));
          continue;
        }
        // A table may put several paths in one code span. Require a complete
        // list so command arguments and code fragments stay verbatim.
        const list = text.split(/(\s*[、，,；;]\s*)/u);
        if (list.length > 1 && list.every((part, i) => i % 2 || pathToken(part) === part)) {
          list.forEach((part, i) => next.push(i % 2
            ? { type: 'text', value: part }
            : linkFor(part, [{ ...child, children: pathLabel(part) }])));
          continue;
        }
      }
      transform(child, [...ancestors, child]);
    }
    next.push(child);
  }
  if (node.type === 'root') node.children = next;
  else node.children = next.filter(child => child.type !== 'doctype');
}

export default function rehypeLocalPaths() {
  return (tree: Root) => {
    tree.children = tree.children || [];
    transform(tree, []);
  };
}
