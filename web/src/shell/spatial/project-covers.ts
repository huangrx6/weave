import { useMemo, useState } from 'react';
import type { PiWorkspace } from '../layout/app-types';

const labels: Record<string, string> = {
  arcade: '游戏机', balloon: '热气球', biplane: '双翼飞机', bonsai: '盆景', cablecar: '缆车', camera: '相机',
  chess: '国际象棋', cinema: '电影', compass: '指南针', crane: '纸鹤', factory: '工厂', ferry: '渡轮',
  greenhouse: '温室', lab: '实验室', lighthouse: '灯塔', mill: '水车', mountains: '群山', museum: '博物馆',
  observatory: '天文台', pagoda: '宝塔', paint: '绘画', pavilion: '现代住宅', record: '唱片机', robot: '机器人',
  rocket: '火箭', rover: '探测车', sailboat: '帆船', sewing: '缝纫机', stadium: '体育场', submarine: '潜艇',
  synth: '合成器', tent: '帐篷', train: '列车', treehouse: '树屋', typewriter: '打字机', windmill: '风车',
};

export const projectArtwork = Object.entries(import.meta.glob<string>('./assets/covers/*.webp', {
  eager: true, import: 'default',
})).map(([path, src]) => {
  const id = path.slice(path.lastIndexOf('/') + 1, -'.webp'.length);
  return { id, src, label: labels[id] ?? id };
});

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
    const recent: number[] = [];
    // Keep legacy automatic assignments independent of explicit choices and view filters.
    for (const ws of workspaces) {
      let hash = 0;
      for (const letter of ws.name) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
      let index = hash % projectArtwork.length;
      while (recent.includes(index)) index = (index + 1) % projectArtwork.length;
      recent.push(index);
      if (recent.length === projectArtwork.length) recent.shift();
      result.set(ws.cwd, savedCover(ws.cwd) ?? projectArtwork[index]);
    }
    return result;
  }, [workspaces, revision]);

  function saveCover(cwd: string, cover: ProjectCover) {
    if (!covers.has(cwd) && savedCover(cwd)) return;
    localStorage.setItem(key(cwd), cover.id);
    setRevision(value => value + 1);
  }

  return { covers, saveCover };
}
