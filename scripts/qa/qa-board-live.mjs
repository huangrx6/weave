// One fresh Weave turn per invocation. Read the actual question on stdin.
// Fail closed on missing input, account, usage receipt or desktop. No replay.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stdin } from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import electron from 'electron';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { chromium } from 'playwright-core';
import { extractAnswerText } from '../../electron/main/domains/team/board-answer.cjs';

if (!process.argv.includes('--real') || stdin.isTTY) throw Error('Supply a new question via stdin and --real to send it to the development model.');
stdin.setEncoding('utf8');
let input = '';
for await (const chunk of stdin) input += chunk;
const prompt = input.trim();
assert.ok(prompt && prompt.length <= 8000, 'One non-empty question is required');
await mkdir('.qa', { recursive: true });
const out = await mkdtemp(path.resolve('.qa/board-real-'));
const record = process.argv.includes('--record');
const capture = record || process.argv.includes('--capture');
const profile = path.join(out, 'profile');
const cwd = path.join(profile, 'WeaveQA');
const title = path.basename(out);
let app, proc;
try {
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  Object.assign(process.env, { PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), PI_WORKSPACE: cwd });
  delete process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.PI_STUDIO_DEV;
  const { getStudioDatabase, closeStudioDatabase } = await import('../../electron/main/core/studio-db.cjs');
  const studio = getStudioDatabase();
  const { db } = studio;
  let model;
  try {
    // Select only the enabled development default. SQLite copies encrypted
    // records directly. The harness never receives a credential or history.
    db.prepare('ATTACH DATABASE ? AS dev').run('file:' + path.join(os.homedir(), '.weave-dev/weave.sqlite') + '?mode=ro');
    model = db.prepare("SELECT json_extract(value,'$') AS ref FROM dev.weave_settings WHERE key='studio.models.defaultModelRef'").get()?.ref;
    assert.ok(model?.includes('/'), 'A development model must be configured');
    const provider = model.slice(0, model.indexOf('/'));
    const copy = (table, where, ...args) => {
      const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name).join(',');
      return db.prepare('INSERT OR REPLACE INTO ' + table + ' SELECT ' + columns + ' FROM dev.' + table + ' WHERE ' + where).run(...args).changes;
    };
    assert.equal(copy('weave_model_providers', 'id=? AND enabled=1', provider), 1);
    assert.equal(copy('weave_model_catalog', 'provider_id=? AND model_id=? AND enabled=1', provider, model.slice(provider.length + 1)), 1);
    assert.ok(copy('weave_credentials', "provider_id=? AND json_extract(value,'$.format')='safeStorage-v1'", provider));
    if (provider === 'opencode-go') copy('weave_secret_values', "name='OPENCODE_GO_API_KEY' AND json_extract(value,'$.format')='safeStorage-v1'");
    db.exec('DETACH DATABASE dev');
    studio.upsertWorkspace({ cwd, name: 'WeaveQA' });
    studio.setSetting('studio.models.defaultModelRef', model);
    studio.setSetting('studio.teamSettings.v1', { boardAutoDraw: true, boardModelRef: 'local', boardAutoImage: false });
  } finally {
    closeStudioDatabase();
  }
  console.log({ model, capture: capture ? out : false });
  proc = spawn(electron, ['.', '--remote-debugging-port=0'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((resolve, reject) => {
    proc.stderr.on('data', d => {
      const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/.exec(String(d));
      if (match) resolve(match[1]);
    });
    proc.once('exit', () => reject(Error('Desktop exited')));
    setTimeout(() => reject(Error('Desktop timeout')), 20000).unref();
  });
  app = await chromium.connectOverCDP(ws);
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    page = app.contexts()[0].pages().find(p => p.url().startsWith('file:') && p.url().includes('/renderer/index.html'));
    if (!page) await wait(200);
  }
  assert.ok(page, 'Build the local renderer first');
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  const call = (key, ...args) => page.evaluate(([key, args]) => window.piApi[key](...args), [key, args]);
  await page.locator('.spatial-shell').waitFor();
  assert.equal((await call('teamSettings')).boardModelRef, 'local');
  const thread = await call('teamThreadCreate', cwd, { title, prompt, engineId: 'pi-studio', model,
    isolation: 'workspace', autoStart: false });
  assert.equal(thread.model, model);
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'WeaveQA' }).first().click();
  await page.locator('.spatial-board-card').filter({ hasText: title }).first().click();
  const card = page.locator('.turn-surface').first();
  await card.waitFor();
  await page.mouse.move(0, 0);
  await page.evaluate(([id, question]) => {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const stats = window.qaLive = { packets: 0, frames: 0, changes: [] };
    const off = window.piApi.onTeamStateChanged(event => {
      if (event.id !== id || !event.streamEvent) return;
      const { content, payload } = event.streamEvent;
      stats.packets++;
      // Observe transitions, never collect the contents of a reasoning step.
      const kind = payload.steps?.at(-1)?.kind;
      if (kind === 'thinking') stats.thinkingMs ??= elapsed();
      if (['thinking', 'tool', 'text'].includes(kind)) {
        stats.phases ??= [];
        if (stats.phases.at(-1)?.kind !== kind) stats.phases.push({ kind, ms: elapsed() });
      }
      if (payload.steps?.some(s => s.kind === 'text')) stats.textMs ??= elapsed();
      if (content?.trim()) stats.contentMs ??= elapsed();
    });
    // DOM insertion and a visible result can be several frames apart,
    // especially while the canvas follows the tail of a long answer.
    function visible(el) {
      if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const r = el.getBoundingClientRect();
      const v = el.closest('.turn-content-scroll')?.getBoundingClientRect();
      return Math.min(innerHeight, v?.bottom ?? innerHeight, r.bottom) > Math.max(0, v?.top ?? 0, r.top)
        && Math.min(innerWidth, v?.right ?? innerWidth, r.right) > Math.max(0, v?.left ?? 0, r.left);
    }
    let last, raf;
    function tick() {
      const article = document.querySelector('.turn-surface .board-reading');
      if (article) {
        const live = !!article.dataset.live;
        const views = Array.from(article.querySelectorAll('.paper-region'), el => el.dataset.diagram);
        const size = article.querySelector('.reading-answer-body')?.innerText.trim().length || 0;
        const paper = article.querySelector('.board-paper');
        if (live && visible(paper)) stats.paperMs ??= elapsed();
        const focus = article.querySelector('.board-question-map[data-kind="focus"]');
        if (live && !stats.question && visible(focus)) {
          const labels = [...focus.querySelectorAll('li > span')].map(el => el.textContent.trim());
          const normalized = s => s.replace(/[\s`*_~\\]/gu, '');
          const body = normalized(question);
          stats.question = { count: labels.length, missing: labels.filter(s => !s || !body.includes(normalized(s))).length };
        }
        if (live && visible(article.closest('.turn-surface')?.querySelector('[role="timer"]'))) stats.timerMs ??= elapsed();
        if (live) {
          if (article.querySelector('.board-narration')) stats.narrationMs ??= elapsed();
          const paragraphs = [...article.querySelectorAll('.reading-answer-body,.paper-paragraph')].filter(n => n.innerText.trim());
          if (paragraphs.length) stats.proseMs ??= elapsed();
          if (paragraphs.some(visible)) stats.proseVisibleMs ??= elapsed();
          const figures = [...article.querySelectorAll('.paper-region:has(.cast-quote)')];
          if (figures.length) stats.figureMs ??= elapsed();
          if (figures.some(visible)) stats.figureVisibleMs ??= elapsed();
        }
        if (live && article.innerText.length !== last) { stats.frames++; last = article.innerText.length; }
        const topics = article.querySelectorAll('.board-outline button').length;
        if (topics) stats.outlineMs ??= elapsed();
        const state = (live ? 'live' : 'end') + '/' + views.join(',') + (size ? '/text' : '') + (topics ? '/chapters-' + topics : '');
        if (stats.changes.at(-1)?.state !== state) stats.changes.push({ ms: elapsed(), state });
      }
      raf = requestAnimationFrame(tick);
    }
    tick();
    window.endLiveCheck = () => { off?.(); cancelAnimationFrame(raf); return stats; };
  }, [thread.id, prompt]);
  const frames = path.join(out, 'frames');
  if (record) await mkdir(frames);
  const began = Date.now();
  const writeFrame = async () => {
    if (record) await card.screenshot({ path: path.join(frames, String(Date.now() - began).padStart(7, '0') + '.png'),
      scale: 'css', timeout: 5000 });
  };
  console.log('dispatch');
  await call('teamThreadDispatch', thread.id, { trigger: 'initial' });
  const deadline = Date.now() + 180000;
  const shots = new Set();
  let turn, nextPoll = 0, declined = 0;
  while (Date.now() < deadline) {
    await wait(record ? 95 : 220);
    // A stream update can replace the prompt between a visibility check
    // and a click. Deny the current dialog synchronously, never grant access.
    const denied = await page.evaluate(() => {
      const cancel = document.querySelector('.confirm-native-dialog button.confirm-cancel');
      if (!cancel || !cancel.getClientRects().length || cancel.disabled) return false;
      cancel.click();
      return true;
    });
    if (denied) {
      declined++;
      continue;
    }
    await writeFrame();
    if (Date.now() < nextPoll) continue;
    nextPoll = Date.now() + 340;
    turn = await page.evaluate(async id => {
      const detail = await window.piApi.teamThreadGet(id);
      const event = detail.events.findLast(e => e.kind === 'agent_turn');
      if (!event?.resolved) return;
      const { steps, finalContent, error } = event.payload;
      return { id: event.id, resolved: true, content: event.content, payload: { finalContent, error: !!error,
        steps: steps?.map(s => s.kind === 'text' ? { kind: s.kind, text: s.text } : { kind: s.kind }) } };
    }, thread.id);
    if (turn?.resolved) break;
    if (capture) {
      const phase = await page.evaluate(() => window.qaLive.figureVisibleMs ? 'illustrated' : window.qaLive.proseVisibleMs ? 'writing'
        : window.qaLive.timerMs ? 'waiting' : window.qaLive.paperMs ? 'opening' : '');
      if (phase && !shots.has(phase)) {
        shots.add(phase);
        await card.screenshot({ path: path.join(out, phase + '.png'), timeout: 4000, scale: 'css' });
      }
    }
  }
  assert.ok(turn?.resolved, 'No completed live turn');
  await page.locator('.turn-surface .board-reading[data-live]').first().waitFor({state:'hidden'});
  await page.waitForTimeout(650);
  await writeFrame();
  const stats = await page.evaluate(() => window.endLiveCheck());
  const { items } = await call('usageTurnRequests', { boardEventId: turn.id });
  const receipts = items.map(({ providerId, modelId, sourceKind, startedAt, durationMs, status, inputTokens, outputTokens, ttftMs }) =>
    ({ providerId, modelId, sourceKind, offsetMs: startedAt - began, durationMs, status, inputTokens, outputTokens, ttftMs }));
  const answer = extractAnswerText(turn);
  const view = await card.evaluate(el => {
    const diagrams = [...el.querySelectorAll('.paper-region')].map(d => d.dataset.diagram);
    const chapters = el.querySelectorAll('.board-outline button').length;
    const overflow = [...el.querySelectorAll('.board-outline,.board-outline button,.cast-art,.paper-region,.cast-pairs,.board-question-map')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    const decision = !!el.querySelector('.ink-decision');
    const scrollTop = el.querySelector('.turn-content-scroll')?.scrollTop;
    const choices = [...el.querySelectorAll('.ink-decision .ink-options button')];
    const labeled = choices.length > 1 && choices.every((button, i) => {
      const raw = button.getAttribute('aria-label') || '';
      return raw[0] === String.fromCharCode(65 + i) && /^[A-Z][.)．、）]\s+\S/u.test(raw);
    });
    const choiceErrors = choices.filter(button => {
      const displayed = [...button.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('').trim();
      const raw = button.getAttribute('aria-label') || '';
      return displayed !== (labeled ? raw.slice(2) : raw).trim();
    }).length;
    const drawnHeadings = [...el.querySelectorAll('.paper-region:has(.cast-title[data-chapter-level])')];
    const doubleNumbers = drawnHeadings.filter(d => d.querySelector('.paper-index')?.textContent.trim()).length;
    return { diagrams, chapters, overflow, decision, choices: choices.length, labeled, choiceErrors, scrollTop, drawnHeadings: drawnHeadings.length, doubleNumbers };
  });
  console.log(JSON.stringify({ stats, receipts, declined, view, answerChars: answer.length,
    thinkingSteps: turn.payload.steps?.filter(s => s.kind === 'thinking').length, errors }));
  assert.ok(!turn.payload.error && answer, 'Model did not return a public answer');
  assert.ok(receipts.some(r => r.sourceKind === 'conversation' && r.status === 'done' && r.outputTokens > 0), 'No fresh usage receipt');
  assert.ok(receipts.every(r => r.offsetMs >= 0 && r.providerId + '/' + r.modelId === model), 'Unexpected model or stale receipt');
  assert.equal(receipts.filter(r => r.sourceKind === 'diagram').length, 0);
  if (capture) await card.screenshot({ path: path.join(out, 'final.png'), scale: 'css' });
  if (process.argv.includes('--public')) console.log(answer);
  assert.equal(errors.length, 0);
  assert.ok(stats.packets > 0 && stats.changes.some(c => c.state.startsWith('live/')), 'Missing live update');
  assert.deepEqual(view.overflow, []);
  if (stats.question) assert.ok(stats.question.count >= 2 && !stats.question.missing, 'Opening branch not found in the actual question');
  assert.equal(view.choiceErrors, 0, 'Displayed choice lost text or repeated its letter');
  assert.equal(view.doubleNumbers, 0, 'An illustrated heading has a second numbering system');
  if (stats.figureMs && !view.diagrams.length) {
    // The model may have withdrawn a draft or superseded an interim update.
    console.warn('Review required: compare the illustrated stage against the final public text.');
    process.exitCode = 2;
  }
  // Match the text actually displayed on this paper. Never preselect the
  // topic, number of chapters, type of figure or expected wording.
  const labels = await card.locator('.paper-region:has(.cast-quote) :is(.cast-entry-text,.cast-pairs > li,.explain-caption) > strong, .board-outline button')
    .evaluateAll(els => els.map(el => el.getAttribute('aria-label') || [...el.childNodes]
      .filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('').trim()).filter(Boolean));
  const normalize = s => s.replace(/[\s\x60*_~\\]/gu, '');
  // Compare the reader-facing text of Markdown, including list items
  // whose source still has numbering, table delimiters and link targets.
  const plain = node => node.children ? node.children.map(plain).join('') : node.value || '';
  const document = unified().use(remarkParse).use(remarkGfm).parse(answer);
  const body = normalize(plain(document));
  const missing = labels.filter(name => !body.includes(normalize(name)));
  console.log({ checkedLabels: labels.length, unmatchedLabels: missing.length });
  assert.equal(missing.length, 0, 'Visible labels must occur in the final public answer');
  if (view.chapters) {
    const last = card.locator('.board-outline button').last();
    await card.locator('.turn-content-scroll').evaluateAll(els => els.forEach(el => { el.scrollTop = 0; }));
    await page.waitForTimeout(250);
    if (capture) await card.screenshot({ path: path.join(out, 'outline.png'), scale: 'css' });
    const title = await last.getAttribute('aria-label');
    await last.click();
    await page.waitForFunction(title => document.activeElement?.textContent?.trim() === title
      && document.activeElement.matches('h1,h2,h3,[data-chapter-level]'), title, { timeout: 3500 });
    await page.waitForTimeout(240);
    const reached = await card.evaluate(el => {
      const v = el.querySelector('.turn-content-scroll')?.getBoundingClientRect();
      const h = document.activeElement?.getBoundingClientRect();
      return !!(v && h && h.bottom > v.top && h.top < v.bottom);
    });
    assert.ok(reached, 'Selected chapter must enter the scroll viewport');
    if (capture) await card.screenshot({ path: path.join(out, 'jump.png'), scale: 'css' });
  }
  const quotes = card.locator('.paper-region .cast-quote');
  const count = await quotes.count();
  const attributes = await card.locator('.cast-subjects').evaluateAll(tables => tables.map(table =>
    [...table.querySelectorAll('.cast-entry-text')].map(el => ({
      label: el.querySelector('strong').textContent,
      fields: [...el.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]),
    }))));
  if (attributes.length) {
    const tables = document.children.filter(node => node.type === 'table').map(table =>
      table.children.map(row => row.children.map(cell => normalize(plain(cell)))));
    for (const subjects of attributes) {
      assert.ok(tables.some(([columns, ...rows]) => rows.length === subjects.length && subjects.every(({ label, fields }, i) =>
        normalize(label) === rows[i][0] && fields.length + 1 === columns.length && rows[i].length === columns.length
        && fields.every(([name, text], j) => normalize(name) === columns[j + 1] && normalize(text) === rows[i][j + 1])
      )), 'Subject, column name or value does not match the public table');
    }
    console.log({ checkedSubjects: attributes.flat().length });
    if (capture) {
      await card.locator('.cast-subjects').first().scrollIntoViewIfNeeded();
      await card.screenshot({ path: path.join(out, 'subjects.png'), scale: 'css' });
    }
  }
  for (let i = 0; i < count; i++) {
    const quote = quotes.nth(i);
    const button = quote.locator('summary').first();
    await button.click();
    const content = quote.locator('.markdown').first();
    await content.waitFor({ state: 'visible' });
    if (capture && i === 0) await card.screenshot({ path: path.join(out, 'evidence.png'), scale: 'css' });
    const displayed = normalize(await content.innerText());
    assert.ok(displayed && body.includes(displayed), 'Unmatched public citation ' + (i + 1));
    const play = quote.getByRole('button', { name: '从这里播放' });
    if (i === 0 && await play.count()) {
      await play.click();
      const player = card.locator('.board-cast[aria-label="手绘讲解"]');
      await player.getByRole('button', { name: '暂停讲解' }).click();
      await player.getByRole('button', { name: '继续讲解' }).waitFor();
      if (await player.locator('.cast-list-focus').count()) {
        const active = player.locator('.cast-list-focus strong').first();
        const holding = normalize(await active.innerText());
        assert.ok(holding && displayed.includes(holding), 'Paused item lost the citation');
        await page.waitForTimeout(300);
        assert.equal(normalize(await active.innerText()), holding);
      }
      if (capture) await card.screenshot({ path: path.join(out, 'paused.png'), scale: 'css' });
      await player.getByRole('button', { name: '收起讲解' }).click();
      await player.waitFor({ state: 'detached' });
      assert.ok(await play.evaluate(el => el === document.activeElement), 'Focus must return to the original citation');
      assert.ok(await content.isVisible());
      console.log('Playback paused and returned to its original open citation');
    }
    await button.click();
  }
  console.log({ checkedCitations: count });
  assert.equal(errors.length, 0);
} finally {
  await app?.close().catch(() => {});
  if (proc?.exitCode === null && proc.signalCode === null) {
    const stopped = once(proc, 'exit');
    proc.kill('SIGTERM');
    await Promise.race([stopped, wait(3000)]);
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGKILL'); await stopped; }
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  if (!capture) await rm(out, { recursive: true, force: true });
}
