/** Convert a Markdown report snippet into a clean single-line plain-text preview. */
export function stripMarkdownPreview(raw: string | null | undefined, maxLen = 140): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/gm, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|\*|~~)/g, '')
    .replace(/\|/g, ' · ')
    .replace(/\s+/g, ' ')
    .replace(/(?:·\s*){2,}/g, '· ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trimEnd()}…` : cleaned;
}
