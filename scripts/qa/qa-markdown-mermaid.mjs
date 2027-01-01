// Replay local answers in the built app without a provider or the user's profile.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const sequence = `sequenceDiagram
    participant U as 用户
    participant UI as React
    participant P as Preload
    participant M as 主进程
    participant D as Pi Durable
    participant T as 模型与工具
    participant DB as SQLite

    U->>UI: 输入消息
    UI->>P: conversationSubmit()
    P->>M: pi:conversation-submit
    M->>M: 工作区、资源、权限检查
    M->>D: conversation.submit()
    D->>DB: 持久化提交事实
    D-->>M: submissionId / requestId
    M-->>UI: 返回提交状态
    D->>T: 模型推理与工具执行
    T-->>D: 执行结果
    D->>DB: 更新执行状态
    D-->>M: conversation.watch()
    M->>M: 计算视图增量
    M-->>UI: pi:conversation-event
    UI-->>U: 流式展示消息`;
const flowchart = `flowchart TD
    A[用户提出目标] --> B[项目经理只读调研]
    B --> C[生成 DAG 分工]
    C --> D{用户批准}
    D -->|调整| B
    D -->|通过| E[创建子线程与依赖关系]
    E --> F[子线程 A]
    E --> G[子线程 B]
    F --> H[结构化结果黑板]
    G --> H
    H --> I[依赖满足后解锁后续线程]
    I --> J[项目经理汇总]
    J --> K{是否产生代码变更}
    K -->|否| L[文字结果供用户审阅]
    K -->|是| M[生成候选集成工作树]
    M --> N[验证与审查]
    N --> O{用户确认合入}
    O -->|确认| P[执行合入]`;
const fence = (source, language = 'mermaid') => ['```' + language, source, '```'].join('\n');
const invalid = 'flowchart TD\n  A --> [';
const answer = [
  fence(flowchart),
  fence('classDiagram\n  Thread --> Message'),
  fence(invalid),
  fence('const value = 42;', 'js'),
  '## 2. 用户发送一条消息',
  fence(sequence),
].join('\n\n');

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/markdown-mermaid-'));
console.log(output);
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'secondary');
const issues = [];
let app, page;
try {
  await Promise.all([mkdir(cwd), mkdir(other)]);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1320, 1000));
  page.on('pageerror', error => issues.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const database = path.join(profile, 'studio.sqlite');
  await seedSpatialPages(page, database, cwd, other);
  const db = new DatabaseSync(database);
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='map-a'").run(answer);
  db.close();
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).first().click();
  await page.locator('.spatial-board-card').filter({ hasText: '了解应用架构' }).first().click();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const theme = mode => page.evaluate(value => { document.documentElement.dataset.theme = value; }, mode);
  await theme('dark');
  const chat = page.locator('.t2-chat-shell');
  const blocks = chat.locator('#turn-map-a .markdown-code');
  const chart = blocks.last();
  const image = chart.locator('.markdown-diagram img');
  const button = name => chart.getByRole('button', { name, exact: true });
  await blocks.nth(4).waitFor();
  for (const i of [0, 1, 2, 4]) {
    const block = blocks.nth(i);
    await block.scrollIntoViewIfNeeded();
    if (i === 2) {
      await block.locator('.markdown-diagram-error').waitFor();
      assert.equal((await block.locator('pre').innerText()).trim(), invalid);
      continue;
    }
    const preview = block.locator('.markdown-diagram img');
    await preview.waitFor({ timeout: 20000 });
    await preview.evaluate(img => img.decode());
    assert.equal(await block.locator('pre').isVisible(), false);
  }
  assert.equal((await blocks.nth(3).locator('pre').innerText()).trim(), 'const value = 42;');
  assert.equal(await blocks.locator('.markdown-diagram img').count(), 3);
  const flow = blocks.first();
  const flowImage = flow.locator('.markdown-diagram img');
  const size = await flowImage.evaluate(img => ({
    height: img.clientHeight, width: img.clientWidth, viewport: innerHeight,
    sourceHeight: Number(img.getAttribute('height')), sourceWidth: Number(img.getAttribute('width')),
  }));
  console.log('Flowchart', size);
  assert.ok(size.sourceHeight > size.viewport, 'Fixture should be taller than the window');
  assert.ok(Math.abs(size.height - size.sourceHeight) <= 1, 'A tall flowchart should retain readable labels');
  assert.ok(Math.abs(size.width - size.sourceWidth) <= 1);
  await page.mouse.move(24, 32);
  async function captureFlow(name) {
    await flow.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await flow.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  }
  if (process.env.WEAVE_QA_SCREEN) {
    await page.setViewportSize({ width: 1320, height: size.height + 520 });
    await captureFlow('flowchart');
    await chat.locator('.t2-chat-feed').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await chat.locator('.t2-jump-latest').waitFor({ state: 'hidden' });
    await chart.screenshot({ path: path.join(output, 'sequence.png'), animations: 'disabled' });
  }
  await button('查看源码').click();
  assert.equal((await chart.locator('pre').innerText()).trim(), sequence);
  await button('查看图表').click();
  await image.waitFor();
  await button('放大图表').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.locator('img').first().evaluate(img => img.decode());
  await dialog.getByRole('button', { name: '放大', exact: true }).click();
  await dialog.getByRole('button', { name: '缩小', exact: true, disabled: false }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const dark = await image.getAttribute('src');
  const flowDark = await flowImage.getAttribute('src');
  await theme('light');
  await page.waitForFunction(src => {
    const img = document.querySelector('#turn-map-a .markdown-code:last-child .markdown-diagram img');
    return img && img.getAttribute('src') !== src && img.complete && img.naturalWidth > 0;
  }, dark);
  await page.waitForFunction(src => {
    const img = document.querySelector('#turn-map-a .markdown-diagram img');
    return img && img.getAttribute('src') !== src && img.complete && img.naturalWidth > 0;
  }, flowDark);
  if (process.env.WEAVE_QA_SCREEN) await captureFlow('light');
  await chat.evaluate(el => { el.style.maxWidth = '420px'; });
  assert.ok(await chat.locator('#turn-map-a').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await image.evaluate(img => img.getBoundingClientRect().width <= img.parentElement.clientWidth));
  assert.ok(await flowImage.evaluate(img => img.clientWidth <= img.parentElement.clientWidth));
  assert.deepEqual(issues, []);
  console.log('Mermaid previews, source, zoom, theme, narrow layout and fallback passed');
} catch (error) {
  if (process.env.WEAVE_QA_SCREEN) await page?.screenshot({ path: path.join(output, 'error.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
  if (!process.env.WEAVE_QA_SCREEN) await rmdir(output);
}
