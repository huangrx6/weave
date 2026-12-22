// Loaded only by qa-board-deepseek.mjs --real --sketch. Actual Electron frames,
// real elapsed time, no replay. Never collect reasoning, arguments or provider data.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { extractAnswerText } from '../../../electron/main/domains/team/board-answer.cjs';

// Check persisted request times, not two asynchronous renderer polls. A short
// answer may complete and start the final drawing between consecutive frames.
export async function verifyFinalDrawing(call, turn, drawing) {
  assert.ok(turn?.resolved && !turn.payload.error && !turn.payload.liveSketch, 'Expected a completed turn');
  const scene = turn.payload.boardSketch;
  const { items } = await call('usageTurnRequests', { boardEventId: turn.id });
  const requests = items.filter(item => item.sourceKind === 'diagram');
  console.log('Drawing', { stage: scene?.stage, issue: scene?.finalIssue,
    requests: requests.map(({ durationMs, boardPhase, outputTokens, status }) =>
      ({ durationMs, boardPhase, outputTokens, status })) });
  assert.ok(scene?.finalized && scene.conclusion?.quote, 'Missing sourced final drawing');
  const answer = extractAnswerText(turn);
  const sources = [scene.conclusion, ...scene.points || [], ...scene.flow?.nodes || [], ...scene.evidenceRows || []];
  assert.ok(sources.every(item => item.quote && answer.includes(item.quote)), 'Quote not found in final public prose');
  assert.ok(requests.length, 'Missing automatic drawing request');
  const answeredAt = turn.payload.startedAt + turn.payload.durationMs;
  for (const request of requests) {
    assert.equal(request.boardPhase, 'final');
    assert.equal(request.providerId + '/' + request.modelId, drawing);
    assert.ok(request.startedAt >= answeredAt, 'Artist ran before the main answer was complete');
  }
  return requests.map(({ startedAt, durationMs, boardPhase, outputTokens, status }) =>
    ({ afterAnswerMs: startedAt - answeredAt, durationMs, boardPhase, outputTokens, status }));
}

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
    const timing = window.boardTiming = { main, board, changes: [] };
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
      if (payload.liveSketch && (!payload.liveSketch.opening || payload.liveSketch.fromAnswer)) timing.premature = true;
      if (payload.toolCalls?.length) timing.tool ??= elapsed();
      if (content?.trim()) timing.text ??= elapsed();
    });
    let prev = '';
    function tick() {
      const el = document.querySelector('.turn-surface .board-sketch');
      if (timing.steer && document.querySelector('.ink-supplement')) timing.supplement ??= elapsed();
      if (el?.querySelector('.sketch-brief, .board-question-map, .sketch-question-full')) timing.brief ??= elapsed();
      if (document.querySelector('.board-narration')) timing.narration ??= elapsed();
      if (el) {
        if (el.dataset.finishing) timing.finishing ??= elapsed();
        if (el.dataset.finalized && el.querySelector('.board-conclusion-card')) timing.final ??= elapsed();
        const mark = {
          stage: el.dataset.stage,
          points: el.querySelectorAll('[data-zone=claims] details').length,
          checks: el.querySelectorAll('[data-check]').length,
        };
        const key = JSON.stringify(mark);
        if (prev !== key) timing.changes.push({ ms: elapsed(), ...mark });
        prev = key;
      }
      clock.textContent = '实测  /  ' + (elapsed() / 1000).toFixed(1) + ' s';
      agent.textContent = main + '   ·   ' + (timing.done || timing.finishing || timing.final ? '回答完成'
        : timing.text ? '正文输出中' : timing.supplement ? '补充已提交' : '等待正文');
      artist.textContent = timing.final ? board + '   ·   已定稿' : timing.finishing ? board + '   ·   正在图解'
        : timing.narration ? '进展旁白' : timing.brief ? '本地展示提问' : '等待画板';
      requestAnimationFrame(tick);
    }
    tick();
  }, { id: thread.id, top: clip.y + 16, left: clip.x + 84, main: model.split('/')[1], board: drawing.split('/')[1] });
  const start = performance.now();
  await call('teamThreadDispatch', thread.id, { trigger: 'initial' });
  let sent = false;
  let turn;
  let nextCheck = 0;
  let last = '';
  let done = 0;
  let sawAnswer = false;
  while (true) {
    const ms = Math.round(performance.now() - start);
    if (ms >= nextCheck && await page.locator('.turn-heading:hover').count()) await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(frames, String(ms).padStart(6, '0') + '.png'), scale: 'css', clip });
    if (steer && !sent && !done && await page.evaluate(() => window.boardTiming.brief && !window.boardTiming.done)) {
      sent = true;
      const editor = page.getByLabel('画板追问与指令');
      await editor.click();
      await editor.fill(revise ? '更正一下，短片 B 的剪辑从 7 分钟改为 2 分钟，B 是 (2,2,6)，其他条件不变。'
        : '加一个限制，短片 A 必须排在第一位。');
      await page.evaluate(() => { window.boardTiming.steer = window.boardElapsed(); });
      await editor.press('Enter');
      await page.mouse.move(0, 0);
    }
    if (ms >= nextCheck && !done) {
      nextCheck = ms + 440;
      turn = (await call('teamThreadGet', thread.id)).events.findLast(e => e.kind === 'agent_turn');
      if (!turn) continue;
      assert.ok(!turn.payload.error && !turn.payload.stopped, 'Main model failed');
      const sketch = turn.payload.boardSketch;
      if (turn.resolved) {
        await page.evaluate(() => { window.boardTiming.done ??= window.boardElapsed(); });
        if (sketch?.finalIssue || (sawAnswer && !sketch?.finishing && !sketch?.finalized)) break;
        sawAnswer = true;
        if (sketch?.finalized && !done) {
          await page.locator('.board-sketch[data-finalized] .board-conclusion-card').waitFor();
          done = ms;
        }
      }
      const info = JSON.stringify({ answered: turn.resolved, stage: sketch?.stage, points: sketch?.points?.length });
      if (info !== last) console.log(ms, info);
      last = info;
    }
    if (done && ms > done + 3400) break;
    await page.waitForTimeout(35);
  }
  const report = await page.evaluate(() => window.boardTiming);
  const save = () => writeFile(path.join(output, 'timing.json'), JSON.stringify({ rounds: [report] }, null, 2));
  await save();
  report.calls = await verifyFinalDrawing(call, turn, drawing);
  await save();
  assert.ok(report.brief != null && !report.premature, 'The live board should show the local question only');
  assert.ok(report.final && done, 'Final drawing did not render');
  assert.equal(turn.payload.model, model);
  if (steer) {
    assert.ok(report.supplement && turn.payload.finalSteerRequestId, 'Expected a supplement in the same turn');
    assert.match(turn.content, revise ? /\b24\b/ : /\b30\b/);
    assert.equal(await page.locator('.turn-surface').count(), 1);
  }
  if (revise) assert.ok(report.brief <= report.steer && report.steer <= report.supplement && report.supplement < report.final);
  await page.locator('.turn-surface .board-sketch[data-finalized] .board-conclusion-card').waitFor();
  assert.ok(await page.locator('.turn-surface .board-sketch[data-finalized] .board-conclusion-card').evaluate(el => {
    const box = el.getBoundingClientRect();
    const surface = el.closest('.turn-surface').getBoundingClientRect();
    return box.top >= surface.top && box.top < surface.bottom;
  }), 'The finished diagram must land on its conclusion');

  // Reload the stored scene without another model call and inspect a narrow layout.
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const sheet = page.locator('.turn-surface .board-sketch[data-finalized]');
  const project = page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).first();
  const card = page.locator('.spatial-board-card').filter({ hasText: title }).first();
  await sheet.or(project).or(card).first().waitFor();
  if (!await sheet.isVisible()) {
    if (!await card.isVisible() && await project.isVisible()) await project.click();
    await sheet.or(card).first().waitFor();
    if (!await sheet.isVisible()) await card.click();
  }
  await sheet.locator('.board-conclusion-card').waitFor();
  if (analysis && turn.payload.boardSketch.checks?.length) {
    const check = sheet.locator('.sketch-check').first();
    await check.locator('summary').click();
    await check.locator('div').waitFor();
    await check.locator('summary').click();
  }
  report.overflow = await sheet.evaluate(async sheet => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.reducedMotion = 'true';
    sheet.style.width = '472px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return sheet.scrollWidth - sheet.clientWidth;
  });
  await sheet.screenshot({ path: path.join(output, 'narrow.png'), animations: 'disabled' });
  await save();
  assert.ok(report.overflow <= 1, 'Narrow layout overflows');
  console.log(report);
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
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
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
