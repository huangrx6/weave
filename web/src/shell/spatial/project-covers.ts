import { useMemo, useState } from 'react';
import type { PiWorkspace } from '../layout/app-types';
import { projectCoverCatalog } from './project-cover-catalog';

const sources = import.meta.glob<string>('./assets/covers/*.webp', { eager: true, import: 'default' });
export const projectCoverGroups = projectCoverCatalog.map(({ name, themes }, group) => ({
  name,
  themes: themes.map(({ title, covers }, theme) => ({
    title,
    choices: Object.entries(covers).map(([id, label]) => ({
      id, label, group, theme, src: sources['./assets/covers/' + id + '.webp'],
    })),
  })),
}));

export const projectArtwork = projectCoverGroups.flatMap(group => group.themes.flatMap(theme => theme.choices));

export type ProjectCover = typeof projectArtwork[number];

const key = (cwd: string) => 'studio.gallery.cover:' + cwd;

function savedCover(cwd: string) {
  try {
    const id = localStorage.getItem(key(cwd));
    return projectArtwork.find(art => art.id === id);
  } catch { return undefined; }
}

export function forgetProjectCover(cwd: string) {
  try { localStorage.removeItem(key(cwd)); } catch { /* Storage may be unavailable. */ }
}

export function useProjectCovers(workspaces: PiWorkspace[]) {
  const [revision, setRevision] = useState(0);
  const covers = useMemo(() => {
    const result = new Map<string, ProjectCover>();
    for (const { cwd } of workspaces) {
      const cover = savedCover(cwd);
      if (cover) result.set(cwd, cover);
    }
    return result;
  }, [workspaces, revision]);

  function saveCover(cwd: string, cover?: ProjectCover) {
    if (cover) localStorage.setItem(key(cwd), cover.id);
    else localStorage.removeItem(key(cwd));
    setRevision(value => value + 1);
  }

  return { covers, saveCover };
}
