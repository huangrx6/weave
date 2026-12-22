// Paid opt-in. Capture the actual Electron view, counting DOM changes and
// public answer events only. No provider payloads or private text in the report.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBoard, verifyFinalDrawing } from './board-live-recording.mjs';

export async function recordLiveBoard(options) {
  const { page, call, output, model, drawing } = options;
  const prompts = ['数学中和AI中，cos都代表什么，有什么作用', '为什么高维向量余弦相似度会集中在 0 附近？'];
  const { thread, frames, bounds } = await openBoard({
    ...options, height: 1120, title: '从余弦到高维空间', prompt: prompts[0], theme: 'light',
  });
  const clip = { x: Math.round(bounds.x + bounds.width / 2 - 530), y: 0, width: 1060, height: 1120 };
  await page.evaluate(({ id, x, main, board }) => {
    const start = performance.now();
    const badge = document.createElement('div');
    badge.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;font:14px system-ui;font-variant-numeric:tabular-nums;display:flex;justify-content:space-between;background:var(--dialog-surface);color:var(--text-2);border-bottom:1px solid var(--divider);padding:12px 32px;box-sizing:border-box;width:1060px;top:0;left:' + x + 'px';
    const clock = document.createElement('span'), solver = document.createElement('span'), artist = document.createElement('span');
    artist.style.color = 'var(--wb-blue)';
    badge.append(clock, solver, artist);
    document.body.append(badge);
    const elapsed = window.boardElapsed = () => Math.round(performance.now() - start);
    const rounds = window.qaRounds = [];
    const ids = new Set();
    window.beginRound = () => rounds.push({ start: elapsed(), changes: [] });
    window.piApi.onTeamStateChanged(e => {
      if (e.id !== id || !e.streamEvent || !rounds.length) return;
      const { id: turnId, payload, content } = e.streamEvent;
      ids.add(turnId);
      if (ids.size !== rounds.length) return;
      const t = rounds.at(-1);
      if (payload.liveSketch && (!payload.liveSketch.opening || payload.liveSketch.fromAnswer)) t.premature = true;
      if (content?.trim()) t.text ??= elapsed();
    });
    function tick() {
      const t = rounds.at(-1);
      if (t) {
        const surface = document.querySelectorAll('.turn-surface')[rounds.length - 1];
        const el = surface?.querySelector('.board-sketch');
        if (el?.querySelector('.sketch-brief, .board-question-map, .sketch-question-full')) t.brief ??= elapsed();
        if (surface?.querySelector('.board-narration')) t.narration ??= elapsed();
        const stage = el?.dataset.stage;
        const checks = el?.querySelectorAll('[data-check]').length || 0;
        const points = el?.querySelectorAll('[data-zone=claims] details').length || 0;
        if (checks) t.firstCheck ??= elapsed();
        if (points) t.firstPoint ??= elapsed();
        if (el?.dataset.finishing) t.finishing ??= elapsed();
        if (el?.dataset.finalized && el.querySelector('.board-conclusion-card')) t.final ??= elapsed();
        const last = t.changes.at(-1);
        if (stage !== last?.stage || checks !== last?.checks || points !== last?.points) t.changes.push({ ms: elapsed(), stage, checks, points });
        clock.textContent = '第 ' + rounds.length + ' 轮   /   ' + ((elapsed() - t.start) / 1000).toFixed(1) + ' s';
        solver.textContent = main + '  ·  ' + (t.done || t.finishing || t.final ? '已回答' : t.text ? '正在回答' : '等待正文');
        artist.textContent = t.final ? board + '  ·  已定稿' : t.finishing ? board + '  ·  正在图解'
          : t.narration ? '进展旁白' : t.brief ? '本地展示提问' : '等待画板';
      }
      requestAnimationFrame(tick);
    }
    tick();
  }, { id: thread.id, x: clip.x, main: model.split('/')[1], board: drawing.split('/')[1] });
  const capture = async () => {
    const ms = await page.evaluate(() => window.boardElapsed());
    await page.screenshot({ path: path.join(frames, String(ms).padStart(6, '0') + '.png'), scale: 'css', clip });
    await page.waitForTimeout(35);
  };
  const hold = async duration => {
    const start = performance.now();
    while (performance.now() - start < duration) await capture();
  };
  const calls = [];
  for (const [index, prompt] of prompts.entries()) {
    if (index) {
      const editor = page.getByLabel('画板追问与指令');
      await editor.click();
      await editor.fill(prompt);
      await hold(1000);
      await page.evaluate(() => window.beginRound());
      await editor.press('Enter');
      await page.mouse.move(0, 0);
    } else {
      await page.evaluate(() => window.beginRound());
      await call('teamThreadDispatch', thread.id, { trigger: 'initial' });
    }
    const start = performance.now();
    let info, previous, poll = 0;
    while (performance.now() - start < 160000) {
      await capture();
      if (performance.now() < poll) continue;
      poll = performance.now() + 350;
      // This is a math demonstration. Reject any optional request to run a local command.
      const deny = page.locator('.confirm-native-dialog').getByRole('button', { name: '取消', exact: true });
      if (await deny.isVisible()) await deny.click();
      info = await page.evaluate(async ({ id, index }) => {
        const turn = (await window.piApi.teamThreadGet(id)).events.filter(e => e.kind === 'agent_turn')[index];
        if (!turn) return {};
        const t = window.qaRounds[index];
        if (turn.content?.trim()) t.text ??= window.boardElapsed();
        if (turn.resolved) t.done ??= window.boardElapsed();
        const s = turn.payload.boardSketch || turn.payload.liveSketch;
        return { id: turn.id, state: [!!turn.payload.error, !!t.text, !!t.done, s?.nodes?.length, s?.checks?.length, s?.points?.length,
          !!s?.finishing, !!s?.finalized, !!t.final], openui: /\x60{3}openui|root\s*=\s*Card\(/i.test(turn.content),
          error: !!turn.payload.error, saved: !!s?.finalized && turn.resolved, visible: !!t.final,
          failed: !!s?.finalIssue };
      }, { id: thread.id, index });
      if (previous !== JSON.stringify(info.state)) {
        previous = JSON.stringify(info.state);
        console.log(index + 1, Math.round(performance.now() - start), previous);
      }
      if (info.error || (info.visible && info.saved) || info.failed) break;
    }
    const turn = (await call('teamThreadGet', thread.id)).events.find(e => e.id === info.id);
    calls.push(await verifyFinalDrawing(call, turn, drawing));
    console.log(calls.at(-1));
    await hold(2100);
    const surface = page.locator('.turn-surface').nth(index);
    const visible = await surface.evaluate(el => {
      const scroll = el.querySelector('.turn-content-scroll').getBoundingClientRect();
      const result = el.querySelector('.board-conclusion-card')?.getBoundingClientRect();
      return result && result.top >= scroll.top - 1 && result.bottom <= scroll.bottom + 1;
    });
    if (!visible && info.saved) {
      console.log('Scrolling to the conclusion');
      await surface.locator('.board-conclusion-card').evaluate(el => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      await hold(1800);
    }
    const rounds = await page.evaluate(() => window.qaRounds);
    await writeFile(path.join(output, 'timing.json'), JSON.stringify({ prompts, model, drawing, rounds, calls }, null, 2));
    assert.ok(info.saved && info.visible, 'Final drawing must be both stored and visible');
    assert.equal(info.openui, false);
    assert.ok(rounds[index].brief != null && !rounds[index].premature, 'Expected a local question before the final drawing');
    const scroll = surface.locator('.turn-content-scroll');
    await scroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'smooth' }));
    await hold(750);
    const buttons = surface.locator('.sketch-experiment button');
    const n = await buttons.count();
    if (turn.payload.boardSketch.checks?.length) {
      assert.equal(n, turn.payload.boardSketch.checks.length);
      assert.equal(await buttons.first().getAttribute('data-check'), index ? 'spread' : 'cos');
      for (const k of new Set([0, n - 1])) {
        await buttons.nth(k).click({ timeout: 3500 });
        assert.equal(await buttons.nth(k).getAttribute('aria-pressed'), 'true');
        await page.mouse.move(0, 0);
        await hold(1300);
      }
    }
    await scroll.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }));
    await hold(1600);
  }
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const final = page.locator('.turn-surface .board-sketch[data-finalized]');
  const project = page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).first();
  const card = page.locator('.spatial-board-card').filter({ hasText: '从余弦到高维空间' }).first();
  await final.first().or(project).or(card).first().waitFor();
  if (!await final.count()) {
    if (!await card.isVisible() && await project.isVisible()) await project.click();
    if (!await final.count()) await card.click();
  }
  await final.nth(1).waitFor();
  console.log('Both final boards restored.');
}
