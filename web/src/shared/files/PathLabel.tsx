import '../styles/path-label.css';

/** Keep the last path components visible. Preserve the full value for copying and hover. */
export function PathLabel({ path, className = '' }: { path: string; className?: string }) {
  return <code className={`studio-path ${className}`.trim()} title={path}>
    <bdi dir="ltr">{path}</bdi>
  </code>;
}

/** Keep the extension visible when a long file name has to be shortened. */
export function FileName({ name, className = '', keepTail = false }: { name: string; className?: string; keepTail?: boolean }) {
  const dot = name.lastIndexOf('.');
  const hasExtension = dot > Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1;
  // Split by code point so a surrogate pair cannot straddle the ellipsis.
  const chars = Array.from(name);
  if (keepTail && chars.length > 18) {
    // A fixed 12-character tail can truncate even when the whole name fits.
    const tailLength = Math.min(12, Math.floor(chars.length / 3));
    return <span className={`studio-filename keep-tail ${className}`.trim()}>
      <span>{chars.slice(0, -tailLength).join('')}</span><span><bdi dir="ltr">{chars.slice(-tailLength).join('')}</bdi></span>
    </span>;
  }
  return <span className={`studio-filename ${className}`.trim()}>
    <span>{hasExtension ? name.slice(0, dot) : name}</span>
    {hasExtension && <span>{name.slice(dot)}</span>}
  </span>;
}
