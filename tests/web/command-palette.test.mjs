import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCommandPaletteItems,
  commandPaletteRows,
  filterCommandPaletteItems,
  splitMatchSegments,
} from '../../web/src/shell/spatial/command-palette.ts';

function sampleItems(route = { level: 'desktop' }) {
  const opened = [];
  const workspaces = [
    { cwd: '/work/alpha', name: 'alpha' },
    { cwd: '/work/beta', name: 'beta' },
    { cwd: '/other/alpha', name: 'alpha' },
  ];
  const threads = [
    { id: 'b1', workspace: '/work/alpha', seqNo: 12, title: '重构认证中间件', displayState: 'needs_you', internalSubstate: 'awaiting_plan', updatedAt: 300, branchName: 'feat/auth' },
    { id: 'b2', workspace: '/work/beta', seqNo: 7, title: '排查支付超时', displayState: 'running', internalSubstate: 'working', updatedAt: 200 },
    { id: 'b3', workspace: '/work/alpha', seqNo: 3, title: '历史归档任务', displayState: 'settled', internalSubstate: 'archived', updatedAt: 100 },
    { id: 'b4', workspace: '/work/alpha', seqNo: 13, title: '认证子任务', parentThreadId: 'b1', displayState: 'running', internalSubstate: 'working', updatedAt: 350 },
  ];

  const items = buildCommandPaletteItems({
    route,
    workspaces,
    threads,
    substateLabels: { awaiting_plan: '待确认计划', working: '执行中', archived: '已归档' },
    recentBoardId: 'b2',
    globalActions: [
      { id: 'action:add', group: '快捷操作', title: '添加项目', featured: true, iconKey: 'add-project', keywords: ['add', 'project'], select: () => opened.push('add') },
      { id: 'action:theme-dark', group: '外观切换', title: '外观：深色模式', featured: false, iconKey: 'theme-dark', keywords: ['dark', 'theme', '深色'], select: () => opened.push('dark') },
    ],
    spaceEntries: [
      { id: 'space:desktop', group: '工作台空间', title: '项目空间', featured: true, iconKey: 'projects-all', keywords: ['desktop', 'home'], select: () => opened.push('desktop') },
    ],
    capabilities: [
      { tab: 'plugins', pageId: 'mcp', groupLabel: '能力扩展', label: 'MCP工具', description: '连接外部工具服务', iconKey: 'studio:mcp', keywords: ['mcp', 'tools'], select: () => opened.push('mcp') },
      { tab: 'hosts', pageId: 'tunnels', groupLabel: '远程主机', label: '端口映射', description: '在本机访问远程服务', iconKey: 'studio:ports', keywords: ['port', 'tunnel'], select: () => opened.push('tunnels') },
    ],
    scratchDrafts: [
      { id: 'd1', title: '接口性能草稿', select: () => opened.push('draft:d1') },
    ],
    settings: [
      { id: 'network', group: '系统与数据', label: '网络代理', description: '设置代理服务器', keywords: ['proxy', 'HTTP', 'SOCKS'], select: () => opened.push('settings:network') },
      { id: 'models', group: '模型与用量', label: '模型配置', description: '连接模型供应商', keywords: ['API', 'OpenAI', 'Gemini', '价格'], select: () => opened.push('settings:models') },
    ],
    onOpenBoard: (cwd, id) => opened.push(`board:${cwd}:${id}`),
    onOpenProject: cwd => opened.push(`project:${cwd}`),
  });

  return { items, opened };
}

test('交付执行记录仅出现在搜索结果，打开时保留原执行线程标识', () => {
  const opened = [];
  const root = { id: 'run', workspace: '/project', title: '时长实现', displayState: 'running', deliveryOrigin: { roomId: 'room', batchId: 'b' } };
  const items = buildCommandPaletteItems({
    route: { level: 'desktop' }, workspaces: [{ cwd: '/project', name: 'Project' }],
    threads: [root, { ...root, id: 'worker', title: '时长检查', parentThreadId: 'run' }],
    onOpenBoard: (cwd, id) => opened.push([cwd, id]), onOpenProject: () => {},
  });
  assert.deepEqual(filterCommandPaletteItems(items, '', 'boards'), []);
  const found = filterCommandPaletteItems(items, '时长检查');
  assert.equal(found[0].group, '交付记录');
  found[0].select();
  assert.deepEqual(opened, [['/project', 'worker']]);
});

test('default all-scope palette shows curated overview without flooding settings or child boards', () => {
  const { items } = sampleItems();
  const curated = filterCommandPaletteItems(items, '', 'all');
  const ids = curated.map(item => item.id);

  assert.equal(ids[0], 'board:b2');
  assert.equal(filterCommandPaletteItems(items, '排查支付超时').length, 1);
  assert.ok(ids.includes('action:add'));
  assert.ok(ids.includes('board:b1'));
  assert.ok(ids.includes('board:b2'));
  assert.ok(ids.includes('project:/work/alpha'));
  assert.equal(ids.includes('space:desktop'), false);

  // Settled boards, child boards, non-featured actions and settings stay out of empty default overview.
  assert.equal(ids.includes('board:b3'), false);
  assert.equal(ids.includes('board:b4'), false);
  assert.equal(ids.includes('action:theme-dark'), false);
  assert.equal(ids.includes('settings:network'), false);
});

test('project suggestions put local work before a recent board in a different workspace', () => {
  const { items } = sampleItems({ level: 'project', cwd: '/work/alpha' });
  const ids = filterCommandPaletteItems(items, '').map(item => item.id);
  assert.deepEqual(ids.slice(0, 2), ['board:b1', 'board:b2']);
  assert.equal(ids.includes('project:/work/alpha'), false);
  assert.ok(filterCommandPaletteItems(items, 'alpha').some(item => item.id === 'project:/work/alpha'));
});

test('global search matches settings keywords, capabilities, drafts, board numbers and child boards with relevance order', () => {
  const { items, opened } = sampleItems();

  const proxyHits = filterCommandPaletteItems(items, 'proxy', 'all');
  assert.equal(proxyHits[0]?.id, 'settings:network');
  proxyHits[0].select();
  assert.deepEqual(opened, ['settings:network']);

  const mcpHits = filterCommandPaletteItems(items, 'mcp', 'all');
  assert.equal(mcpHits[0]?.id, 'cap:plugins:mcp');

  const draftHits = filterCommandPaletteItems(items, '性能 草稿', 'all');
  assert.equal(draftHits[0]?.id, 'scratch:d1');

  const boardNumberHits = filterCommandPaletteItems(items, '#12', 'all');
  assert.equal(boardNumberHits[0]?.id, 'board:b1');

  // Child boards become discoverable when searching.
  const childHits = filterCommandPaletteItems(items, '认证子任务', 'all');
  assert.equal(childHits[0]?.id, 'board:b4');

  // Theme dark action is searchable even though not featured in empty overview.
  const darkHits = filterCommandPaletteItems(items, 'dark theme', 'all');
  assert.equal(darkHits[0]?.id, 'action:theme-dark');
});

test('categories keep all their items, including child boards only while searching', () => {
  const { items } = sampleItems();
  assert.equal(filterCommandPaletteItems(items, '', 'boards').length, 3);
  assert.equal(filterCommandPaletteItems(items, '', 'projects').length, 3);
  assert.equal(filterCommandPaletteItems(items, '', 'spaces').length, 4);
  assert.deepEqual(filterCommandPaletteItems(items, '', 'settings').map(i => i.id), ['settings:network', 'settings:models']);
  assert.equal(filterCommandPaletteItems(items, '认证', 'boards').length, 2);
  assert.equal(filterCommandPaletteItems(items, '认证', 'settings').length, 0);
});

test('the feature directory groups every available command without project, thread or draft records', () => {
  const { items, opened } = sampleItems();
  const extra = { ...items[0], id: 'control:example', title: '新工具', current: true };
  const source = [...items, extra];
  const directory = commandPaletteRows(source, '', 'features');
  assert.deepEqual(directory.map(row => row.id), [
    'cap:plugins:mcp', 'cap:hosts:tunnels', 'action:add', 'control:example', 'action:theme-dark',
    'space:desktop', 'settings:network', 'settings:models',
  ]);
  assert.deepEqual(commandPaletteRows(source, 'alpha', 'features'), []);
  assert.deepEqual(commandPaletteRows(source, '接口性能草稿', 'features'), []);
  assert.equal(commandPaletteRows(source, '接口性能草稿', 'all')[0].id, 'scratch:d1');
  assert.equal(commandPaletteRows(source, '访问远程服务', 'features')[0].title, '端口映射');
  const [model] = commandPaletteRows(source, '供应商', 'features');
  assert.equal(model.subtitle, '连接模型供应商');
  assert.deepEqual(opened, []);
  model.select();
  assert.deepEqual(opened, ['settings:models']);
});

test('empty overview caps work at four and actions at three without hiding search hits', () => {
  const { items } = sampleItems();
  const many = Array.from({ length: 20 }, (_, i) => ({
    ...items[0], id: 'extra:' + i, title: '额外操作' + i, current: i === 0,
  }));
  const input = [...many, ...items];
  const overview = filterCommandPaletteItems(input, '');
  assert.equal(overview.length, 7);
  assert.equal(overview.filter(item => item.scope === 'actions').length, 3);
  assert.ok(!overview.some(item => item.current));
  assert.equal(filterCommandPaletteItems(input, '额外操作').length, 20);
});

test('exact board numbers and recent boards keep priority without duplicate actions', () => {
  const { items } = sampleItems();
  const input = [{ ...items[0], title: '#12', id: 'other' }, ...items];
  assert.equal(filterCommandPaletteItems(input, '#12')[0].id, 'board:b1');
  assert.equal(filterCommandPaletteItems(input, '最近')[0].id, 'board:b2');
});

test('splitMatchSegments merges adjacent/overlapping query tokens cleanly for highlighting', () => {
  assert.deepEqual(splitMatchSegments('网络代理配置', '代理 网络'), [
    { text: '网络代理', match: true },
    { text: '配置', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('网络与代理配置', '代理 网络'), [
    { text: '网络', match: true },
    { text: '与', match: false },
    { text: '代理', match: true },
    { text: '配置', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('MCP工具', 'mcp'), [
    { text: 'MCP', match: true },
    { text: '工具', match: false },
  ]);
  assert.deepEqual(splitMatchSegments('项目空间', ''), [
    { text: '项目空间', match: false },
  ]);
});

test('overview reserves one assistant and a single theme row while preserving real work and keyboard commands', () => {
  const { items, opened } = sampleItems();
  const base = items[0];
  const ask = { ...base, id: 'scratch', title: '新建临时对话', ask: text => opened.push(text) };
  const dark = { ...items[1], themeLabel: '深色' };
  const light = { ...dark, id: 'light', title: '切换到浅色模式', themeLabel: '浅色', current: true };
  const source = [ask, dark, light, ...items.filter(item => item !== items[1])];
  const rows = commandPaletteRows(source, '', 'all');
  assert.equal(rows[0].title, '问问 Weave');
  assert.equal(rows.filter(item => item.ask).length, 1);
  assert.equal(rows.length, 7);
  assert.equal(rows.filter(item => item.scope === 'boards')[0].id, 'board:b2');
  assert.equal(rows.at(-1).openThemes, true);
  assert.equal(rows.at(-1).badge, '浅色');
  assert.deepEqual(commandPaletteRows(source, '', 'all', 'themes').map(item => item.title), ['深色', '浅色']);
  commandPaletteRows(source, '深色', 'all')[0].select();
  assert.deepEqual(opened, ['dark']);
});

test('an unmatched global query needs explicit activation to draft, and never replaces scoped empty states', () => {
  const { items, opened } = sampleItems();
  const source = [...items, { ...items[0], id: 'scratch', ask: text => opened.push(text) }];
  const query = '  为什么树叶会变黄？  ';
  assert.deepEqual(commandPaletteRows(source, query, 'settings'), []);
  assert.deepEqual(commandPaletteRows(source, query, 'features'), []);
  assert.deepEqual(commandPaletteRows(source, query, 'all', 'themes'), []);
  assert.equal(commandPaletteRows(source, '#12', 'all')[0].id, 'board:b1');
  const rows = commandPaletteRows(source, query, 'all');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subtitle, query.trim());
  assert.deepEqual(opened, []);
  rows[0].select();
  assert.deepEqual(opened, [query.trim()]);
});
