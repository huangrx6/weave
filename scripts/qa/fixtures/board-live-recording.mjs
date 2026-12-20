// Loaded only by qa-board-deepseek.mjs --real --sketch. Actual Electron frames,
// real elapsed time, no replay. Never collect reasoning, arguments or provider data.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

export async function recordLiveBoard({ app, page, call, output, cwd, model, drawing }) {
  const analysis = process.argv.includes('--analysis');
  const revise = analysis || process.argv.includes('--revise');
  const steer = revise || process.argv.includes('--steer');
  const title = '短片工作室的排期';
  const prompt = '四部短片都要按剪辑、调色、导出的顺序完成。每道工序仅一台设备，不同工序可并行，三台设备的片序必须一致。各片耗时（分钟）为 A(4,8,3)、B(7,2,6)、C(3,5,7)、D(6,4,2)。怎样排能最早全部交付？给出最短用时、排片顺序和简短依据。只在最后给答案，不用工具。'
    + (revise ? '首行加粗写出排片顺序（用 → 分隔字母）和最短用时，再用不超过 100 字说明各片导出完成时间和最优依据。' : '');
  const { thread, frames, bounds } = await openBoard({ app, page, call, output, cwd, model, title, prompt, theme: steer ? 'light' : 'dark' });
  const clip = { x: Math.round(bounds.x + bounds.width / 2 - 504), y: Math.max(0, Math.round(bounds.y - 100)), width: 1008, height: 840 };
  const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  clip.y = Math.min(clip.y, viewport[1] - clip.height);
  console.log({ bounds, clip, viewport });
  await page.evaluate(({ id, top, left, main, board }) => {
    const start = performance.now();
    const elapsed = window.boardElapsed = () => Math.round(performance.now() - start);
    const timing = window.boardTiming = { main, board, changes: [], experiments: [] };
    const badge = document.createElement('div');
    badge.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;font:14px system-ui;color:var(--text-2);font-variant-numeric:tabular-nums;display:flex;align-items:center;justify-content:space-between;background:var(--dialog-surface);border:1px solid var(--divider);padding:10px 16px;border-radius:10px;box-sizing:border-box;width:840px;top:' + top + 'px;left:' + left + 'px';
    const clock = document.createElement('span');
    const agent = document.createElement('span');
    const artist = document.createElement('span');
    artist.style.color = 'var(--wb-blue)';
    badge.append(clock, agent, artist);
    document.body.append(badge);
    window.piApi.onTeamStateChanged(e => {
      if (e.id !== id || !e.streamEvent) return;
      const { payload, content } = e.streamEvent;
      if (payload.thinking) timing.thinking ??= elapsed();
      if (payload.toolCalls?.length) timing.tool ??= elapsed();
      if (content?.trim()) timing.text ??= elapsed();
    });
    let prev = '';
    let surface, firstMark, editedRow;
    function tick() {
      const el = document.querySelector('.turn-surface .board-sketch');
      const count = el?.querySelectorAll('.sketch-subject').length || 0;
      if (timing.steer && document.querySelector('.ink-supplement')) timing.supplement ??= elapsed();
      if (el?.querySelector('.sketch-brief')) timing.brief ??= elapsed();
      if (el) {
        if (el.hasAttribute('data-source-only')) timing.sourceTable ??= elapsed();
        surface ??= el;
        firstMark ??= el.querySelector('.sketch-subject');
        const rows = [...el.querySelectorAll('.sketch-data tbody tr')];
        const checks = [...el.querySelectorAll('.sketch-check')];
        for (const check of checks) {
          const label = check.querySelector('summary span').textContent;
          const result = check.querySelector('summary strong ins, summary strong:not(:has(ins))').textContent;
          const kind = check.dataset.check;
          const revised = !!el.querySelector('.sketch-data del');
          if (!timing.experiments.some(e => e.revised === revised && e.label === label && e.result === result)) {
            timing.experiments.push({ ms: elapsed(), kind, label, result, revised });
          }
        }
        const row = rows.find(r => r.cells[0].textContent.trim() === 'B');
        if (row?.cells[1].textContent === '7') {
          timing.original ??= elapsed();
          editedRow ??= row;
        }
        if (row?.cells[1].querySelector('del')?.textContent === '7' && row.cells[1].querySelector('ins')?.textContent === '2') timing.strike ??= elapsed();
        if (el.querySelector('.sketch-answer')) timing.answerOnBoard ??= elapsed();
        if (el.querySelector('.sketch-data[data-ordered]')) timing.reorder ??= elapsed();
        if (prev !== el.textContent && !el.querySelector('.sketch-brief') && !timing.answerOnBoard) {
          timing.changes.push({ ms: elapsed(), nodes: count, rows: rows.length, notes: el.querySelectorAll('.sketch-note').length, question: !!el.querySelector('.sketch-question') });
        }
        prev = el.textContent;
        if (el.hasAttribute('data-settled')) {
          timing.retained = el === surface && el.contains(firstMark) && (!editedRow || el.contains(editedRow));
          timing.finalOrder = rows.map(r => r.cells[0].textContent.trim()).join('');
        }
      }
      if (count && document.querySelector('.ink-pen[data-active]')) timing.pen ??= elapsed();
      clock.textContent = '实测  /  ' + (elapsed() / 1000).toFixed(1) + ' s';
      agent.textContent = main + '   ·   ' + (timing.done ? '回答完成' : timing.text ? '正文输出中' : timing.supplement ? '插话已提交，等待新回答' : timing.thinking ? '思考中，尚无正文' : '等待首段正文');
      const trials = el?.querySelectorAll('.sketch-check').length;
      artist.textContent = board + '   ·   ' + (timing.answerOnBoard ? '回答写入原画板'
        : trials ? (timing.strike ? '更正后复算 ' : '已试算 ') + trials + ' 项'
        : timing.strike ? '原位修正' : count ? '已画出 ' + count + ' 个主体' : timing.sourceTable ? '题面已提取，等待绘图' : '等待画板');
      requestAnimationFrame(tick);
    }
    tick();
  }, { id: thread.id, top: clip.y + 16, left: clip.x + 84, main: model.split('/')[1], board: drawing.split('/')[1] });
  const start = performance.now();
  await call('teamThreadDispatch', thread.id, { trigger: 'initial' });
  let sent = false;
  let inspected = 0;
  let closedAt = 0;
  let nextCheck = 0;
  let last = '';
  let done = 0;
  while (performance.now() - start < 110000) {
    const ms = Math.round(performance.now() - start);
    if (ms >= nextCheck && await page.locator('.turn-heading:hover').count()) await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(frames, String(ms).padStart(6, '0') + '.png'), scale: 'css', clip });
    if (analysis && !sent && !closedAt && ms >= 4000) {
      const trial = page.locator('.sketch-check[data-check=trial]').first();
      if (!inspected && await trial.count() && await page.locator('.sketch-check').count() >= 3) {
        await trial.locator('summary').click({ timeout: 3000 });
        inspected = ms;
        await page.mouse.move(0, 0);
      } else if (inspected && ms > inspected + 2000) {
        await trial.locator('summary').click({ timeout: 3000 });
        await page.mouse.move(0, 0);
        closedAt = ms;
      }
    }
    if (steer && !sent && ms >= 7100 && (!analysis || (closedAt && ms > closedAt + 900)) && !done && (!revise || await page.evaluate(analysis => {
      const t = window.boardTiming;
      return t.original && t.changes.at(-1)?.rows === 4
        && (!analysis || (t.experiments.length >= 3 && window.boardElapsed() - t.experiments.at(-1).ms > 1400));
    }, analysis))) {
      sent = true;
      const editor = page.getByLabel('画板追问与指令');
      await editor.click();
      await editor.fill(revise ? '更正一下，短片 B 的剪辑从 7 分钟改为 2 分钟，B 是 (2,2,6)，其他条件不变。'
        : '加一个限制，短片 A 必须排在第一位。');
      await editor.press('Enter');
      await page.evaluate(() => { window.boardTiming.steer = window.boardElapsed(); });
      await page.mouse.move(0, 0);
    }
    if (ms >= nextCheck && !done) {
      nextCheck = ms + 440;
      const status = await page.evaluate(async ({ id, revise }) => {
        const detail = await window.piApi.teamThreadGet(id);
        const turn = detail?.events.findLast(e => e.kind === 'agent_turn');
        const t = window.boardTiming;
        if (turn?.content?.trim()) t.text ??= window.boardElapsed();
        if (turn?.resolved) {
          t.done ??= window.boardElapsed();
          t.resolvedModel = turn.payload.model;
          t.validTime = new RegExp(revise ? '\\b24\\b' : t.steer ? '\\b30\\b' : '\\b27\\b').test(turn.content);
          t.saved = !!turn.payload.boardSketch && !turn.payload.liveSketch;
          t.usedSteer = Boolean(turn.payload.finalSteerRequestId);
        }
        return { done: !!turn?.resolved && !turn.payload.boardSketch?.finishing, error: !!turn?.payload.error, chars: turn?.content.length,
          thinking: !!turn?.payload.thinking, sketch: !!turn?.payload.liveSketch, changes: t.changes.length, nodes: t.changes.at(-1)?.nodes };
      }, { id: thread.id, revise });
      const info = JSON.stringify(status);
      if (info !== last) console.log(ms, info);
      last = info;
      if (status.done) {
        assert.ok(!status.error && status.chars, 'Main model did not complete');
        done = ms;
      }
    }
    if (done && ms > done + 3400) break;
    await page.waitForTimeout(35);
  }
  const report = await page.evaluate(() => window.boardTiming);
  await writeFile(path.join(output, 'timing.json'), JSON.stringify(report, null, 2));
  if (report.retained) {
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    const sheet = page.locator('.turn-surface .board-sketch[data-settled]');
    const project = page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).first();
    const card = page.locator('.spatial-board-card').filter({ hasText: title }).first();
    await sheet.or(project).or(card).first().waitFor();
    if (!await sheet.isVisible()) {
      if (!await card.isVisible() && await project.isVisible()) await project.click();
      await sheet.or(card).first().waitFor();
      if (!await sheet.isVisible()) await card.click();
    }
    if (await sheet.locator('.sketch-full').count()) await sheet.locator('.sketch-full summary').first().click();
    await sheet.locator('.sketch-answer').waitFor({ timeout: 8000 });
    report.underlineWidth = await sheet.locator('.sketch-finish').evaluateAll(marks => marks[0]?.offsetWidth || 0);
    report.reopened = !!await sheet.locator('.sketch-subject').count()
      && (!revise || (await sheet.locator('.sketch-data del').allTextContents()).includes('7'));
    if (analysis) {
      const checks = sheet.locator('.sketch-check');
      report.reopenedChecks = await checks.count();
      await checks.first().locator('summary').click();
      await checks.first().locator('div').waitFor({ state: 'visible' });
      await checks.first().locator('summary').click();
    }
    // Inspect the same saved scene without making another model request.
    const check = await sheet.evaluate(async sheet => {
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.dataset.reducedMotion = 'true';
      sheet.style.width = '472px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const overflow = sheet.scrollWidth - sheet.clientWidth;
      const answer = sheet.querySelector('.sketch-answer').getBoundingClientRect();
      const table = sheet.querySelector('.sketch-data')?.getBoundingClientRect();
      return { overflow, stacked: !table || answer.top >= table.bottom };
    });
    await page.waitForTimeout(540);
    await sheet.screenshot({ path: path.join(output, 'narrow.png'), animations: 'disabled' });
    report.narrow = check;
    assert.ok(check.overflow <= 1 && check.stacked, JSON.stringify(check));
  }
  console.log(report);
  await writeFile(path.join(output, 'timing.json'), JSON.stringify(report, null, 2));
  assert.ok(report.saved && report.retained && report.reopened, 'Drawing and answer should survive settlement and reload');
  if (analysis) {
    assert.ok(report.strike - report.steer < 1500, 'A complete replacement tuple should be applied locally');
    assert.ok(report.experiments.some(e => !e.revised && e.kind === 'trial' && e.ms < report.steer));
    assert.ok(report.experiments.some(e => e.revised && e.kind === 'trial' && e.ms < report.text));
    assert.equal(report.reopenedChecks, report.experiments.filter(e => e.revised).length);
  }
  if (revise) {
    assert.ok(report.original < report.steer && report.steer < report.strike && report.strike < report.answerOnBoard);
    assert.equal(report.finalOrder, 'BCAD');
  }
  if (steer) {
    assert.ok(report.usedSteer && report.validTime, 'Final receipt must reflect the added constraint');
    assert.ok(report.supplement && report.changes.some(c => c.ms > report.supplement && c.ms < report.text));
    assert.equal(await page.locator('.turn-surface').count(), 1);
  }
  assert.equal(report.resolvedModel, model);
  assert.ok(report.thinking < report.text);
  assert.ok(done && report.text && report.pen && !report.tool);
  assert.ok(report.changes.filter(event => event.nodes > 0 && event.ms < report.text).length >= 2, 'Need progressive strokes before first public text');
}

export async function openBoard({ app, page, call, output, cwd, model, title, prompt, theme, height = 940 }) {
  const frames = path.join(output, 'frames');
  await mkdir(frames);
  const session = await app.contexts()[0].newCDPSession(page);
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1440, height, mobile: false, deviceScaleFactor: 1 });
  const thread = await call('teamThreadCreate', cwd, {
    title, prompt, engineId: 'pi-studio', model, reasoning: 'high', isolation: 'workspace', autoStart: false,
  });
  assert.equal(thread.model, model);
  await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).click();
  await page.locator('.spatial-board-card').filter({ hasText: title }).first().click();
  await page.locator('.turn-surface').first().waitFor();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(650);
  const bounds = await page.locator('.turn-surface').first().boundingBox();
  return { thread, frames, bounds };
}
