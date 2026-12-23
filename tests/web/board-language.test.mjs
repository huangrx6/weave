import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { storyForTurn } from '../../web/src/features/team/board-cast.ts';

const project = (prose, live = true, steps = []) => storyForTurn({ prose, steps, live, remark: '' });

// Hand-labelled, synthetic Chinese responses. Judge labels, order, units and
// evidence together: emitting any chart at all is not a successful parse.
const route = '请求从浏览器出发，经过网关，最终到达应用服务。';
const comparison = '移动端和桌面端的首屏耗时分别为 2.40 s 和 1.20 s。';
const replacement = '更正：移动端和桌面端的首屏耗时分别为 2.10 s 和 1.20 s。';
const checks = '登录校验已通过，文件上传失败，导出仍待确认。';

test('stamps retain each public verdict, including unfinished work', () => {
  const prose = '下载完成，上传进行中，登录未通过，导出待验证。';
  for (const live of [true, false]) {
    const [checks] = project(prose, live).sheet.drawings;
    assert.deepEqual(checks.nodes.map(n => [n.label, n.statusText]), [
      ['下载', '完成'], ['上传', '进行中'], ['登录', '未通过'], ['导出', '待验证'],
    ]);
  }
});

const supported = [
  // [public sentence, view, labels, values/statuses/details, optional title]
  ['传递路径：输入 → 校验 → 落库。', 'trail', ['输入', '校验', '落库'], [], '传递路径'],
  ['主要模块：搜索、推荐、收藏。', 'cluster', ['搜索', '推荐', '收藏'], [], '主要模块'],
  ['首字节 110.20 ms，完整下载 730 ms。', 'bars', ['首字节', '完整下载'], ['110.20 ms', '730 ms']],
  ['首屏耗时从 700 ms 降到 140 ms。', 'bars', ['变化前', '变化后'], ['700 ms', '140 ms'], '首屏耗时'],
  ['前端负责页面，后端负责服务。', 'cluster', ['前端', '后端'], ['页面', '服务'], '分工'],
  [route, 'trail', ['浏览器', '网关', '应用服务'], [], '请求'],
  ['日志从客户端经采集器发送到存储服务。', 'trail', ['客户端', '采集器', '存储服务'], [], '日志'],
  ['浏览器先把请求发给网关，再由网关转发给应用服务。', 'trail', ['浏览器', '网关', '应用服务'], [], '请求'],
  ['前端将表单提交给后端，后端再将表单写入数据库。', 'trail', ['前端', '后端', '数据库'], [], '表单'],
  ['消息依次经过接收、检查、分发和归档。', 'trail', ['接收', '检查', '分发', '归档'], [], '消息'],
  ['线路依次经过北京、呼和浩特以及银川。', 'trail', ['北京', '呼和浩特', '银川'], [], '线路'],
  ['预算包括机票、酒店以及餐费。', 'cluster', ['机票', '酒店', '餐费'], [], '预算'],
  ['餐厅包含和平厅、迎宾厅。', 'cluster', ['和平厅', '迎宾厅'], [], '餐厅'],
  ['午餐以及晚餐的费用分别为 16 元以及 32 元。', 'bars', ['午餐', '晚餐'], ['16 元', '32 元'], '费用'],
  [comparison, 'bars', ['移动端', '桌面端'], ['2.40 s', '1.20 s'], '首屏耗时'],
  ['首页、详情页和搜索页的命中率分别是 99.5%、81% 和 90%。', 'bars', ['首页', '详情页', '搜索页'], ['99.5%', '81%', '90%'], '命中率'],
  ['本次实测，冷启动耗时为 720 毫秒，热启动耗时为 95 毫秒。', 'bars', ['冷启动耗时', '热启动耗时'], ['720 毫秒', '95 毫秒']],
  ['旧版用了 3.50 秒，新版只用了 1.2 秒。', 'bars', ['旧版', '新版'], ['3.50 秒', '1.2 秒']],
  ['打包时间由 16 分钟缩短至 9 分钟。', 'bars', ['变化前', '变化后'], ['16 分钟', '9 分钟'], '打包时间'],
  ['成功率从 96.00% 提升到 99.20%。', 'bars', ['变化前', '变化后'], ['96.00%', '99.20%'], '成功率'],
  [checks, 'cluster', ['登录校验', '文件上传', '导出'], ['passed', 'failed', 'pending']],
  ['新增用例通过，历史回归未通过。', 'cluster', ['新增用例', '历史回归'], ['passed', 'failed']],
  ['采购已完成，运输进行中，验收待确认。', 'cluster', ['采购', '运输', '验收'], ['completed', 'running', 'pending']],
];
const abstain = [
  '请求从浏览器出发，可能经过网关，最终到达应用服务。',
  '请求从浏览器出发，经过网关，最终没到达应用服务。',
  '请求从浏览器出发，经过网关，最终到达应用服务吗？',
  '浏览器先把请求发给网关，再由代理转发给应用服务。',
  '前端将表单提交给后端，后端再将日志写入数据库。',
  '日志经过采集器和存储服务。', // no ordering stated
  '消息依次经过接收、检查或归档。',
  '移动端和桌面端的首屏耗时分别为 2.4 s 和 800 ms。',
  '移动端和桌面端的首屏耗时分别为 2.4 和 1.2 s。',
  '首页、详情页和搜索页的命中率分别是 99.5%、81%。',
  '打包时间由 9 分钟缩短至 16 分钟。',
  '首屏耗时从 700 ms 降低了 140 ms。',
  '旧版用了约 3 秒，新版用了 2 秒。',
  '希望登录校验通过，文件上传通过。',
  '并非登录校验通过，文件上传失败。',
  '如果登录校验通过，文件上传失败。',
  '假定登录通过，文件上传失败。',
  '登录差点通过，上传失败。',
  '登录差一点就通过，上传失败。',
  '登录险些失败，上传通过。',
  '登录已部分通过，上传勉强通过。',
  '付款快完成，发货待确认。',
  '若首屏为 1 秒，二屏为 2 秒。',
  '08:30 若出发，09:00 到站。',
  '文件从今天到明天。',
  '日志从上午到下午。',
  '数据从去年到今年。',
  '数据从 2024 到 2025。',
  '数据从一月到三月。',
  '## 待办\n\n' + checks,
  '计划如下：\n' + comparison,
  '## 示例\n\n' + route,
  '## 预期结果\n\n' + checks,
  '~~~txt\n' + route + '\n~~~',
];

for (const live of [true, false]) {
  test(`Chinese clauses preserve public evidence in ${live ? 'live' : 'settled'} text`, t => {
    const bad = [];
    for (const [text, view, labels, details, title] of supported) {
      const { drawings } = project(text, live).sheet;
      const actual = drawings.map(s => [s.view, s.nodes.map(n => n.label),
        s.nodes.map(n => n.value ?? n.status ?? n.detail).filter(Boolean), title && s.title, s.beat?.quote]);
      if (!isDeepStrictEqual(actual, [[view, labels, details, title, text]])) bad.push({ text, actual });
    }
    const overdrawn = abstain.filter(text => project(text, live).sheet.drawings.length);
    t.diagnostic(`${live ? 'live' : 'answer'}: exact ${supported.length - bad.length}/${supported.length}, abstained ${abstain.length - overdrawn.length}/${abstain.length}`);
    assert.deepEqual({ bad, overdrawn }, { bad: [], overdrawn: [] });
  });
}

test('streaming prefixes wait for evidence, then replace only the corrected fact in place', () => {
  for (const line of [route, comparison, checks]) {
    for (let i = 1; i < line.length; i++) {
      assert.deepEqual(project(line.slice(0, i)).sheet.drawings, []);
    }
  }
  const first = '🙂 已收到。' + route + comparison + checks;
  const old = project(first).sheet.drawings;
  for (const live of [true, false]) {
    const source = first + replacement;
    const next = project(source, live).sheet.drawings;
    assert.deepEqual(next.map(d => d.key), old.map(d => d.key));
    assert.deepEqual(next.map(d => d.beat.quote), [route, replacement, checks]);
    for (const { beat } of next) assert.equal(source.slice(beat.start, beat.end), beat.quote);
    assert.doesNotMatch(JSON.stringify(next), /2\.40/);
  }
});

test('a correction can reach past unrelated observations and tool activity', () => {
  const retract = '更正：移动端数据尚未确认。';
  const source = comparison + route;
  const steps = [{ kind: 'text', id: 't', text: source },
    { kind: 'tool', name: 'read', status: 'failed', output: 'PRIVATE' }];
  const live = project(retract, true, steps).sheet;
  assert.deepEqual(live.drawings.map(d => d.beat.quote), [route]);
  assert.doesNotMatch(JSON.stringify(live), /PRIVATE|2\.40/);
  assert.equal(live.activity.at(-1).status, 'failed');
  assert.deepEqual(project(replacement, true, steps).sheet.drawings.map(d => d.beat.quote), [replacement, route]);
  assert.deepEqual(project(source + retract, false).sheet.drawings.map(d => d.beat.quote), [route]);
});

test('headings supply scope, and real evidence survives the switch to a completed answer', () => {
  for (const live of [true, false]) {
    const cases = [
      ['## 示例\n\n' + route + comparison + '\n\n## 实测\n\n' + checks, [checks]],
      ['计划如下：\n' + route + '\n' + comparison + '\n\n' + checks, [checks]],
      ['## 路径\n\n' + route + '\n\n## 实测\n\n' + comparison, [route, comparison]],
    ];
    for (const [source, expected] of cases) {
      assert.deepEqual(project(source, live).sheet.drawings.map(d => d.beat?.quote), expected);
    }
  }
});

test('ambiguous ranges and inconsistent changes cannot fall through to route or list shapes', () => {
  for (const line of ['首屏耗时从 700 ms 升到 140 ms。', '周报从周一到周五。', '消息经过压缩、解密和存储。',
    '活动从今天到周末。', '文件从数据库取到数据。', '导出大概率失败，导入已经通过。']) {
    assert.deepEqual(project(line).sheet.drawings, []);
  }
});

test('times, parts and changes retain their distinct semantics in live and final diagrams', () => {
  const text = '08:10 乘高铁，10:20 到达酒店，12:00 午餐，14:30 徒步。'
    + '课程由阅读、实验和音乐组成。成功率从 91.30% 提高到 98.50%。';
  for (const live of [true, false]) {
    const [timeline, parts, change] = project(text, live).sheet.drawings;
    assert.deepEqual(timeline.nodes.map(n => [n.time, n.icon]), [
      ['08:10', 'train'], ['10:20', 'house'], ['12:00', 'cup'], ['14:30', 'hill'],
    ]);
    assert.equal(parts.composition, true);
    assert.equal(parts.title, '课程');
    assert.deepEqual(parts.nodes.map(n => n.icon), ['book', 'flask', 'music']);
    assert.deepEqual(change.change, { direction: 'up', delta: '7.20 个百分点' });
    const updated = project(text + '更正：成功率从 91.30% 降到 80.00%。', live).sheet.drawings;
    assert.equal(updated.length, 3);
    assert.deepEqual(updated[2].change, { direction: 'down', delta: '11.30 个百分点' });
    for (const s of ['08:00 发车，07:50 到站。', '09:00 登机，30:20 抵达。', '08:00 开会，09:20 可能结束。',
      '课程包括阅读、音乐或实验。', '示例：课程包含阅读、绘画。', '预算从 200 元降到了 100 元。',
      '课程由阅读、阅读组成。', '预计 08:00 开会，09:00 结束。']) {
      assert.equal(project(s, live).sheet.drawings.length, 0, s);
    }
  }
});

test('adjacent qualifications remain verbatim on paper and in spoken text, even with a Markdown table', () => {
  const limit = '仅在无线网络下实测。';
  const second = '尚未覆盖移动网络。';
  const text = route + comparison + limit + second + '\n\n|设备|样本|\n|---|---|\n|手机|20 个|\n|电脑|30 个|';
  for (const live of [true, false]) {
    const { drawings } = project(text, live).sheet;
    assert.deepEqual(drawings.slice(0, 2).map(s => s.beat.quote), [route, comparison]);
    assert.deepEqual(drawings[1].limits.map(l => text.slice(l.start, l.end)), [limit, second]);
    assert.ok(drawings[1].say.endsWith(second));
    if (!live) assert.deepEqual(drawings.at(-1).nodes.map(n => n.value), ['20 个', '30 个']);
    for (const gap of ['\n\n', '\n`code`\n', '另一条消息。']) {
      assert.equal(project(route + gap + limit, live).sheet.drawings[0].limits, undefined);
    }
  }
});
