import type { ExtensionUiItem } from '../../types/extension-types';

export const controlGroups = [
  { kind: 'tool', title: '内置工具' },
  { kind: 'app', title: '应用' },
  { kind: 'service', title: '服务' },
] as const;

export type ControlEntry = {
  kind: typeof controlGroups[number]['kind'];
  id: string;
  title: string;
  keywords: string[];
  panel?: ExtensionUiItem;
};

export function controlCatalog(items: ExtensionUiItem[], enabled: boolean): ControlEntry[] {
  const entries: ControlEntry[] = [];
  if (enabled) entries.push(
    { kind: 'tool', id: 'terminal', title: '终端', keywords: ['terminal', 'shell', '命令行'] },
    { kind: 'tool', id: 'browser', title: '浏览器', keywords: ['browser', '网页', '预览'] },
  );
  for (const panel of items) {
    if (panel.view?.scope !== 'global') continue;
    const inline = panel.view.controlCenter === 'inline' ||
      (panel.slot === 'session.detail' && panel.extensionId === 'user:studio.keep-awake');
    if (!inline && panel.slot !== 'tool.view') continue;
    entries.push({ id: panel.id, title: panel.title, panel, kind: inline ? 'service' : 'app', keywords: [panel.extensionName, panel.extensionId] });
  }
  entries.push({ id: 'services', title: '本机服务', kind: 'service', keywords: ['端口', '运行服务', 'localhost', 'port'] });
  return entries;
}

export function openControlCenter(id = '') {
  window.dispatchEvent(new CustomEvent('weave:control-center', { detail: id }));
}

// Only full-page tool views belong in a conversation. Inline controls and
// contextual details require the host that supplies their actions and context.
export function workbenchCatalog(items: ExtensionUiItem[], sessionId?: string) {
  const entries = new Map<string, ExtensionUiItem>();
  for (const item of items) {
    if (item.slot !== 'tool.view' || item.view?.controlCenter === 'inline') continue;
    if (item.view?.scope === 'session' && !sessionId) continue;
    if (!entries.has(item.id)) entries.set(item.id, item);
  }
  return [...entries.values()];
}

export function workbenchUrl(input: string) {
  const value = input.trim();
  if (!value || /\s/.test(value)) return;
  const explicit = /^https?:\/\//i.test(value);
  const local = /^(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/?#]|$)/i.test(value);
  if (!explicit && !local && !/^[\w-]+(?:\.[\w-]+)+(?=[:/?#]|$)/.test(value)) return;
  try {
    const url = new URL(explicit ? value : (local ? 'http://' : 'https://') + value);
    if (!url.username && !url.password) return url.href;
  } catch { /* Still typing. */ }
}
