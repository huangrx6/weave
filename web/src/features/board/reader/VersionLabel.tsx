// Only shorten opaque identifiers for display. Keep human-authored tags intact.
export function VersionLabel({ id }: { id: string }) {
  if (!/^(?:[a-f0-9]{16,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(id)) return <>{id}</>;
  return <span title={id} aria-label={'版本 ' + id}>{id.slice(0, 8)}</span>;
}
