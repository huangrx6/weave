import assert from 'node:assert/strict';

export async function checkBoardTables(page, parse, shot) {
  const scene = parse(`root = Card([layers, features])
layers = Table([Col("层 / 目录",["主进程壳层","执行核心","业务领域包","IPC 与 preload","桌面渲染层"]),Col("关键位置",["electron/main/index.cjs","electron/main/runtime/","electron/main/domains/","electron/main/ipc/、electron/preload/","web/src/shell/、features/、shared/"]),Col("职责",["管理窗口和菜单，处理启动、退出与清理。","组装 Pi Durable，管理会话与消息流。","按业务划分服务和 IPC，向其他领域公开统一入口。","汇总 IPC 注册，在预加载层提供白名单方法。","负责空间导航、对话工作台和画板交互。"])])
features = Table([Col("功能板块",["对话工作台","团队与画板","执行与治理"]),Col("主要能力",["会话流式执行、工具调用、附件、任务清单和历史记录。","线程与 Git 工作树、绘图编排、分支、批注和人工决定。","执行引擎、工作目录、权限与审批策略。"])])`);
  const steps = Array.from({ length: 61 }, (_, i) => ({
    kind: 'tool', id: String(i), name: i < 8 ? 'bash' : 'read',
    status: i === 2 ? 'failed' : 'done', summary: i < 8 ? 'rg main' : 'example.ts',
  }));
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.evaluate(payload => window.execution(payload, false, false, '项目结构'),
    { steps, boardPresentation: { kind: 'diagram', outcome: 'applied', scene } });
  const tables = page.locator('.answer-table');
  await tables.nth(1).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const progress = page.locator('.progress-diagram');
  const toggle = progress.locator('.progress-toggle');
  assert.match(await toggle.innerText(), /执行命令 8 次.*查阅与检索 53 次/);
  await toggle.click();
  assert.match(await progress.innerText(), /搜索代码失败/);
  assert.equal((await progress.innerText()).match(/查阅与检索/g)?.length, 1);
  assert.ok((await progress.boundingBox()).height < 112);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await shot('tables-' + theme);
    assert.equal(await tables.locator('[data-shape=table] path').count(), 4);
    const bounds = await tables.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().toJSON()));
    assert.ok(bounds[1].top - bounds[0].bottom >= 30, JSON.stringify(bounds));
  }
  await toggle.click();
  await page.setViewportSize({ width: 390, height: 820 });
  await shot('tables-narrow');
  await page.evaluate(() => document.documentElement.dataset.canvasStyle = 'minimal');
  await tables.locator('.ink-outline').first().waitFor({ state: 'detached' });
  await tables.first().getByRole('button', { name: '关键位置' }).click();
  assert.equal(await tables.locator('th[aria-sort=ascending]').count(), 1);
  await page.evaluate(() => delete document.documentElement.dataset.canvasStyle);
  await page.evaluate(() => window.execution({ readingVersion: 2 }, false, false,
    '|执行层|模块|\n|---|---|\n|桌面|Electron|\n\n|任务|进展|\n|---|---|\n|检查|完成|'));
  const markdown = page.locator('.board-reading .markdown-table-scroll');
  await markdown.nth(1).waitFor();
  const first = await markdown.first().boundingBox();
  const second = await markdown.nth(1).boundingBox();
  assert.ok(second.y - first.y - first.height >= 30);

}
