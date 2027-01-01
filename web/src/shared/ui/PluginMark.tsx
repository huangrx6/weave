import { BookOpen, Columns3, Images, MonitorPlay, PenLine, Coffee, type LucideIcon } from 'lucide-react';
import { PackageIcon } from './PackageIcon';

export const pluginGlyphs: ReadonlyMap<string, LucideIcon> = new Map([
  ['studio.task-board', Columns3],
  ['studio.notes-library', BookOpen],
  ['studio.asset-library', Images],
  ['studio.ppt-studio', MonitorPlay],
  ['studio.excalidraw', PenLine],
  ['studio.keep-awake', Coffee],
]);

// Panels use "scope:manifestId/contributionId". Keep the menu and the resulting tab identical.
export function pluginPanelGlyph(id: string) {
  const manifestId = id.split('/', 1)[0].split(':').at(-1);
  return manifestId ? pluginGlyphs.get(manifestId) : undefined;
}

export function pluginPanelIcon(id: string, iconUrl: string | undefined, fallback: LucideIcon) {
  const glyph = pluginPanelGlyph(id);
  return { icon: glyph || fallback, iconUrl: glyph ? undefined : iconUrl };
}

export function PluginMark({ id, icon, name }: { id?: string; icon?: string; name?: string }) {
  const Glyph = id && pluginGlyphs.get(id);
  return Glyph ? <Glyph aria-hidden="true" strokeWidth={1.65} /> : <PackageIcon source={icon} name={name} />;
}
