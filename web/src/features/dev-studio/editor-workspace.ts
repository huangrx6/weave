import type { FilePreviewResult } from '../../types/file-preview-types';
import { documentDrafts, previews } from '../../shell/session/session-file.ts';
import { workspaceFileTab } from '../../shell/session/session-layout.ts';

export function studioOwner(cwd: string, scope = '') {
  return 'dev-studio:' + JSON.stringify([cwd, scope]);
}
export function documentKey(owner: string, cwd: string, path: string) {
  return JSON.stringify([owner, workspaceFileTab(cwd, path).id]);
}

const saves = new Set<(owner: string) => void>();
export function onStudioSave(listener: (owner: string) => void) {
  saves.add(listener);
  return () => { saves.delete(listener); };
}

const pending = new Map<string, Promise<void>>();
const paths = new Map<string, Set<string>>();
export function studioDirty(owner: string) {
  return [...(paths.get(owner) ?? [])];
}
export function discardDraft(owner: string, cwd: string, path: string) {
  const key = documentKey(owner, cwd, path);
  if (pending.has(key)) throw new Error('正在保存，完成后请重试');
  const list = paths.get(owner);
  list?.delete(path);
  if (!list?.size) paths.delete(owner);
  documentDrafts.delete(key);
}

export function updateDraft(owner: string, cwd: string, path: string, file: FilePreviewResult, text: string) {
  const key = documentKey(owner, cwd, path);
  const base = documentDrafts.get(key)?.base ?? file;
  if (base.text === text && !pending.has(key)) return discardDraft(owner, cwd, path);
  if (!paths.has(owner)) paths.set(owner, new Set());
  paths.get(owner)!.add(path);
  documentDrafts.set(key, { base, text });
}

type Save = (text: string, expected: string) => Promise<void>;
const mounted = new Map<string, Save>();
export function bindSave(key: string, save: Save) {
  mounted.set(key, save);
  return () => { if (mounted.get(key) === save) mounted.delete(key); };
}

export function saveDraft(owner: string, cwd: string, path: string): Promise<void> {
  const key = documentKey(owner, cwd, path);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const draft = documentDrafts.get(key);
  if (!draft) return Promise.resolve();
  const save = mounted.get(key);
  const job = Promise.resolve().then(async () => {
    if (draft.base.kind !== 'text' || draft.base.truncated || typeof draft.base.text !== 'string') {
      throw new Error('无法保存不完整的文件');
    }
    if (save) await save(draft.text, draft.base.text);
    else {
      const result = await window.piApi.writeFile({ cwd, path, text: draft.text, expectedText: draft.base.text });
      if (!result.ok) throw new Error('未能保存 ' + path);
      previews.drop(key);
    }
    pending.delete(key);
    saves.forEach(listener => listener(owner));
    const latest = documentDrafts.get(key);
    if (latest && latest.text !== draft.text) {
      // Another keystroke arrived during the write. Rebase, never discard it.
      documentDrafts.set(key, { text: latest.text, base: { ...draft.base, text: draft.text } });
      throw new Error(path + ' 保存时有新的编辑，请再次保存');
    }
    discardDraft(owner, cwd, path);
  }).finally(() => { if (pending.get(key) === job) pending.delete(key); });
  pending.set(key, job);
  return job;
}

export async function saveAllStudioDrafts(cwd: string, scope?: string): Promise<void> {
  const owner = studioOwner(cwd, scope);
  for (const path of studioDirty(owner)) await saveDraft(owner, cwd, path);
  if (studioDirty(owner).length) throw new Error('还有新的编辑未保存');
}

export type EditorTabs = { paths: string[]; active: string; preview?: string };
export function localPath(path: unknown): path is string {
  return typeof path === 'string' && Boolean(path) && !/^(?:[a-zA-Z]:|[\\/])|\0/.test(path)
    && path.split(/[\\/]/).every(part => part && part !== '.' && part !== '..');
}

export function restoreTabs(owner: string, raw: string | null): EditorTabs {
  let saved: Partial<EditorTabs> = {};
  try { saved = JSON.parse(raw || '{}') ?? {}; } catch { /* Ignore corrupt layout metadata. */ }
  const dirty = studioDirty(owner);
  const tabs = Array.isArray(saved.paths) ? saved.paths.filter(localPath).slice(0, 80) : [];
  const paths = [...new Set([...tabs, ...dirty])];
  const active = saved.active && paths.includes(saved.active) ? saved.active : paths[0] ?? '';
  const preview = saved.preview && paths.includes(saved.preview) && !dirty.includes(saved.preview) ? saved.preview : undefined;
  return { paths, active, preview };
}

export function openTab(tabs: EditorTabs, path: string, preview = false): EditorTabs {
  if (!localPath(path)) return tabs;
  if (tabs.paths.includes(path)) {
    return { ...tabs, active: path, preview: !preview && tabs.preview === path ? undefined : tabs.preview };
  }
  const paths = preview && tabs.preview ? tabs.paths.map(p => p === tabs.preview ? path : p) : [...tabs.paths, path];
  return { paths, active: path, preview: preview ? path : tabs.preview };
}

export function closeTab(tabs: EditorTabs, path: string): EditorTabs {
  const index = tabs.paths.indexOf(path);
  const paths = tabs.paths.filter(item => item !== path);
  const active = tabs.active === path ? paths[index] ?? paths[index - 1] ?? '' : tabs.active;
  return { paths, active, preview: tabs.preview === path ? undefined : tabs.preview };
}
