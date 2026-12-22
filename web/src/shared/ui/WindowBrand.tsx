export function WindowBrand({ compact = false, decorative = false }: { compact?: boolean; decorative?: boolean }) {
  return <span className="spatial-brand" data-compact={compact || undefined} role="img"
    aria-hidden={decorative || undefined} aria-label={decorative ? undefined : 'Weave'}>
    <span aria-hidden="true" className="studio-weave pi-mark">W</span>
    {!compact && <span aria-hidden="true" className="spatial-brand-tail">eave</span>}
  </span>;
}
