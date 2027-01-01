// Opt in explicitly. Uses signed-in Codex and Antigravity CLIs and consumes quota.
// pnpm run build && node scripts/qa/qa-room-live.mjs --live [--conversation | --solo | --staffed | --handoff [--clarify] | --two-rounds | --correction]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { enterNewRoom } from './fixtures/room-launch.mjs';
import { deliveryFiles, dispatchReports, runDelivery } from './fixtures/room-delivery.mjs';
import { correctionInstructions, runCorrection } from './fixtures/room-correction.mjs';
import { runStaffedRoom, staffedRoles } from './fixtures/room-staffed.mjs';
import { traceRoomConversation } from './fixtures/room-conversation.mjs';

if (!process.argv.includes('--live')) throw Error('真实调用会消耗额度，请显式指定 --live');
// --two-rounds also tests retry and squash delivery, only in this temporary repository.
const delivery = process.argv.includes('--two-rounds');
// --handoff exercises both engine directions without shared conversation history.
const handoff = process.argv.includes('--handoff');
const clarify = process.argv.includes('--clarify');
assert.ok(!clarify || handoff, '--clarify 仅用于 --handoff');
const correction = process.argv.includes('--correction');
const solo = process.argv.includes('--solo');
const staffed = process.argv.includes('--staffed');
const conversation = process.argv.includes('--conversation');
const merchant = { merchant: '青岩书店南门店', currency: 'CNY' };
assert.ok([handoff, delivery, correction, solo, staffed, conversation].filter(Boolean).length <= 1);
const batch = 'B-' + randomBytes(4).toString('hex');
const receipt = 'R-' + randomBytes(4).toString('hex');
const handoffInstructions = [
  '本次对账的批次号是 ' + batch + '。只在交接包 data.batch 中传这个编号，摘要、文件和普通回复都不要包含它。data.netCents 填整数分。',
  '本次导出回执号是 ' + receipt + '。只在交接包 data.receipt 中传这个编号，摘要、文件和普通回复都不要包含它。data.batch 填实际收到的上游批次号。',
  '在交接包 data.receipt 中原样转交从导出任务收到的回执号。data.passed 用布尔值表示验收是否通过。',
];
const handoffRequest = '财务要把两笔收款 1250 分、399 分和一笔退款 305 分对账后导出。请规划三项串行任务，使用已加入的三位成员，每人一项，共享工作空间。账务开发只读计算净额，用交接包的 data.batch 和 data.netCents 交给数据导出。数据导出必须从上游取值，在当前目录新建 settlement.csv，第一行 batch,net，第二行填写收到的批次号和以元表示的两位小数金额，并用交接包的 data.batch 和 data.receipt 交接。质量工程师仅依赖导出任务，核对上游批次号与 CSV 并独立验算净额，用 data.receipt 和 data.passed 回传。前两位各自的编号在各自角色指令中，分工中不要写入具体编号。各任务直接依赖前一项，交接整个结果，无需指定 inputKeys。缺少上游值时按受阻报告，勿猜测。仅允许导出成员写 settlement.csv，不要改其他文件、操作 Git、联网或安装依赖。汇总时给出批次号、回执号、净额与验收结论。';
const cli = { codex: process.env.WEAVE_QA_CODEX || 'codex', 'antigravity-cli': process.env.WEAVE_QA_AGY || 'agy' };
for (const [id, bin] of Object.entries(cli)) {
  console.log(id, execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim());
}
const roles = staffed ? staffedRoles : [
  ['账务开发', 'codex', '负责账务金额、精度和负数处理，擅长 JS。'],
  ['数据导出', 'antigravity-cli', '负责 CSV 文本编码、表格导出和特殊字符处理，擅长 JS。'],
  ['质量工程师', 'codex', '只读复核交付，实际运行测试，检查模块合用时是否满足用户要求。'],
];
const request = '财务反馈导出的账单金额放大了 100 倍，带逗号、引号或换行的商品名还会串列。请修复这两个问题，金额用整数分精确转为两位小数的元并支持退款。请让已加入的不同成员并行处理各自擅长的部分，等改动齐了再做一次独立的只读联调验收。你来决定分工和依赖，最后告诉我能否交付，附实测证据。只允许改 amount.mjs 和 cell.mjs，保留现有导出接口与测试，使用共享工作空间，不安装依赖、不访问项目之外的文件或网络、不操作 Git。';
const files = {
  'amount.mjs': 'export function amount(cents) { return String(cents); }\n',
  'cell.mjs': 'export function cell(text) { return String(text); }\n',
  'invoice.test.mjs': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amount } from './amount.mjs';
import { cell } from './cell.mjs';
test('amount', () => {
  assert.equal(amount(101), '1.01');
  assert.equal(amount(-3), '-0.03');
  assert.equal(amount(0), '0.00');
  assert.equal(amount(9007199254740990), '90071992547409.90');
});
test('cell', () => {
  assert.equal(cell('ACME'), 'ACME');
  assert.equal(cell('a,b'), '"a,b"');
  assert.equal(cell('a"b'), '"a""b"');
  assert.equal(cell('a\\nb'), '"a\\nb"');
  assert.equal(cell('a\\rb'), '"a\\rb"');
});
test('invoice', () => {
  assert.equal(cell('笔记本,红') + ',' + amount(-305), '"笔记本,红",-3.05');
});
`,
};
if (delivery) Object.assign(files, deliveryFiles);
if (correction || solo || staffed) files['merchant.json'] = '{"merchant":"青岩书店","currency":"CNY"}\n';
const base = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(base, { recursive: true });
const dir = await mkdtemp(path.join(base, 'room-live-'));
const cwd = path.join(dir, 'Invoices');
const git = (args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8' }).trim();
const shots = process.env.WEAVE_TEAM_QA_SHOTS || '';
let app, page, room;
const errors = [];
const call = (name, ...args) => page.evaluate(([key, args]) => window.piApi[key](...args), [name, args]);
const detail = () => call('teamThreadGet', room.id);
const button = name => page.getByRole('button', { name, exact: true });
const log = (...msg) => console.log(new Date().toISOString().slice(11, 19), ...msg);
async function capture(name) {
  if (!/^team-live-[\w-]+$/.test(shots) || !page || page.isClosed()) return;
  await mkdir(path.join(base, shots), { recursive: true });
  await page.mouse.move(1, 1);
  await delay(350);
  await page.screenshot({ path: path.join(base, shots, name + '.png'), animations: 'disabled', scale: 'css' });
}
async function waitFor(stage, done, observe, sample) {
  const until = Date.now() + 360000;
  let last;
  while (Date.now() < until) {
    const d = await detail();
    const tasks = d.roomBoard?.tasks || [];
    const state = [d.thread.internalSubstate, ...tasks.map(t => t.status)].join(' ');
    if (state !== last) {
      log(stage, state);
      last = state;
      await observe?.(tasks);
    }
    if (done(d)) return d;
    const blocked = tasks.find(t => t.status === 'blocked');
    if (blocked || d.thread.displayState === 'needs_you' || ['failed','interrupted'].includes(d.thread.internalSubstate)) {
      throw Error(stage + ' ' + (blocked?.summary || d.thread.lastError || state).slice(0, 350));
    }
    await sample?.(tasks);
    await delay(900);
  }
  throw Error(stage + ' 等待超时');
}

try {
  await mkdir(cwd);
  git(['init', '--quiet', '-b', 'main']);
  if (delivery) {
    git(['config', 'user.name', 'Room QA']);
    git(['config', 'user.email', 'room@example.invalid']);
    git(['config', 'commit.gpgSign', 'false']);
    git(['config', 'core.hooksPath', '/dev/null']);
  }
  git(['fast-import', '--quiet'], [
    'commit refs/heads/main', 'committer Room QA <room@example.invalid> 1000000000 +0000', 'data 4', 'base',
    ...Object.entries(files).flatMap(([name, content]) => ['M 100644 inline ' + name, 'data ' + Buffer.byteLength(content), content]),
    '', 'done', '',
  ].join('\n'));
  git(['read-tree', 'HEAD']);
  git(['checkout-index', '--all']);
  // Fail before Electron opens a native error dialog if a rebuild removed the renderer.
  await readFile(new URL('../../dist/renderer/index.html', import.meta.url));
  ({ app, page } = await launchProjectDesktop(cwd, path.join(dir, 'profile'), 1440, 900,
    conversation ? { extraArgs: ['--weave-qa-hidden'] } : undefined));
  if (conversation) {
    page.on('crash', () => log('对话渲染进程退出'));
    app.process().once('exit', (code, signal) => log('Electron 退出', code, signal));
  }
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await call('saveConversationTitleSettings', { enabled: false });
  const engines = Object.fromEntries(Object.entries(cli).map(([id, bin]) =>
    [id, { enabled: true, binaryOverride: path.isAbsolute(bin) ? bin : '' }]));
  // Only this disposable profile gives the manager write access to the checkout.
  if (solo || staffed) engines.codex.defaultPermissionMode = 'workspace_auto';
  await call('teamSaveSettings', { engines, defaultEngineId: 'codex', defaultIsolation: 'worktree', maxConcurrentTasks: 4 });
  const bots = new Map();
  // Leave a usable but unrelated role in the library to catch indiscriminate invitations.
  if (solo) await call('teamSaveBot', { name: '界面设计', engineId: 'codex', roleKind: 'worker',
    description: '负责网页视觉设计、排版与主题色。', instructions: '检查界面视觉一致性。' });
  for (const [index, [name, engineId, description]] of roles.entries()) {
    const bot = await call('teamSaveBot', { name, description, engineId, roleKind: 'worker',
      instructions: description + ' 请只在当前目录按分工完成，任务涉及改动时要实际保存文件。勿操作 Git，勿联网，简短汇报事实。' +
        (handoff ? handoffInstructions[index] : correction ? correctionInstructions[index] :
          conversation ? '请用工具检查现有代码和测试，并在允许范围内实际验证。回复中用 Markdown 分段列出原因、处理方式、关键边界、实测命令和结果。' : ''),
      enableTeamMcp: false, defaultIsolation: 'workspace', capabilityMode: 'cli_native',
      customEngine: { preferProtocol: 'stream-json' } });
    bots.set(bot.id, bot);
  }
  await app.evaluate(({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: 'Invoices' });
  }, cwd);
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  // A long live run should not receive shortcuts intended for other windows.
  if (staffed) await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    win.hide();
  });
  if (!await page.locator('.spatial-folder-open').count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'Invoices' }).click();
  const box = await enterNewRoom(page, staffed ? '门店账单与海外通知' : handoff || correction ? '财务对账与导出' : '修复账单导出');
  [room] = await call('teamThreadsList', cwd, { includeSettled: true });
  assert.equal(room.engineId, 'codex');
  if (!solo) {
    await button('添加成员').click();
    const picker = page.getByRole('dialog', { name: '添加成员' });
    const invited = staffed ? roles.slice(0, 2) : roles;
    for (const [name] of invited) await picker.getByRole('checkbox', { name: new RegExp(name) }).click();
    await picker.getByRole('button', { name: '添加 ' + invited.length + ' 位成员' }).click();
    await picker.waitFor({ state: 'hidden' });
  }
  if (staffed) {
    await runStaffedRoom({ page, box, button, bots, room, call, detail, capture, log, waitFor, git, roomCheckout });
    assert.deepEqual(errors, []);
  } else if (correction) {
    await runCorrection({ page, box, button, bots, room, call, detail, capture, log, waitFor, git, dir, cwd });
    assert.deepEqual(errors, []);
  } else if (delivery) {
    await runDelivery({ page, cwd, dir, git, files, box, detail, button, capture, log, bots, roles, room });
    assert.deepEqual(errors, []);
  } else if (handoff) await runHandoff(box, bots);
  else await runSingle({ box, bots });
} catch (e) {
  await capture('failure').catch(() => {});
  if (room && page && !page.isClosed()) {
    const d = await detail().catch(() => null);
    if (d) log('工作间状态', d.thread.internalSubstate, d.events.map(e => e.kind),
      d.children.map(c => [c.engineId, c.internalSubstate, c.lastError?.slice(0, 200)]));
  }
  throw e;
} finally {
  try { await app?.close(); } finally { await rm(dir, { recursive: true, force: true }); }
}

async function runHandoff(box, bots) {
  assert.equal(await page.getByRole('button', { name: /^本轮执行方式/ }).count(), 0);
  const instruction = '财务有一条归档规则。请项目经理先正常分工，只有三项都完成、拿到验收结果后，才在最终汇总前向我提问索取本次财务归档号。归档号由我单独提供，与批次号、回执号不同。未提供时只用 team_ask_human 或 pi-decision 提问，等我回复后把归档号原样写进最终汇总。归档号只用作汇总标注，不要分给成员或写入文件。';
  await box.fill(handoffRequest + (clarify ? instruction : ''));
  await box.press('Enter');
  const proposal = d => d.events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  const plan = proposal(await waitFor('经理规划', proposal));
  const { nodes } = plan.payload;
  assert.equal(nodes.length, 3);
  for (const value of [batch, receipt]) assert.ok(!JSON.stringify(nodes).includes(value));
  const ordered = roles.map(([name]) => nodes.find(n => bots.get(n.botPresetId)?.name === name));
  for (const [i, n] of ordered.entries()) {
    log(n.title, roles[i][0], n.key, n.dependsOnKeys, n.writePaths);
    assert.deepEqual(n.dependsOnKeys, i ? [ordered[i - 1].key] : []);
    assert.deepEqual(n.writePaths, i === 1 ? ['settlement.csv'] : []);
    // Room approval defaults omitted isolation to the shared workspace.
    assert.equal(n.isolation ?? 'workspace', 'workspace');
  }
  const editor = page.locator('.team-plan-editor:visible');
  await editor.waitFor();
  await capture('plan');
  await editor.getByRole('button', { name: '批准并派发' }).click();
  await editor.waitFor({ state: 'hidden' });
  const tab = page.getByRole('tab', { name: '任务看板', exact: true });
  await tab.click();
  const summary = d => d.events.findLast(e => e.kind === 'agent_turn' && e.payload.roomSummaryPlanId === plan.id && e.resolved && !e.payload.error);
  const question = d => d.events.find(e => e.kind === 'escalation' && !e.resolved && e.payload.answerEventId === summary(d)?.id);
  // The answer text can be durable while the checkout is still being
  // inspected, before the decision card or final state has been published.
  const settled = d => summary(d) && (question(d) || d.thread.displayState === 'ready');
  let result = await waitFor('执行', settled, async tasks => {
    if (tasks.some(t => t.status === 'done') && !await page.locator('#thread-inspector').count()) {
      await button('共享产物').click();
      await page.locator('#thread-inspector').waitFor();
      await capture('upstream');
    }
  });
  if (clarify) {
    const first = summary(result);
    assert.ok(question(result), '经理应先索取归档号，实际回复 ' + first.content.slice(0, 200));
    const archive = 'F-' + randomBytes(4).toString('hex');
    const answers = result.roomBoard.tasks.map(t => t.answerId);
    assert.ok(answers.length === 3 && answers.every(Boolean));
    await page.getByRole('region', { name: '任务看板' }).getByRole('button', { name: '回复项目经理', exact: true }).click();
    await page.getByRole('textbox', { name: /^自定义回复/ }).fill('本次归档号为 ' + archive + '，请完成汇总。');
    await button('回复并继续').click();
    await page.getByRole('textbox', { name: /^自定义回复/ }).waitFor({ state: 'hidden' });
    result = await waitFor('答复后继续汇总', d => summary(d)?.id !== first.id && settled(d));
    assert.deepEqual(result.roomBoard.tasks.map(t => t.answerId), answers);
    assert.equal(result.events.filter(e => e.kind === 'child_receipt').length, 3);
    assert.ok(summary(result).content.includes(archive));
    log('PASS 汇总包含独立归档号，三项任务均未重跑');
  }
  const snapshots = await call('teamBlackboardList', room.id, { planId: plan.id });
  const entries = ordered.map(node => {
    const task = result.roomBoard.tasks.find(t => t.key === node.key);
    assert.equal(task.isolation, 'workspace');
    assert.equal(task.status, 'done');
    const event = result.events.find(e => e.kind === 'child_receipt' && e.payload.roomTaskId === task.id && !e.payload.failed);
    const value = snapshots.find(e => e.roomTaskId === task.id);
    assert.equal(value?.key, event.payload.blackboardKey);
    assert.equal(value?.producerThreadId, task.memberId);
    log(task.title, value?.key, value?.summary, value?.data);
    return value;
  });
  log('经理汇总', summary(result).content.slice(0, 600));
  const [ledger, csv, qa] = entries;
  assert.equal(ledger.data.batch, batch);
  assert.equal(ledger.data.netCents, 1344);
  assert.equal(csv.data.batch, batch);
  assert.equal(csv.data.receipt, receipt);
  assert.equal(qa.data.receipt, receipt);
  assert.equal(qa.data.passed, true);
  assert.ok(!ledger.summary.includes(batch) && !csv.summary.includes(receipt));
  const checkout = git(['worktree', 'list', '--porcelain']).split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).find(p => p !== cwd);
  assert.ok(checkout?.startsWith(dir + path.sep));
  const file = await readFile(path.join(checkout, 'settlement.csv'), 'utf8');
  assert.equal(file.trim().replaceAll('\r\n', '\n'), 'batch,net\n' + batch + ',13.44');
  for (const s of [batch, receipt, '13.44']) assert.ok(summary(result).content.includes(s));
  const inspector = page.locator('#thread-inspector');
  const cards = inspector.locator('.t2-bb-card');
  await cards.nth(2).waitFor();
  assert.equal(await cards.count(), 3);
  assert.equal(await inspector.locator('textarea, .t2-bb-edit').count(), 0);
  await capture('artifacts');
  for (const [i, node] of ordered.entries()) {
    const card = inspector.getByRole('article', { name: node.title, exact: true });
    const toggle = card.locator('.t2-bb-data-toggle');
    await toggle.click();
    assert.deepEqual(JSON.parse(await card.locator('.t2-bb-json').innerText()), entries[i].data);
    if (i === 1) await capture('data');
    await toggle.click();
  }
  const source = inspector.getByRole('article', { name: ordered[0].title, exact: true });
  for (const [i, selector] of ['.t2-bb-source', '.t2-bb-next'].entries()) {
    await source.locator(selector).click();
    const task = result.roomBoard.tasks.find(t => t.id === entries[i].roomTaskId);
    await page.locator('.collab-pane:visible .is-jump-highlight[id="member-answer-' + task.answerId + '"]').waitFor();
    await capture(i ? 'downstream' : 'source');
  }
  await inspector.getByRole('button', { name: '查看本轮汇总' }).click();
  await page.locator('.t2-chat-feed:visible .is-jump-highlight').waitFor();
  await capture('summary');
  assert.deepEqual(errors, []);
  log('PASS Codex → Antigravity → Codex → 经理汇总', file.trim());
}

function roomCheckout() {
  const paths = git(['worktree', 'list', '--porcelain']).split('\n').filter(l => l.startsWith('worktree '))
    .map(l => l.slice(9)).filter(p => p !== cwd);
  assert.equal(paths.length, 1);
  assert.ok(paths[0].startsWith(dir + path.sep));
  return paths[0];
}

async function expectSolo() {
  const d = await detail();
  assert.equal(d.children.length, 0);
  assert.equal(d.roomBoard.tasks.length, 0);
  assert.equal(d.events.findLast(e => e.kind === 'user_message')?.payload.launchMode, undefined);
  assert.equal(git(['status', '--porcelain']), '');
}

async function runSolo(box) {
  await expectSolo();
  await capture('empty');
  const small = '把 merchant.json 里的门店名称改成青岩书店南门店，保留其他字段，保存后检查一下。只动这个文件，不操作 Git，不联网。';
  await box.fill(small);
  await box.press('Enter');
  const done = await waitFor('经理独立处理', d => d.events.some(e => e.kind === 'user_message' && e.content === small)
    && d.thread.displayState === 'ready');
  await expectSolo();
  log('经理回复', done.events.findLast(e => e.kind === 'agent_turn').content.slice(-400));
  assert.equal(done.events.filter(e => e.kind === 'plan_proposal').length, 0);
  const checkout = roomCheckout();
  assert.deepEqual(JSON.parse(await readFile(path.join(checkout, 'merchant.json'), 'utf8')), merchant);
  await capture('solo');
  return checkout;
}

async function runSingle({ box, bots }) {
  const trace = conversation ? await traceRoomConversation(page, log) : null;
  assert.equal(await page.getByRole('button', { name: /^本轮执行方式/ }).count(), 0);
  const firstCheckout = solo && await runSolo(box);
  const goal = solo
    ? '门店明天要上线账单导出，财务发现两个问题，金额放大了 100 倍，商品名带逗号、双引号或换行时会串列。请修复，整数分要精确转成两位小数的元，支持退款。上线前还需要独立的质量验收，给我完整测试结果和能否交付的结论。只改 amount.mjs 和 cell.mjs，保留接口和原有测试，不操作 Git、不联网、不安装依赖。'
    : request;
  await box.fill(goal);
  await box.press('Enter');
  const proposal = d => d.events.find(e => e.kind === 'plan_proposal' && !e.resolved);
  const proposed = await waitFor('经理规划', d => proposal(d) ||
    d.events.some(e => e.kind === 'user_message' && e.content === goal) && d.thread.displayState === 'ready');
  const plan = proposal(proposed);
  assert.ok(plan, proposed.events.at(-1)?.content);
  log('经理建议', plan.content);
  const nodes = plan.payload.nodes;
  for (const node of nodes) log(node.title, bots.get(node.botPresetId)?.name, node.key, node.dependsOnKeys, node.writePaths);
  const editor = page.locator('.team-plan-editor:visible');
  await editor.waitFor();
  if (solo) {
    await expectSolo();
    assert.equal(roomCheckout(), firstCheckout);
    for (const name of ['amount.mjs', 'cell.mjs', 'invoice.test.mjs']) {
      assert.equal(await readFile(path.join(firstCheckout, name), 'utf8'), files[name]);
    }
    const recruits = editor.getByRole('group', { name: '批准后加入' });
    await recruits.scrollIntoViewIfNeeded();
    await capture('suggest');
    const preview = await recruits.innerText();
    assert.doesNotMatch(plan.content, /team_propose_plan|pi-dag/);
    assert.ok(!preview.includes('界面设计'));
    assert.equal(await page.locator('.collab-nav-row[data-draft]').count(), roles.length);
    for (const [name] of roles) assert.ok(preview.includes(name), preview);
    for (const engine of ['Codex', 'Antigravity']) assert.ok(preview.includes(engine), preview);
    log('审批前零成员零任务', preview);
  }
  assert.ok(nodes.length >= 3 && nodes.length <= 6);
  assert.ok(nodes.every(n => bots.has(n.botPresetId) && n.isolation !== 'worktree' && Array.isArray(n.writePaths)));
  assert.deepEqual(nodes.flatMap(n => n.writePaths).sort(), ['amount.mjs', 'cell.mjs']);
  assert.ok(nodes.some(n => bots.get(n.botPresetId).engineId === 'antigravity-cli' && n.writePaths.length));
  assert.ok(nodes.some(n => n.dependsOnKeys.length >= 2 && !n.writePaths.length));
  const permission = editor.getByRole('checkbox', { name: '允许本批 Codex 在工作树内编辑' });
  await permission.waitFor();
  assert.ok(!await permission.isChecked());
  await permission.check();
  await capture('plan');
  await editor.getByRole('button', { name: '批准并派发' }).click();
  await editor.waitFor({ state: 'hidden' });
  const tab = page.getByRole('tab', { name: '任务看板', exact: true });
  await tab.click();
  const board = page.getByRole('region', { name: '任务看板', exact: true });
  await board.locator('.thread-task-card').first().waitFor();
  const summary = d => d.events.find(e => e.kind === 'agent_turn' && e.payload.roomSummaryPlanId === plan.id && e.resolved && !e.payload.error);
  let parallel = false;
  const result = await waitFor('执行', summary, async tasks => {
    if (!parallel && tasks.filter(t => t.status === 'running').length >= 2) {
      parallel = true;
      await capture('parallel');
      const waiting = tasks.find(t => t.status === 'queued');
      if (waiting) {
        await board.getByText(waiting.title, { exact: true }).first().click();
        await page.locator('.board-task-detail:visible').getByRole('button', { name: '打开成员对话' }).click();
        await page.locator('.collab-pane:visible .collab-pane-feed .collab-member-task[data-queued]').waitFor();
        await capture('queued');
        await tab.click();
      }
    }
  }, trace?.sample);
  if (trace) await tab.click();
  assert.ok(parallel);
  assert.ok(result.roomBoard.tasks.every(t => t.status === 'done'));
  log('汇总', summary(result).content.slice(0, 700));
  const checkout = roomCheckout();
  if (solo) {
    assert.equal(checkout, firstCheckout);
    assert.deepEqual(JSON.parse(await readFile(path.join(checkout, 'merchant.json'), 'utf8')), merchant);
    assert.equal(git(['status', '--porcelain']), '');
    assert.deepEqual(result.children.map(c => c.botPresetId).sort(), [...bots.keys()].sort());
    const data = await call('teamBlackboardList', room.id, { planId: plan.id });
    for (const card of result.roomBoard.tasks) {
      const entry = data.find(e => e.roomTaskId === card.id);
      assert.equal(entry?.producerThreadId, card.memberId);
      log('交接', entry.key, entry.summary);
    }
    await tab.click();
    await capture('board');
  }
  assert.equal(await readFile(path.join(checkout, 'invoice.test.mjs'), 'utf8'), files['invoice.test.mjs']);
  for (const name of ['cell.mjs', 'amount.mjs']) {
    assert.equal(await readFile(path.join(cwd, name), 'utf8'), files[name]);
    assert.notEqual(await readFile(path.join(checkout, name), 'utf8'), files[name]);
  }
  log(execFileSync(process.execPath, ['--permission', '--allow-fs-read=.', '--test', '--test-isolation=none', 'invoice.test.mjs'],
    { cwd: checkout, encoding: 'utf8', timeout: 15000, env: { PATH: process.env.PATH } }).trim());
  await button('查看本轮汇总').click();
  const feed = page.locator('.t2-chat-feed:visible');
  await feed.locator('.is-jump-highlight').waitFor();
  await delay(2400);
  assert.equal(await feed.locator('.t2-msg-agent:visible').count(), solo ? 3 : 2);
  const group = await dispatchReports(feed, result, summary(result));
  await capture('summary');
  await group.locator(':scope > summary').click();
  assert.equal(await group.locator('button.thread-report-row').count(), nodes.length);
  assert.equal(await feed.locator('.thread-report-toggle, .thread-report-detail').count(), 0);
  await page.waitForFunction(() => {
    const card = document.querySelector('.t2-chat-feed .thread-activity:has(.thread-reports[open])');
    const viewport = card?.closest('.t2-chat-feed')?.getBoundingClientRect();
    const rect = card?.getBoundingClientRect();
    const last = card?.querySelector('.thread-disclosure-body')?.getBoundingClientRect();
    return viewport && last?.height > 0 && rect.bottom >= last.bottom - 1 && rect.top >= viewport.top - 1 &&
      (rect.bottom <= viewport.bottom + 1 || rect.height > viewport.height);
  }, null, { timeout: 3500 });
  await capture('reports');
  for (const task of result.roomBoard.tasks) {
    await group.getByRole('button', { name: '查看成员对话 · ' + task.title, exact: true }).click();
    const target = page.locator('.collab-pane:visible .is-jump-highlight[id="member-answer-' + task.answerId + '"]');
    await target.waitFor({ timeout: 4000 });
    await trace?.readAnswer(target);
    await capture('member-' + result.roomBoard.tasks.indexOf(task));
    await page.locator('.collab-leader').click();
    if (!await group.locator('.thread-report-row').first().isVisible()) await group.locator(':scope > summary').click();
  }
  await trace?.finish([result, ...await Promise.all(result.children.map(child => call('teamThreadGet', child.id)))]);
  assert.deepEqual(errors, []);
  log('PASS', nodes.length, 'tasks', result.children.map(c => c.engineId), 'manager', result.thread.engineId);
}
