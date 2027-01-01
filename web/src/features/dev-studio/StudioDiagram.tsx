/** Compact project mark for the quick-open header. */
export function StudioDiagram() {
  return <svg className="dev-diagram" width="44" height="44" viewBox="0 0 44 44" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <path d="m3 28 19 11 19-11" opacity=".45" />
    <path d="m3 22 19 11 19-11" opacity=".75" />
    <path d="M3 16 22 5l19 11-19 11z" fill="var(--accent-soft)" stroke="var(--control-accent)" />
    <path d="m18 13-4 3 4 3m8-6 4 3-4 3m-3-7-2 8" stroke="var(--control-accent)" />
  </svg>;
}
