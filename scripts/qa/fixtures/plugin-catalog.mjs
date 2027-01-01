import { readFile } from 'node:fs/promises';

const samples = [
  ['task-board', '任务看板', '跟踪项目进度，按日期和优先级整理任务。', 'task-board-reporting'],
  ['notes-library', '知识库', '在所有工作区中搜索、编辑和整理本地笔记。', 'para-notes'],
  ['excalidraw', 'Excalidraw', '绘制流程图、架构图和时序图，保存为可编辑的白板。', 'diagram-authoring'],
  ['ppt-studio', 'PPT 工坊', '从大纲开始，逐页制作演示文稿并导出 PowerPoint。', 'ppt-studio'],
  ['keep-awake', '防止电脑休眠', '在 AI 执行长任务时保持电脑唤醒。'],
];
// Official artwork is optional. A standalone checkout exercises the fallback covers instead.
async function asset(relative, type) {
  const data = await readFile(new URL('../../../../weave-plugins/' + relative, import.meta.url)).catch(() => null);
  return data ? 'data:image/' + type + ';base64,' + data.toString('base64') : undefined;
}
export const catalog = await Promise.all(samples.map(async ([key, name, description, skill]) => {
  const media = async kind => {
    const file = theme => asset('previews/' + key + '-' + kind + '-' + theme + '.webp', 'webp');
    const dark = await file('dark'), light = await file('light');
    return dark && light ? { dark, light } : undefined;
  };
  return {
    id: 'studio.' + key, name, summary: description, description: key === 'task-board'
      ? '在今天、看板和列表之间切换。按项目、到期日或优先级筛选任务，批量更新进度，并在会话中整理周报。' : description, publisher: 'Weave',
    category: skill ? 'productivity' : 'utilities', sourceId: 'official', sourceName: '官方精选',
    media: { art: await media('cover'), image: await media('preview'), example: key === 'task-board' ? '把本周要做的事按优先级整理到看板，标出周五前到期的任务。' : '' },
    iconDataUrl: await asset('packages/' + key + '/assets/icon.png', 'png'),
    provides: { mcp: 0, skills: skill ? 1 : 0, cli: 0, extension: true, skillNames: skill ? [skill] : [] },
    versions: [{ version: '1.2.0' }], latestVersion: '1.2.0', keywords: [],
  };
}));
