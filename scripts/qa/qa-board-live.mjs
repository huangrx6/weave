// One fresh Weave turn per invocation. Supply only trusted input on stdin:
// this temporary workspace uses Full Access, not an OS sandbox.
// Fail closed on missing input, account, usage receipt or desktop. No replay.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stdin } from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { chromium } from 'playwright-core';
import { extractAnswerText } from '../../electron/main/domains/team/board-answer.cjs';
import { protectMarkdownMath, decodeMathCodeToken } from '../../web/src/shared/markdown/markdown-math.ts';

if (!process.argv.includes('--real') || stdin.isTTY) throw Error('Supply a new question via stdin and --real to send it to the development model.');
stdin.setEncoding('utf8');
let input = '';
for await (const chunk of stdin) input += chunk;
const prompt = input.trim();
assert.ok(prompt && prompt.length <= 8000, 'One non-empty question is required');
await mkdir('.qa', { recursive: true });
const out = await mkdtemp(path.resolve('.qa/board-real-'));
const record = process.argv.includes('--record');
const boardNativeDrawing = !process.argv.includes('--plain');
const readBack = process.argv.includes('--read-back');
const readSource = process.argv.includes('--read-source');
const inspectMap = process.argv.includes('--inspect-map');
const inspectGraphClick = process.argv.includes('--inspect-graph-click');
const inspectGraph = process.argv.includes('--inspect-graph') || inspectGraphClick;
const inspectRoute = process.argv.includes('--inspect-route');
const inspectTable = process.argv.includes('--inspect-table');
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
    studio.setSetting('studio.teamSettings.v1', { boardNativeDrawing, boardAutoDraw: true, boardModelRef: 'local', boardAutoImage: false });
  } finally {
    closeStudioDatabase();
  }
  console.log({ model, capture: capture ? out : false });
  const visible = process.argv.includes('--visible');
  const args = ['scripts/qa/fixtures/board-desktop.cjs', '--remote-debugging-port=0'];
  if (!visible) args.push('--weave-qa-hidden');
  proc = spawn(electron, args, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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
  assert.equal((await call('teamSettings')).boardNativeDrawing, boardNativeDrawing);
  await call('modeSet', { scope: 'workspace', cwd, mode: 'full' });
  const thread = await call('teamThreadCreate', cwd, { title, prompt, engineId: 'pi-studio', model,
    permissionMode: 'full_auto', isolation: 'workspace', autoStart: false });
  assert.equal(thread.model, model);
  assert.equal(thread.permissionMode, 'full_auto');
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
  // A locator screenshot can briefly composite its crop over the visible
  // page. Read the native surface instead, without changing the viewport.
  async function captureCard({ path: file, afterLayout = false } = {}) {
    // Native capture reads the last composited frame. After a programmatic
    // jump, allow the new frame to paint without mutating the viewport.
    if (afterLayout) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve()))));
    const box = file && await card.boundingBox();
    if (file) assert.ok(box);
    const rect = box && Object.fromEntries(Object.entries(box).map(([key, n]) => [key, Math.round(n)]));
    const reply = once(proc, 'message', { signal: AbortSignal.timeout(5000) });
    proc.send({ file, rect });
    const [result] = await reply;
    if (result.error) throw Error(result.error);
    return result;
  }
  console.log(await captureCard());
  const policy = await call('permissionPolicyGet', { cwd });
  assert.equal(policy.effectiveScope, 'workspace');
  assert.equal(policy.mode, 'full');
  console.log({ workspaceMode: policy.mode, threadMode: thread.permissionMode });
  await page.mouse.move(0, 0);
  await page.evaluate(([id, question, readBack, inspectTable, readSource, inspectMap]) => {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const stats = window.qaLive = { packets: 0, frames: 0, changes: [] };
    const writtenFields = new Map();
    window.checkWrittenFields = tables => {
      const missing = [...writtenFields.values()].filter(({ column, name, subject }) =>
        !tables.some(([headers, ...rows]) => headers[column] === name &&
          (!subject || rows.some(row => row[0] === subject))));
      const result = { checked: writtenFields.size, missing: missing.length };
      writtenFields.clear();
      delete window.checkWrittenFields;
      return result;
    };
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
      if (content?.trim()) {
        stats.contentMs ??= elapsed();
        const last = payload.steps?.at(-1);
        if (last?.kind === 'text' && /^ {0,3}(?:`{3,}|~{3,})weave[ \t]*\r?\n[^\n]*?(?:→|↔|->)[^\n]+\n/imu.test(last.text)) {
          stats.nativeLineMs ??= elapsed();
        }
        const chunks = stats.textChunks ??= [];
        const size = content.length;
        if (chunks.at(-1)?.size !== size && chunks.length < 250) chunks.push({ size, ms: elapsed() });
      }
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
    let last, raf, bookmark, stroke, focusWord, movement, disclosure, opening, guideBeforeWork, branches;
    const artFor = node => {
      const owner = node.closest('.answer-trunk, .answer-fan li, .cast-entry-text');
      const art = (owner?.matches('.cast-entry-text') ? owner.parentElement : owner)
        ?.querySelector('[data-illustration],.board-doodle,.board-scene');
      return art?.dataset.illustration ?? art?.dataset.object ?? art?.classList[0];
    };
    // A list's box can stay put while its first readable character moves.
    // Only retain geometry and layout roles, never the matching strings.
    const firstInk = (node, rect) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let t; (t = walker.nextNode());) {
        const i = t.data.search(/\S/u);
        if (i < 0) continue;
        range.setStart(t, i);
        range.setEnd(t, i + 1);
        const glyph = range.getBoundingClientRect();
        if (glyph.height && glyph.width) return glyph.left;
      }
      return rect.left;
    };
    const measureInk = (meter, prev, next, finish = false) => {
      const dx = Math.round(next.ink - prev.ink);
      const field = finish ? 'finishInkShift' : 'inkShift';
      meter[field] = Math.max(meter[field] ?? 0, Math.abs(dx));
      if (Math.abs(dx) < 12) return;
      const events = meter.inkEvents ??= [];
      events.push({ ms: elapsed(), finish, from: prev.role, to: next.role, dx, dy: Math.round(next.y - prev.y) });
      events.sort((a,b) => Math.abs(b.dx) - Math.abs(a.dx));
      if (events.length > 10) events.pop();
    };
    // Follow the same visible text between frames. Separate paper reflow
    // from actual viewport movement. Neither the words nor traces leave QA.
    const measureReading = (article, host, live) => {
      if (!host || !article.closest('.turn-surface')) return;
      const box = host.getBoundingClientRect();
      if (!box.height) return;
      const top = host.scrollTop;
      const marks = new Map();
      const meter = stats.motion ??= { frames: 0, paired: 0, jump: 0, horizontal: 0, reflow: 0, scroll: 0,
        large: 0, retreat: 0, finish: 0, writing: 0, laneDelta: 0 };
      const lane = article.querySelector('.board-writing');
      const writing = lane?.offsetHeight;
      if (lane && visible(lane)) {
        if (!lane.querySelector('.board-thought')) {
          meter.writing++;
          if (lane.textContent.trim()) meter.firstInk ??= elapsed();
        }
      }
      const sampling = live && host.hasAttribute('data-follow') && !!stats.textMs;
      const settling = !live && (movement?.sampling || movement?.settling);
      const guide = article.querySelector('.board-guide');
      const guideHeight = guide?.offsetHeight ?? 0;
      const paperHeight = article.offsetHeight;
      const layout = [...article.children].map(c => c.classList[0] || c.tagName).join('/');
      // A sticky guide and the live pen can hide text whose rect still
      // intersects the scrollport. Track the actually readable band too.
      const start = guide && getComputedStyle(guide).position === 'sticky'
        ? Math.max(box.top, guide.getBoundingClientRect().bottom) : box.top;
      const end = lane ? Math.min(box.bottom, lane.getBoundingClientRect().top) : box.bottom;
      if (sampling || settling) {
        if (sampling) meter.frames++;
        const nodes = article.querySelectorAll('.reading-answer-body .markdown > :is(p,h1,h2,h3,ul,ol),.paper-paragraph .markdown > :is(p,h1,h2,h3,ul,ol),.answer-drawing [data-excerpt],.paper-region .cast-title,.paper-region .cast-entry-text, .markdown pre code, .markdown tbody tr, .answer-graph text');
        for (const n of nodes) {
          const rect = n.getBoundingClientRect();
          if (!rect.height || rect.top < box.top || rect.top >= box.bottom || n.closest('details')) continue;
          const key = n.textContent.trim().slice(0,24);
          if (key.length >= 4) marks.set(key, marks.has(key) ? null : {
            readable: rect.top >= start && rect.top + 8 <= end,
            y: (rect.top - box.top) * host.offsetHeight / box.height,
            x: (rect.left - box.left) * host.offsetWidth / box.width,
            ink: (firstInk(n, rect) - box.left) * host.offsetWidth / box.width,
            art: artFor(n),
            reason: !!n.closest('.cast-reasons'),
            role: [n.closest('[data-relation]')?.dataset.relation,
              n.closest('.answer-trunk,.answer-twig,.cast-title,.cast-entry-text,.markdown')?.classList[0], n.localName].filter(Boolean).join('/'),
          });
        }
      }
      if (movement?.sampling && sampling) {
        const delta = top - movement.top;
        meter.scroll = Math.max(meter.scroll, Math.abs(delta));
        if (delta < -8) meter.retreat++;
        if (writing && movement.writing) meter.laneDelta = Math.max(meter.laneDelta, Math.abs(writing - movement.writing));
        let peak = 0, down = 0, paired = 0;
        let role;
        for (const [k, point] of marks) {
          const prior = movement.marks.get(k);
          if (!prior || !point) continue;
          meter.paired++;
          if (point.reason && prior.role === 'markdown/p' && Math.abs(point.ink - prior.ink) > 12) {
            meter.reasonShifts = (meter.reasonShifts ?? 0) + 1;
          }
          if (point.readable && prior.readable) {
            paired++;
            if (point.role === 'fork/strong' && prior.role !== point.role) {
              const entry = meter.branchTitles ??= { count: 0, up: 0, down: 0 };
              const shift = Math.round(point.y - prior.y);
              entry.count++;
              entry.up = Math.max(entry.up, -shift);
              entry.down = Math.max(entry.down, shift);
            }
            if (point.y - prior.y > down) {
              down = Math.round(point.y - prior.y);
              role = point.role;
            }
          }
          if (prior.art && point.art && prior.role === point.role) {
            meter.artPairs = (meter.artPairs ?? 0) + 1;
            if (prior.art !== point.art) meter.artChanges = (meter.artChanges ?? 0) + 1;
          }
          measureInk(meter, prior, point);
          peak = Math.max(peak, Math.abs(point.y - prior.y));
          meter.horizontal = Math.max(meter.horizontal, Math.round(Math.abs(point.x - prior.x)));
          meter.reflow = Math.max(meter.reflow, Math.round(Math.abs(point.y - prior.y + delta)));
        }
        meter.readablePairs = (meter.readablePairs ?? 0) + paired;
        meter.backslide = Math.max(meter.backslide ?? 0, down);
        if (down > 8) meter.reversals = (meter.reversals ?? 0) + 1;
        if (delta < -8 || down > 8) {
          const retreats = meter.retreats ??= [];
          if (retreats.length < 12) retreats.push({ ms: elapsed(), delta, down, paired, role,
            paper: paperHeight - movement.paperHeight, guide: guideHeight - movement.guideHeight,
            change: layout === movement.layout ? undefined : movement.layout + ' → ' + layout,
            gap: host.scrollHeight - host.clientHeight - top });
        }
        if (peak > 56) {
          meter.large++;
          const peaks = meter.events ??= [];
          if (delta < -host.clientHeight) meter.pageRetreats = (meter.pageRetreats ?? 0) + 1;
          if (peaks.length < 12) peaks.push({ ms: elapsed(), top, delta, shift: Math.round(peak),
            layout: [...article.children].map(c => c.className.split(' ')[0] + '/' + c.offsetHeight).join(' ') });
        }
        meter.jump = Math.max(meter.jump, Math.round(peak));
      }
      if (movement?.sampling && !live) {
        meter.finish = Math.abs(top - movement.top);
        const shifts = [];
        const handover = meter.handover = {
          scroll: top - movement.top, height: host.clientHeight - movement.height,
          guide: guideHeight - movement.guideHeight, paper: paperHeight - movement.paperHeight,
          lastFollow: (movement.followTop ?? movement.top) - movement.top,
          writing: movement.writing, gap: host.scrollHeight - host.clientHeight - top,
          visible: 0, lost: 0, positions: [],
        };
        for (const [key, prev] of movement.marks) {
          if (!prev?.readable) continue;
          const point = marks.get(key);
          if (!point?.readable) { handover.lost++; continue; }
          handover.visible++;
          const dy = Math.round(point.y - prev.y);
          const entry = { from: prev.role, to: point.role, y: Math.round(prev.y), dy,
            afterFollow: Math.round(point.y - prev.y + handover.lastFollow) };
          handover.positions.push(entry);
        }
        handover.positions.sort((a, b) => Math.abs(b.dy) - Math.abs(a.dy));
        handover.positions.length = Math.min(8, handover.positions.length);
        for (const [key, point] of marks) {
          const prev = movement.marks.get(key);
          if (point && prev) shifts.push(Math.round(Math.abs(point.y - prev.y)));
          if (point && prev) measureInk(meter, prev, point, true);
        }
        meter.finishMatches = shifts.length;
        if (shifts.length) meter.finishShift = Math.max(...shifts);
      }
      if (settling && !movement.sampling) {
        const body = host.querySelector('.board-paper .paper-illustrations, .reading-answer-body .answer-drawing');
        if (body && body.offsetHeight) {
          const finish = meter.ending ??= { travel: 0, backward: 0 };
          finish.travel += top - movement.top;
          finish.backward = Math.max(finish.backward, movement.top - top);
          finish.remaining = Math.round((body.getBoundingClientRect().bottom - box.bottom) * host.offsetHeight / box.height);
        }
        let peak = 0;
        for (const [key, point] of marks) {
          const prev = movement.marks.get(key);
          if (point && prev) peak = Math.max(peak, Math.abs(point.y - prev.y));
        }
        meter.settleFrames = (meter.settleFrames ?? 0) + 1;
        meter.settleJump = Math.max(meter.settleJump ?? 0, Math.round(peak));
      }
      movement = { sampling, settling, top, marks, writing, paperHeight, guideHeight, layout, height: host.clientHeight };
    };
    const observed = { trace: new Set(), resumedTrace: new Set() };
    const growingFans = new WeakMap();
    const firstCases = new Map();
    const firstDirections = new Map();
    const firstActions = new Map();
    const pendingHeadings = new Map();
    const graphElements = new WeakSet();
    const previousNodes = new WeakMap();
    let tickId = 0;
    let firstEight, mapRead;
    const trailSamples = [];
    const input = new AbortController();
    for (const name of ['wheel', 'pointerdown', 'keydown']) {
      document.addEventListener(name, event => {
        if (event.isTrusted && stats.readBack && event.target.closest?.('.turn-surface')) {
          stats.readBack.readerInput ??= { type: name, ms: elapsed() };
        }
      }, { capture: true, passive: true, signal: input.signal });
    }
    // BoardTurn may advance after this probe in the same animation frame.
    // Observe the actual reached position before the live page is removed.
    let watched;
    const reached = new MutationObserver(() => {
      const host = watched.closest('.turn-content-scroll[data-follow]');
      if (movement?.sampling && watched.dataset.live && host) movement.followTop = host.scrollTop;
    });
    input.signal.addEventListener('abort', () => reached.disconnect());
    const nativeRows = new Map();
    function tick() {
      tickId++;
      const article = document.querySelector('.turn-surface .board-reading');
      if (article) {
        if (article !== watched) {
          reached.disconnect();
          watched = article;
          reached.observe(article, { attributes: true, attributeFilter: ['style'] });
        }
        const live = !!article.dataset.live;
        const diagrams = article.querySelectorAll('.answer-ink');
        if (diagrams.length || stats.native) {
          const metric = stats.native ??= { steps: [], frames: 0, changed: 0, shifted: 0, gaps: 0 };
          const count = article.querySelectorAll('.answer-ink .ink-wire').length;
          if (metric.steps.at(-1)?.count !== count) metric.steps.push({ count, ms: elapsed(), live });
          if (!count) metric.gaps++;
          if (!metric.visibleMs && visible(article.querySelector('.answer-ink .ink-wire'))) metric.visibleMs = elapsed();
          metric.frames++;
          diagrams.forEach(fig => {
            const at = fig.closest('.native-diagram').nextElementSibling.dataset.answerAt;
            fig.querySelectorAll('.ink-stop').forEach((row, i) => {
              const key = at + '/' + i;
              const old = nativeRows.get(key);
              const y = row.getBoundingClientRect().top - fig.getBoundingClientRect().top;
              if (old) {
                if (old.row !== row) metric.changed++;
                metric.shifted = Math.max(metric.shifted, Math.abs(old.y - y));
              }
              nativeRows.set(key, { row, y });
            });
          });
        }
        const regions = [...article.querySelectorAll('.paper-region')];
        const views = regions.map(el => el.dataset.diagram);
        if (live) for (const row of article.querySelectorAll(':is(.decision-preview,.answer-decision) li:last-child:not(:has(.decision-then))')) {
          const fork = row.closest('figure');
          const key = fork.nextElementSibling.dataset.answerAt + '/' + fork.querySelectorAll('li').length;
          if (pendingHeadings.has(key)) continue;
          const heading = row.querySelector('.decision-when [data-excerpt]');
          if (heading) pendingHeadings.set(key, { heading, width: fork.clientWidth,
            offset: heading.getBoundingClientRect().left - fork.getBoundingClientRect().left });
        }
        if (live) for (const fork of article.querySelectorAll('.answer-decision')) {
          const key = fork.nextElementSibling.dataset.answerAt;
          const decisions = stats.decisions ??= {};
          const state = decisions[key] ??= { firstMs: elapsed(), frames: 0, visible: 0, sizes: [], gaps: 0, mounts: 0, shift: 0 };
          const count = fork.querySelectorAll('.decision-tip').length;
          if (pendingHeadings.size && state.sizes.at(-1) !== count) {
            const headings = fork.querySelectorAll('li:has(.decision-then) .decision-when [data-excerpt]');
            headings.forEach((heading, i) => {
              const id = key + '/' + (i + 1);
              const prior = pendingHeadings.get(id);
              if (!prior) return;
              pendingHeadings.delete(id);
              if (prior.width !== fork.clientWidth) return;
              const offset = heading.getBoundingClientRect().left - fork.getBoundingClientRect().left;
              const meter = state.headings ??= { paired: 0, replaced: 0, shift: 0 };
              meter.paired++;
              if (heading !== prior.heading) meter.replaced++;
              meter.shift = Math.max(meter.shift, Math.round(Math.abs(offset - prior.offset)));
            });
          }
          const first = fork.querySelector('li');
          const step = first.querySelector('.decision-step [data-excerpt]');
          if (step) {
            const steps = fork.querySelectorAll('.decision-step').length;
            const sizes = state.steps ??= [];
            const previous = firstActions.get(key);
            if (sizes.at(-1) !== steps || previous?.step !== step) {
              const offset = step.getBoundingClientRect().left - fork.getBoundingClientRect().left;
              if (previous && previous.width === fork.clientWidth) {
                if (previous.step !== step) state.actionRemounts = (state.actionRemounts ?? 0) + 1;
                state.actionShift = Math.max(state.actionShift ?? 0, Math.round(Math.abs(previous.offset - offset)));
              }
              firstActions.set(key, { step, offset, width: fork.clientWidth });
              sizes.push(steps);
            }
          }
          const last = firstDirections.get(key);
          if (last?.first !== first) state.mounts++;
          if (state.frames && state.lastTick < tickId - 1) state.gaps++;
          state.lastTick = tickId;
          if (last?.count !== count || last.first !== first || last.width !== fork.clientWidth) {
            const row = first.getBoundingClientRect(), box = fork.getBoundingClientRect();
            const left = row.left - box.left, top = row.top - box.top;
            if (last && last.width === fork.clientWidth && last.count < count)
              state.shift = Math.max(state.shift, Math.round(Math.hypot(left - last.left, top - last.top)));
            firstDirections.set(key, { first, count, left, top, width: fork.clientWidth });
          }
          state.frames++;
          if (visible(fork)) state.visible++;
          if (state.sizes.at(-1) !== count) state.sizes.push(count);
        }
        if (live) for (const sheet of article.querySelectorAll('.answer-graph')) {
          const graphs = stats.graphs ??= {};
          // Two diagrams of the same type may grow independently.
          const at = sheet.nextElementSibling?.dataset.answerAt;
          const group = graphs[sheet.dataset.graph] ??= {};
          const seen = group[at] ??= { firstMs: elapsed(), frames: 0, visible: 0, mounts: 0, gaps: 0, sizes: [] };
          if (!graphElements.has(sheet)) {
            seen.mounts++;
            (seen.parents ??= []).push({ ms: elapsed(), paper: !!sheet.closest('.paper-paragraph') });
            graphElements.add(sheet);
          }
          if (seen.frames && seen.lastTick < tickId - 1) seen.gaps++;
          seen.lastTick = tickId;
          seen.frames++;
          if (visible(sheet)) seen.visible++;
          const size = sheet.querySelectorAll('[data-edge]').length;
          if (seen.sizes.at(-1) !== size) seen.sizes.push(size);
          if (sheet.hasAttribute('data-associations') && !sheet.hasAttribute('data-fit')) {
            const paper = sheet.getBoundingClientRect();
            const nodes = [...sheet.querySelectorAll('.relation-subject')].map(node => {
              const b = node.getBoundingClientRect();
              return { node, x: b.left - paper.left, y: b.top - paper.top };
            });
            const prev = previousNodes.get(sheet);
            const count = sheet.querySelectorAll('.relation-row').length;
            if (prev && prev.width === paper.width && count > prev.count) {
              if (nodes.length < prev.nodes.length) seen.lostEndpoints = true;
              const motion = seen.motion ??= { checked: 0, replaced: 0, maxShift: 0 };
              for (const [i, a] of prev.nodes.entries()) {
                motion.checked++;
                const b = nodes[i];
                if (!b) { motion.replaced++; continue; }
                if (a.node !== b.node) motion.replaced++;
                motion.maxShift = Math.max(motion.maxShift, Math.round(Math.hypot(a.x - b.x, a.y - b.y)));
              }
            }
            previousNodes.set(sheet, { width: paper.width, nodes, count });
          } else previousNodes.delete(sheet);
        }
        if (live) stats.peakDrawings = Math.max(stats.peakDrawings ?? 0, views.length);
        if (live && !stats.ninth && regions.length === 8) firstEight = regions;
        if (live && !stats.ninth && regions.length > 8) {
          stats.ninth = { ms: elapsed(), retained: firstEight?.filter((el, i) => regions[i] === el).length };
        }
        // Follow a source offset across renders. A WeakMap keyed only by
        // the drawing wouldn't detect a replacement of the entire drawing.
        if (live && stats.reasons) for (const [start, sample] of Object.entries(stats.reasons)) {
          if (!article.contains(firstCases.get(start)?.block)) sample.gaps = (sample.gaps ?? 0) + 1;
        }
        if (live) for (const block of article.querySelectorAll('.paper-region :is(.cast-cases, .cast-reasons)')) {
          const reason = block.hasAttribute('data-reason-start');
          const start = reason ? block.dataset.reasonStart : block.dataset.caseSource;
          const row = block.querySelector(reason ? ':scope > li' : 'tbody tr');
          const sample = (stats[reason ? 'reasons' : 'cases'] ??= {})[start] ??=
            { first: elapsed(), count: 0, mounts: 0, replaced: 0, shift: 0 };
          if (visible(row)) sample.visible ??= elapsed();
          const last = firstCases.get(start);
          if (last?.block !== block) sample.mounts++;
          const count = reason ? block.childElementCount : block.querySelectorAll('tbody tr').length;
          if (last?.row === row && sample.count === count) continue;
          const box = block.getBoundingClientRect();
          const first = row.querySelector(reason ? '.cast-entry-text' : '.cast-response').getBoundingClientRect();
          const x = first.left - box.left, y = first.top - box.top;
          if (last && count >= sample.count) {
            if (last.row !== row) sample.replaced++;
            if (last.width === box.width) sample.shift = Math.max(sample.shift, Math.hypot(last.x - x, last.y - y));
          }
          sample.count = count;
          firstCases.set(start, { block, row, x, y, width: box.width });
        }
        if (live) for (const link of article.querySelectorAll('.paper-region .cast-walk .cast-return')) {
          const meter = stats.stepRoutes ??= { first: elapsed(), visible: 0, drawn: 0 };
          if (visible(link)) {
            meter.visible++;
            meter.firstVisible ??= elapsed();
            if (visible(link.closest('[data-step]').querySelector('.cast-loop path'))) meter.drawn++;
          }
        }
        if (live) for (const fan of article.querySelectorAll('.paper-region :is(.answer-fan, .cast-topics, .cast-walk)')) {
          const count = (fan.matches('ul,ol') ? fan : fan.querySelector('ul')).childElementCount;
          const row = fan.querySelector('li [data-excerpt], li .cast-entry-text');
          if (!row) continue;
          const lastFan = growingFans.get(fan);
          if (lastFan?.count === count) continue;
          const rect = row.getBoundingClientRect();
          const ink = firstInk(row, rect) - fan.getBoundingClientRect().left;
          if (lastFan && count > lastFan.count && lastFan.width === fan.clientWidth) {
            const meter = stats.fanGrowth ??= { updates: 0, fromOne: 0, shift: 0, replaced: 0 };
            meter.updates++;
            if (fan.matches('ol')) meter.ordered = (meter.ordered ?? 0) + 1;
            if (lastFan.count === 1) meter.fromOne++;
            if (lastFan.row !== row) meter.replaced++;
            meter.shift = Math.max(meter.shift, Math.round(Math.abs(ink - lastFan.ink)));
          }
          growingFans.set(fan, { count, row, ink, width: fan.clientWidth });
        }
        if (live) for (const block of article.querySelectorAll('.paper-region .cast-continuation pre')) {
          const meter = stats.listCode ??= { samples: 0, visible: 0, overflow: 0 };
          meter.samples++;
          if (visible(block)) meter.visible++;
          const row = block.closest('li');
          if (row.scrollWidth > row.clientWidth + 1) meter.overflow++;
        }
        const paths = article.querySelectorAll('.answer-grove:has(> [data-relation="path"], > .answer-decision) > .answer-reference[data-answer-at]');
        if (paths.length) {
          const meter = stats.inlinePaths ??= { frames: 0, visible: 0, duplicates: 0 };
          meter.frames++;
          if ([...paths].some(path => visible(path.parentElement))) meter.visible++;
          // The same words may occur in different chapters. Compare source
          // positions within this answer, never labels or earlier tool turns.
          if (regions.some(({ dataset: { pathStart } }) => pathStart != null && [...paths].some(({ dataset }) =>
            Number(pathStart) >= Number(dataset.answerAt) && Number(pathStart) < Number(dataset.answerEnd))))
            meter.duplicates++;
        }
        const size = article.querySelector('.reading-answer-body')?.innerText.trim().length || 0;
        // Distinguish a transient empty code shell from a real first
        // line and from a procedure that was first painted as code.
        if (live) {
          const code = article.querySelector(':is(.reading-answer-body,.paper-paragraph) pre code:not(details code)');
          const directions = article.querySelector('.answer-decision');
          const pen = article.querySelector('.board-writing:not(.board-writing-thought)');
          const top = article.querySelector('.board-question-map');
          const stage = directions ? 'directions' : article.querySelector('.decision-preview') ? 'preface'
            : code ? (code.textContent.trim() ? 'code' : 'empty')
            : size ? 'prose' : pen?.textContent.trim() ? 'pen' : top ? 'opening' : 'other';
          const sequence = stats.firstPaper ??= [];
          if (sequence.length < 24 && sequence.at(-1)?.stage !== stage) {
            sequence.push({ stage, ms: elapsed(), ink: Boolean(pen?.textContent.trim()), question: visible(top) });
          }
          if (code && !directions && visible(code)) {
            if (!code.textContent.trim()) stats.emptyCodeFrames = (stats.emptyCodeFrames ?? 0) + 1;
            if (code.textContent.includes('→')) stats.plainArrowFrames = (stats.plainArrowFrames ?? 0) + 1;
          }
        }
        const paper = article.querySelector('.board-paper');
        const overview = article.querySelector('.answer-map');
        const trail = article.querySelector('.guide-trail');
        if (visible(trail)) {
          const meter = stats.trail ??= { frames: 0, changes: 0, paired: 0, errors: 0, replacedMap: 0 };
          meter.frames++;
          const labels = [...trail.querySelectorAll(':scope > [data-start]')];
          if (labels.length === 2) meter.paired++;
          if (overview) meter.replacedMap++;
          if (!live || !trail.closest('[data-follow]') || visible(overview) || !labels.length ||
            trail.scrollWidth > trail.clientWidth + 1 || labels.some(el =>
              !visible(el.querySelector('svg')) || !visible(el.lastElementChild) ||
              el.scrollWidth > el.clientWidth + 1)) meter.errors++;
          const points = labels.map(el => ({
            start: Number(el.dataset.start), end: Number(el.dataset.end),
            label: el.lastElementChild.lastElementChild.textContent,
            ordinal: Number(el.dataset.ordinal || 0),
          }));
          const current = points.at(-1);
          if (overview?.dataset.kind === 'comparison') {
            meter.afterTable = (meter.afterTable ?? 0) + 1;
            if (current.start <= Number(overview.dataset.start) || stats.inspect) meter.errors++;
          }
          if (current?.ordinal) {
            const row = article.querySelector('.board-paper .paper-region:last-of-type .cast-walk > li:last-child');
            const notes = row?.querySelectorAll('.cast-step-notes > li').length;
            if (notes && row.querySelector('.cast-milestone')?.textContent === String(current.ordinal) &&
              row.querySelector('.cast-entry-text > strong')?.textContent === current.label.replace(/[：:]$/u, '')) {
              const observed = meter.children ??= [];
              if (observed.at(-1)?.start !== current.start || observed.at(-1)?.notes !== notes) {
                observed.push({ start: current.start, notes });
              }
            }
          }
          if (JSON.stringify(points) !== JSON.stringify(trailSamples.at(-1))) {
            meter.changes++;
            trailSamples.push(points);
          }
        }
        if (live) {
          const paths = [...article.querySelectorAll('.board-wave figure')].filter(f =>
            visible(f.querySelector('.wave-in')) && visible(f.querySelector('.wave-out')) && visible(f.querySelector('b')));
          if (paths.length && paths.length !== stats.waves?.at(-1)?.actions.length) {
            (stats.waves ??= []).push({ ms: elapsed(), actions: paths.map(f => f.dataset.path) });
          }
          const count = [...article.querySelectorAll('.board-scene')].filter(el =>
            !el.closest('.board-thought,.board-question-map,.board-outline') && visible(el)).length;
          if (count && count !== stats.scenes?.at(-1)?.count) (stats.scenes ??= []).push({ ms: elapsed(), count });
        }
        if (live && overview) {
          stats.mapMs ??= elapsed();
          const paired = overview.hasAttribute('data-stacked');
          const selector = paired ? '.comparison-spread button:last-child '
            : overview.dataset.kind === 'topics' ? '.topic-half:last-child button:last-child ' : '';
          if ([...overview.querySelectorAll(selector + '.map-label')].every(visible)) {
            stats.mapVisibleMs ??= elapsed();
            if (overview.dataset.kind === 'topics') {
              const sizes = stats.topicSizes ??= [];
              const count = overview.querySelectorAll('.topic-half button').length;
              if (sizes.at(-1)?.count !== count) sizes.push({ count, ms: elapsed(), form: overview.dataset.form });
            }
            if (overview.dataset.kind === 'tradeoffs') {
              const updates = stats.tradeoffs ??= [];
              const sides = overview.querySelectorAll('.trade-side').length;
              const rows = overview.querySelectorAll('.trade-side:first-child .trade-fact').length;
              const lead = visible(overview.querySelector('.map-thesis [data-map-text]'));
              const values = [...overview.querySelectorAll('.trade-fact:last-child > [data-map-text]')];
              const facts = values.length === sides && values.every(visible);
              const prior = updates.at(-1);
              if (prior?.sides !== sides || prior.rows !== rows || prior.lead !== lead || prior.facts !== facts) {
                updates.push({ ms: elapsed(), sides, rows, facts, lead });
              }
            }
            if (overview.dataset.kind === 'comparison') {
              stats.comparisonMs ??= elapsed();
              if (article.querySelector(`.answer-table-link[data-start="${overview.dataset.start}"]`)) {
                stats.tableLinkMs ??= elapsed();
              }
              const footprints = [...overview.querySelectorAll('.comparison-footprint')];
              if (footprints.length && footprints.every(visible)) stats.footprintsVisibleMs ??= elapsed();
              const tracks = [...overview.querySelectorAll('.comparison-measure')];
              if (tracks.length && tracks.every(visible)) stats.scaleVisibleMs ??= elapsed();
              const seen = stats.comparisonRows ??= [];
              const start = Number(overview.dataset.start);
              const lastPage = article.querySelector('.answer-pages button:last-child');
              if (!bookmark && !stats.inspect && lastPage?.dataset.table && Number(lastPage.dataset.table) !== start) stats.wrongPage = true;
              const rowCount = overview.dataset.across === 'true'
                ? overview.querySelectorAll('.comparison-axes button').length
                : overview.querySelectorAll('.comparison-spread button').length;
              const buttons = [...overview.querySelectorAll('.comparison-axes button')];
              const active = buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true');
              const measured = buttons.findIndex(b => b.hasAttribute('data-measured'));
              if (measured >= 0 && active !== measured && !bookmark && !stats.inspect) stats.unexpectedAxis = true;
              if (seen.at(-1)?.rowCount !== rowCount || seen.at(-1)?.active !== active || seen.at(-1)?.start !== start) {
                seen.push({ ms: elapsed(), start, rowCount, active, measured,
                  guide: overview.closest('.board-guide')?.offsetHeight });
              }
              if (!paired && overview.closest('[data-follow]')) {
                for (const icon of overview.querySelectorAll('.comparison-subject')) {
                  const title = icon.nextElementSibling;
                  if (!title?.matches('.map-label')) continue;
                  const a = icon.getBoundingClientRect(), b = title.getBoundingClientRect();
                  if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 &&
                    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) stats.titleOverlap = true;
                }
              }
              const facts = [...overview.querySelectorAll(selector + '.comparison-value')];
              if (!facts.length || facts.some(f => !f.getClientRects().length)) stats.hiddenValues = true;
              if (facts.length && facts.every(visible)) stats.comparisonValuesMs ??= elapsed();
              if (inspectTable && !stats.inspect && !lastPage && facts.some(visible)) {
                const button = overview.querySelector(selector + '.comparison-value')?.closest('button');
                if (button) {
                  stats.inspect = { start, active, at: elapsed() };
                  button.click();
                }
              }
            }
            const host = overview.closest('.turn-content-scroll');
            if (host) stats.maxMapFraction = Math.max(stats.maxMapFraction || 0,
              overview.getBoundingClientRect().height / host.getBoundingClientRect().height);
          }
        }
        if (stats.inspect && article.querySelector('.answer-pages button[data-table]')) {
          const current = article.querySelector('.answer-comparison');
          const axis = current && [...current.querySelectorAll('.comparison-axes button')]
            .findIndex(b => b.getAttribute('aria-pressed') === 'true');
          if (!current || Number(current.dataset.start) !== stats.inspect.start || axis !== stats.inspect.active ||
            !current.querySelector('td[data-exact]')) stats.inspect.lost = true;
          const cell = current?.querySelector('td[data-exact]');
          if (cell) {
            const viewport = current.closest('.turn-content-scroll').getBoundingClientRect();
            const clip = cell.closest('.comparison-source').getBoundingClientRect();
            const head = cell.closest('table').querySelector('thead th').getBoundingClientRect();
            const rect = cell.getBoundingClientRect();
            const inside = Math.min(viewport.bottom, clip.bottom, rect.bottom) > Math.max(viewport.top, head.bottom, rect.top)
              && Math.min(viewport.right, clip.right, rect.right) > Math.max(viewport.left, head.right, rect.left);
            if (!inside) stats.inspect.offscreenSince ??= elapsed();
            else delete stats.inspect.offscreenSince;
            if (elapsed() - stats.inspect.offscreenSince > 100) stats.inspect.displaced = true;
            stats.inspect.visible = inside;
          }
          stats.inspect.heldUntil = elapsed();
        }
        const thought = article.querySelector('.board-thought');
        const prior = article.querySelector('.board-prior');
        if (prior && !live) stats.stalePassage = true;
        if (prior && live) {
          const carry = stats.prior ??= { ms: elapsed(), frames: 0, visible: 0 };
          carry.frames++;
          if (visible(prior)) carry.visible++;
        }
        if (thought && !live) stats.staleThought = true;
        const ink = thought?.querySelector('.thought-stroke');
        if (live && stats.phases?.at(-1)?.kind === 'thinking' && visible(thought)) {
          const phase = stats.textMs || stats.contentMs || stats.phases.some(s => s.kind === 'tool')
            ? 'resumedTrace' : 'trace';
          const trace = stats[phase] ??= { firstMs: elapsed(), strokes: 0, highlights: 0, terms: 0, missing: 0 };
          const missing = reason => {
            trace.missing++;
            const causes = trace.causes ??= {};
            causes[reason] = (causes[reason] ?? 0) + 1;
          };
          for (const mark of thought.querySelectorAll('.thought-relation')) {
            if (!visible(mark)) continue;
            const caption = mark.parentElement.querySelector('span')?.textContent;
            if (!caption || !question.includes(caption)) missing('relation');
            const marks = trace.relations ??= {};
            marks[mark.dataset.relation] ??= elapsed();
          }
          for (const scene of thought.querySelectorAll('.board-scene')) {
            if (!visible(scene)) continue;
            const words = JSON.parse(scene.dataset.words);
            const label = scene.parentElement.querySelector('span').textContent;
            if (!words.every(word => question.includes(word) && label.includes(word))) missing('scene');
            trace.sceneMs ??= elapsed();
          }
          const d = visible(ink) && ink.getAttribute('d');
          if (d && d !== stroke) {
            trace.strokes++;
            trace.lastMs = elapsed();
            stroke = d;
          }
          for (const label of thought.querySelectorAll('li > span')) {
            if (!visible(label) || observed[phase].has(label.textContent)) continue;
            if (!label.textContent || !question.includes(label.textContent)) missing('term');
            observed[phase].add(label.textContent);
          }
          trace.terms = observed[phase].size;
          const word = thought.querySelector('li[data-current] > span');
          if (visible(word) && focusWord !== word.textContent) {
            focusWord = word.textContent;
            trace.highlights++;
            trace.linkMs ??= elapsed();
          }
          const anchors = [...article.querySelectorAll('.board-question-map [data-current] > :is(span,code)')];
          if (anchors.length > 1) missing('multipleAnchors');
          if (visible(anchors[0]) && visible(word)) {
            const anchor = anchors[0].textContent;
            if (!anchor || !question.includes(anchor) || !(anchor.includes(word.textContent) || word.textContent.includes(anchor))) missing('anchor');
            trace.anchorMs ??= elapsed();
          }
          if (thought.scrollWidth > thought.clientWidth + 1) trace.overflow = true;
        }
        if (live && [...article.querySelectorAll('.answer-tree,.answer-fan,.answer-list-map,.answer-decision,.answer-scenes')].some(visible)) stats.branchVisibleMs ??= elapsed();
        if (live && visible(paper)) stats.paperMs ??= elapsed();
        const focus = article.querySelector('.board-question-map:is([data-kind="focus"],[data-kind="compare"],[data-kind="puzzle"],[data-kind="options"])');
        if (live && focus && !stats.questionScenes) {
          const scenes = [...focus.querySelectorAll('.board-scene')].filter(visible);
          if (scenes.length) stats.questionScenes = {
            count: scenes.length,
            errors: scenes.filter(el => el.dataset.effect || !JSON.parse(el.dataset.words).every(term =>
              question.includes(term) && el.parentElement.textContent.includes(term))).length,
          };
        }
        if (live && !stats.question && visible(focus)) {
          const labels = [...focus.querySelectorAll('li > span,.question-stop > span')].map(el => el.textContent.trim());
          if (focus.dataset.kind === 'focus') branches = labels.slice();
          const subjects = [...focus.querySelectorAll('.question-subjects [role=listitem] > span')];
          if (subjects.length) {
            let at = 0;
            stats.subjects = { count: subjects.length, errors: 0, highlights: 0 };
            for (const el of subjects) {
              const name = el.textContent.trim();
              const index = question.indexOf(name, at);
              if (index < at || !visible(el) || el.parentElement.scrollWidth > el.parentElement.clientWidth + 1)
                stats.subjects.errors++;
              at = index + name.length;
              labels.push(name);
            }
          }
          const normalized = s => s.replace(/[\s`*_~\\]/gu, '');
          const body = normalized(question);
          stats.question = { kind: focus.dataset.kind, count: labels.length, missing: labels.filter(s => !s || !body.includes(normalized(s))).length };
          const quantities = [...focus.querySelectorAll('.question-quantity')];
          if (quantities.length) {
            const checks = stats.quantities = { count: quantities.length, scaled: 0, errors: 0 };
            for (const item of quantities) {
              if (!question.includes(item.textContent) || item.scrollWidth > item.clientWidth + 1) checks.errors++;
            }
            for (const chart of focus.querySelectorAll('li > .question-scale')) {
              const items = [...chart.parentElement.querySelectorAll('.question-quantity[data-scale]')];
              const values = items.map(el => parseFloat(el.textContent));
              const units = new Set(items.map(el => el.textContent.replace(/^\d+(?:\.\d+)?\s*/u, '')));
              if (units.size !== 1 || items.length < 2) checks.errors++;
              const bars = [...chart.querySelectorAll('rect')].map(el => el.getBoundingClientRect());
              const height = Math.max(...bars.map(b => b.height));
              if (!height || bars.length !== items.length) checks.errors++;
              bars.forEach((bar, i) => {
                if (Math.abs(bar.height - height * values[i] / Math.max(...values)) > 1
                  || (i && bar.left < bars[i - 1].right)) checks.errors++;
                checks.scaled++;
              });
            }
          }
        }
        if (live && visible(article.closest('.turn-surface')?.querySelector('[role="timer"]'))) stats.timerMs ??= elapsed();
        if (live) {
          if (article.querySelector('.board-paper .cast-activity')) stats.inlineActivity = true;
          // A short public aside can precede a tool call by just a few
          // frames. Observe the actual question node through that handoff.
          const questionMap = article.querySelector('.board-question-map');
          const lane = article.querySelector('.board-writing');
          const narration = article.querySelector('.board-narration');
          const guide = article.querySelector('.board-guide');
          const field = lane?.querySelector('.writing-field');
          if (visible(field)) {
            const columns = stats.cellWriting ??= { frames: 0, columns: [], errors: 0 };
            const column = Number(field.dataset.column);
            columns.frames++;
            if (!columns.columns.includes(column)) columns.columns.push(column);
            const name = field.lastElementChild.textContent;
            const subject = field.childElementCount > 1 ? field.firstElementChild.textContent : '';
            writtenFields.set(JSON.stringify([column, name, subject]), { column, name, subject });
            const ink = lane.querySelector(':scope > div');
            if (!field.textContent.trim() || !visible(ink) || lane.scrollWidth > lane.clientWidth + 1 ||
              field.getBoundingClientRect().right > ink.getBoundingClientRect().left) columns.errors++;
          }
          const outline = guide?.querySelector('.board-outline');
          if (visible(outline) && getComputedStyle(outline).position === 'absolute') {
            const tab = guide.querySelector('.comparison-axes button[aria-pressed=true]');
            if (visible(tab)) {
              const ribbon = stats.axisNav ??= { frames: 0, errors: 0 };
              ribbon.frames++;
              if (tab.getBoundingClientRect().right > outline.getBoundingClientRect().left ||
                outline.scrollWidth > outline.clientWidth + 1) ribbon.errors++;
              for (const button of outline.querySelectorAll('button')) {
                const rect = button.getBoundingClientRect();
                if (!button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
                  ribbon.errors++;
                }
              }
            }
          }
          const ribbon = guide?.querySelector('.question-ribbon');
          if (!stats.ribbon && visible(ribbon)) {
            const labels = [...ribbon.querySelectorAll('li > span')];
            stats.ribbon = { count: labels.length, overflow: ribbon.scrollWidth > ribbon.clientWidth + 1,
              changed: branches && (labels.length !== branches.length ||
                labels.some((el, i) => el.textContent.trim() !== branches[i])) };
          }
          if (guide?.hasAttribute('data-hold')) {
            const handoff = stats.handoff ??= { frames: 0, sameGuide: 0, resumed: 0, errors: 0 };
            handoff.frames++;
            if (guide === guideBeforeWork) handoff.sameGuide++;
            if (visible(thought)) handoff.resumed++;
            if (questionMap || narration || (guideBeforeWork && guide !== guideBeforeWork) ||
              (thought && !lane?.contains(thought))) handoff.errors++;
          } else if (guide) guideBeforeWork = guide;
          else if (guideBeforeWork && questionMap) stats.returnedToQuestion = true;
          if (questionMap && !lane) opening = questionMap;
          const writingText = lane && !lane.contains(thought) && lane.textContent.trim();
          if (writingText && narration) stats.staleNarration = true;
          if (writingText && !guide && visible(lane)) {
            const pen = stats.openingInk ??= { firstMs: elapsed(), frames: 0, withMap: 0, replaced: 0 };
            pen.frames++;
            if (visible(questionMap)) {
              pen.withMap++;
              const box = questionMap.closest('.turn-content-scroll')?.getBoundingClientRect();
              const map = questionMap.getBoundingClientRect();
              if (box) {
                pen.clipped = Math.max(pen.clipped ?? 0, box.top - map.top, map.bottom - lane.getBoundingClientRect().top);
              }
            }
            if (opening && opening !== questionMap) pen.replaced++;
          }
          if (visible(article.closest('.turn-surface')?.querySelector('.turn-activity .progress-chip.is-danger'))) {
            stats.failureChipMs ??= elapsed();
          }
          if (narration) stats.narrationMs ??= elapsed();
          const paragraphs = [...article.querySelectorAll('.reading-answer-body,.paper-paragraph')].filter(n => n.innerText.trim());
          if (paragraphs.length) stats.proseMs ??= elapsed();
          if (paragraphs.some(visible)) stats.proseVisibleMs ??= elapsed();
          const figures = [...article.querySelectorAll('.paper-region:has(.cast-quote)')];
          if (figures.length) stats.figureMs ??= elapsed();
          if (figures.some(visible)) stats.figureVisibleMs ??= elapsed();
        }
        if (live && article.innerText.length !== last) { stats.frames++; last = article.innerText.length; }
        if (live && stats.subjects && !stats.textMs && focus && visible(thought)) {
          const scroller = article.closest('.turn-content-scroll[data-follow]');
          const first = article.querySelector('.board-conclusion-heading strong') ?? focus.querySelector('li > span');
          if (scroller && first) {
            const top = Math.max(scroller.getBoundingClientRect().top,
              article.closest('.turn-surface')?.querySelector('.turn-header')?.getBoundingClientRect().bottom ?? 0);
            const clipped = Math.max(0, Math.round(top - first.getBoundingClientRect().top));
            stats.subjects.topClip = Math.max(stats.subjects.topClip ?? 0, clipped);
          }
        }
        const currentSubject = focus?.querySelector('.question-subjects [data-current] > span');
        if (live && stats.subjects && visible(currentSubject) && !observed.subjects?.has(currentSubject.textContent)) {
          (observed.subjects ??= new Set()).add(currentSubject.textContent);
          stats.subjects.highlights++;
        }
        const topics = article.querySelectorAll('.board-outline button').length;
        if (topics) stats.outlineMs ??= elapsed();
        const tree = article.querySelector('.board-outline[data-tree]');
        if (tree && live) {
          stats.treeMs ??= elapsed();
          if (visible(tree.querySelector('button:last-child .chapter-name'))) stats.treeVisibleMs ??= elapsed();
          if ([...tree.querySelectorAll('.chapter-notes')].some(visible)) stats.chapterNoteMs ??= elapsed();
        }
        // Exercise the real chapter control while more output is arriving.
        // Keep the heading local to this page and export only distances.
        const host = article.closest('.turn-content-scroll');
        measureReading(article, host, live);
        if (inspectMap && host) {
          // Open an actual public source on the first available diagram.
          // Keep the quote in this page. Report only geometry and identity.
          const button = overview?.querySelector('.map-stop button,.topic-half button,.trade-name');
          if (!mapRead && live && visible(button) && visible(button.querySelector('.map-label'))) {
            mapRead = { height: article.offsetHeight, before: stats.packets };
            stats.mapRead = { at: elapsed(), kind: overview.dataset.kind, samples: 0, changes: 0,
              lost: 0, remounts: 0, offscreen: 0, maxShift: 0 };
            button.click();
          } else if (mapRead) {
            const m = stats.mapRead;
            const quote = overview?.querySelector('.map-proof');
            const active = overview?.querySelector('button[aria-expanded=true]');
            m.samples++;
            if (article.offsetHeight !== mapRead.height) m.changes++;
            mapRead.height = article.offsetHeight;
            m.packets = stats.packets - mapRead.before;
            if (!quote || !active) m.lost++;
            else {
              const box = host.getBoundingClientRect();
              const top = (quote.getBoundingClientRect().top - box.top) * host.offsetHeight / box.height;
              if (!mapRead.quote) {
                mapRead.top = top;
                mapRead.text = quote.textContent;
                mapRead.start = quote.dataset.start;
              } else if (quote !== mapRead.quote) m.remounts++;
              mapRead.quote = quote;
              if (quote.dataset.start !== mapRead.start || quote.textContent !== mapRead.text) m.mismatch = true;
              if (!visible(quote)) m.offscreen++;
              m.maxShift = Math.max(m.maxShift, Math.round(Math.abs(mapRead.top - top)));
              if (!live) m.retained = true;
            }
          }
        }
        if (readSource && host) {
          const relative = node => (node.getBoundingClientRect().top - host.getBoundingClientRect().top)
            * host.offsetHeight / host.getBoundingClientRect().height;
          if (!disclosure && live) {
            const target = [...article.querySelectorAll('.answer-grove .answer-reference > summary')].find(n =>
              visible(n) && relative(n) >= 24 && relative(n) < host.clientHeight - 72);
            if (target) {
              disclosure = { at: elapsed(), target, top: relative(target) };
              target.click();
            }
          } else if (disclosure) {
            const current = article.querySelector('.answer-grove .answer-reference[open] > summary');
            const held = stats.sourceRead ??= { at: disclosure.at, samples: 0, changes: 0, missing: 0, maxShift: 0, remounts: 0 };
            if (current) {
              const content = current.parentElement.querySelector('.markdown')?.textContent.trim();
              if (content && !disclosure.prefix) disclosure.prefix = content.slice(0, 32);
              if (disclosure.prefix && !content?.startsWith(disclosure.prefix)) held.mismatch = true;
              if (current !== disclosure.target) held.remounts++;
              disclosure.target = current;
              held.maxShift = Math.max(held.maxShift, Math.abs(relative(current) - disclosure.top));
              held.samples++;
              if (held.height && held.height !== article.offsetHeight) held.changes++;
              held.height = article.offsetHeight;
            } else held.missing++;
          }
        }
        if (readBack && host && !bookmark && live && topics >= 2 && host.scrollTop > host.clientHeight) {
          article.querySelector('.board-outline button').click();
          const heading = document.activeElement;
          if (heading.matches('h1,h2,h3,[data-chapter-level]') && article.contains(heading)) {
            bookmark = { title: heading.textContent.trim(), top: heading.getBoundingClientRect().top - host.getBoundingClientRect().top };
            stats.readBack = { at: elapsed(), samples: 0, maxShift: 0, changes: 0, height: article.offsetHeight };
          }
        }
        // The first bookmark ceases to be the reader's target after a
        // deliberate manual gesture. Retain every sample before that input.
        if (host && bookmark && !stats.readBack.readerInput) {
          const targets = [...article.querySelectorAll('h1,h2,h3,[data-chapter-level]')].filter(el =>
            el.textContent.trim() === bookmark.title && !el.closest('details,[hidden]'));
          const reading = stats.readBack;
          reading.matched = targets.length === 1;
          if (reading.matched) {
            const offset = targets[0].getBoundingClientRect().top - host.getBoundingClientRect().top;
            const shift = Math.abs(offset - bookmark.top);
            if (shift > reading.maxShift) {
              reading.maxShift = shift;
              reading.peak = { ms: elapsed(), live, topics, offset, top: host.scrollTop };
            }
            reading.endShift = shift;
            reading.samples++;
            if (article.offsetHeight !== reading.height) reading.changes++;
            reading.height = article.offsetHeight;
          }
        }
        const state = (live ? 'live' : 'end') + '/' + views.join(',') + (size ? '/text' : '') + (topics ? '/chapters-' + topics : '');
        if (stats.changes.at(-1)?.state !== state) stats.changes.push({ ms: elapsed(), state });
      }
      raf = requestAnimationFrame(tick);
    }
    tick();
    window.endLiveCheck = () => { input.abort(); off?.(); cancelAnimationFrame(raf); return { stats, trailSamples }; };
  }, [thread.id, prompt, readBack, inspectTable, readSource, inspectMap]);
  const frames = path.join(out, 'frames');
  if (record) await mkdir(frames);
  const began = Date.now();
  const writeFrame = async () => {
    if (record) await captureCard({ path: path.join(frames, String(Date.now() - began).padStart(7, '0') + '.png') });
  };
  console.log('dispatch');
  await call('teamThreadDispatch', thread.id, { trigger: 'initial' });
  const deadline = Date.now() + 180000;
  const shots = new Set();
  let turn, nextPoll = 0;
  const liveGraph = card.locator('.board-reading[data-live] .answer-graph:has([data-edge])').first();
  const liveLink = card.locator('.board-reading[data-live] .cast-return').first();
  let routeReading;
  let inspectedEdges, graphSamples = 0, grewWhileReading = false;
  while (Date.now() < deadline) {
    await wait(record ? 95 : 220);
    // Never answer a remaining protected-operation dialog on the user's behalf.
    assert.ok(!await page.locator('.confirm-native-dialog:visible').count(), 'Unexpected confirmation in Full Access QA');
    await writeFrame();
    if (inspectRoute && !routeReading && await liveLink.count()) {
      await liveLink.focus({ timeout: 2000 });
      await page.keyboard.press('Enter');
      routeReading = { samples: 0, appended: 0, maxShift: 0 };
    }
    if (routeReading) {
      const reading = await card.evaluate(el => {
        const page = el.querySelector('.board-reading[data-live]');
        if (!page) return;
        const title = page.querySelector('.cast-walk .cast-entry-text > strong:focus');
        const host = page.closest('.turn-content-scroll');
        return { following: host.hasAttribute('data-follow'), length: page.textContent.length,
          top: title && title.getBoundingClientRect().top - host.getBoundingClientRect().top };
      });
      if (reading) {
        assert.ok(!reading.following && reading.top != null && reading.top >= 0, 'Reader lost the selected live step');
        routeReading.samples++;
        routeReading.top ??= reading.top;
        routeReading.length ??= reading.length;
        routeReading.appended = Math.max(routeReading.appended, reading.length - routeReading.length);
        routeReading.maxShift = Math.max(routeReading.maxShift, Math.abs(routeReading.top - reading.top));
      }
    }
    if (inspectGraph && await liveGraph.count()) {
      if (inspectedEdges === undefined) {
        inspectedEdges = await liveGraph.locator('[data-edge]').count();
        const control = liveGraph.locator('.graph-toggle');
        await control.focus({ timeout: 2000 });
        if (inspectGraphClick) await control.click({ timeout: 2000 });
        else await page.keyboard.press('Enter');
      }
      const status = await card.evaluate(el => {
        const page = el.querySelector('.board-reading[data-live]');
        if (!page) return;
        const graph = page.querySelector('.answer-graph[data-fit]');
        return {
          following: !!page.closest('[data-follow]'), edges: graph?.querySelectorAll('[data-edge]').length,
          available: [...page.querySelectorAll('.answer-graph')].map(g => Number(g.nextElementSibling.dataset.answerAt)),
        };
      });
      if (status) {
        assert.ok(!status.following && status.edges, 'Full graph inspection interrupted ' + JSON.stringify(status));
        graphSamples++;
        if (status.edges > inspectedEdges) grewWhileReading = true;
      }
    }
    if (Date.now() < nextPoll) continue;
    nextPoll = Date.now() + 340;
    turn = await page.evaluate(async id => {
      const detail = await window.piApi.teamThreadGet(id);
      const event = detail.events.findLast(e => e.kind === 'agent_turn');
      if (!event?.resolved) return;
      const { steps, finalContent, error } = event.payload;
      return { id: event.id, resolved: true, content: event.content, payload: { finalContent, error: !!error,
        steps: steps?.map(s => s.kind === 'text' ? { kind: s.kind, text: s.text }
          : s.kind === 'tool' ? { kind: s.kind, status: s.status, name: s.name } : { kind: s.kind }) } };
    }, thread.id);
    if (turn?.resolved) break;
    if (capture) {
      const phase = await page.evaluate(taken => {
        if (window.qaLive.mapRead?.samples && !taken.includes('reading-map')) return 'reading-map';
        if (window.qaLive.listCode?.visible && !taken.includes('list-code-live')) return 'list-code-live';
        if (window.qaLive.subjects?.highlights && !taken.includes('subjects') &&
          document.querySelector('.turn-surface .question-subjects [data-current]')) return 'subjects';
        if (window.qaLive.ninth && !taken.includes('ninth')) return 'ninth';
        if (Object.values(window.qaLive.cases ?? {}).some(c => c.visible) && !taken.includes('return-live')) return 'return-live';
        if (window.qaLive.fanGrowth && !taken.includes('fan-growth')) return 'fan-growth';
        if (window.qaLive.trail?.afterTable && !taken.includes('after-table') &&
          document.querySelector('.turn-surface .guide-trail')?.checkVisibility()) return 'after-table';
        if (window.qaLive.trail?.children && !taken.includes('trail-notes') &&
          document.querySelector('.turn-surface .guide-trail')?.checkVisibility()) return 'trail-notes';
        if (window.qaLive.trail?.paired && !taken.includes('trail') &&
          document.querySelector('.turn-surface .guide-trail > span:nth-of-type(2)')?.checkVisibility()) return 'trail';
        if (window.qaLive.failureChipMs && !taken.includes('tool-error') &&
          document.querySelector('.turn-surface .turn-activity .progress-chip.is-danger')) return 'tool-error';
        if (document.querySelector('.turn-surface .board-guide[data-hold]')) {
          if (!taken.includes('resumed') && document.querySelector('.board-writing-thought li')) return 'resumed';
          if (!taken.includes('handoff')) return 'handoff';
        }
        if (!taken.includes('continued') && document.querySelector('.turn-surface .board-prior')) return 'continued';
        if (!taken.includes('first-route') && document.querySelectorAll('.turn-surface .answer-decision .decision-tip').length === 1)
          return 'first-route';
        if (!taken.includes('cell-live') && window.qaLive.cellWriting?.columns.length >= 2 &&
          document.querySelector('.turn-surface .writing-field + div')?.innerText.trim().length > 4) return 'cell-live';
        if (window.qaLive.openingInk?.withMap && !taken.includes('opening-ink') &&
          document.querySelector('.turn-surface .board-reading:has(.board-question-map) .board-writing')?.innerText.trim()) return 'opening-ink';
        if (window.qaLive.sourceRead?.samples > 2 && !taken.includes('source-live') &&
          document.querySelector('.turn-surface .answer-reference[open] .markdown')) return 'source-live';
        if ((window.qaLive.trace?.relations || window.qaLive.resumedTrace?.relations) && !taken.includes('question-link') &&
          document.querySelector('.turn-surface .board-thought .thought-relation')) return 'question-link';
        if (window.qaLive.trace?.sceneMs && !taken.includes('thinking-scene') &&
          document.querySelector('.turn-surface .board-thought .board-scene')) return 'thinking-scene';
        if (window.qaLive.trace?.anchorMs && !taken.includes('anchored') &&
          document.querySelector('.turn-surface .board-question-map [data-current]')) return 'anchored';
        if (window.qaLive.motion?.firstInk && !taken.includes('line-live') &&
          document.querySelector('.turn-surface .board-writing:not(.board-writing-thought)')?.innerText.trim().length > 12) return 'line-live';
        if (window.qaLive.footprintsVisibleMs && !taken.includes('live-sizes') &&
          document.querySelector('.turn-surface .comparison-footprint')) return 'live-sizes';
        if (window.qaLive.scaleVisibleMs && !taken.includes('live-scale') &&
          document.querySelector('.turn-surface .comparison-measure')) return 'live-scale';
        if (!taken.includes('live-chapter') && window.qaLive.comparisonRows?.at(-1)?.start >
          window.qaLive.comparisonRows?.[0]?.start) return 'live-chapter';
        if (window.qaLive.waves?.length && !taken.includes('wave-live')) return 'wave-live';
        if (window.qaLive.waves?.at(-1)?.actions.length > 1 && !taken.includes('wave-pair')) return 'wave-pair';
        if (window.qaLive.topicSizes?.length && !taken.includes('live-topics')) return 'live-topics';
        if (window.qaLive.scenes?.length && !taken.includes('live-scenes')) return 'live-scenes';
        const trade = window.qaLive.tradeoffs?.at(-1);
        if (trade?.lead && !taken.includes('live-verdict')) return 'live-verdict';
        if (trade?.facts && !taken.includes('live-trade')) return 'live-trade';
        return !taken.includes('live-map') && window.qaLive.mapVisibleMs ? 'live-map' : window.qaLive.figureVisibleMs ? 'illustrated' : window.qaLive.branchVisibleMs ? 'branch-live'
        : window.qaLive.proseVisibleMs ? 'writing'
        : window.qaLive.trace?.highlights >= 3 ? 'linked' : window.qaLive.trace ? 'thinking'
        : window.qaLive.timerMs ? 'waiting' : window.qaLive.paperMs ? 'opening' : '';
      }, [...shots]);
      if (phase && !shots.has(phase)) {
        shots.add(phase);
        await captureCard({ path: path.join(out, phase + '.png') });
      }
    }
  }
  assert.ok(turn?.resolved, 'No completed live turn');
  await page.locator('.turn-surface .board-reading[data-live]').first().waitFor({state:'hidden'});
  await page.waitForTimeout(650);
  await writeFrame();
  const { stats, trailSamples } = await page.evaluate(() => window.endLiveCheck());
  const { items } = await call('usageTurnRequests', { boardEventId: turn.id });
  const receipts = items.map(({ providerId, modelId, sourceKind, startedAt, durationMs, status, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, ttftMs }) =>
    ({ providerId, modelId, sourceKind, offsetMs: startedAt - began, durationMs, status, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, ttftMs }));
  const answer = extractAnswerText(turn);
  if (stats.mapRead) {
    console.log({ mapRead: stats.mapRead });
    if (capture) await captureCard({ path: path.join(out, 'reading-final.png') });
    const selected = card.locator('.answer-map:has(.map-proof) button[aria-expanded=true]');
    const latest = card.locator('.guide-update button');
    if (await latest.count()) {
      await latest.click();
      await latest.waitFor({ state: 'detached', timeout: 2000 });
      stats.mapRead.updated = true;
    } else if (await selected.count()) await selected.click();
  }
  const view = await card.evaluate(el => {
    const diagrams = [...el.querySelectorAll('.paper-region')].map(d => d.dataset.diagram);
    const map = el.querySelector('.answer-map')?.dataset.kind;
    const branches = [...el.querySelectorAll('.answer-tree,.answer-fan,.answer-list-map,.answer-decision,.answer-scenes,.answer-graph,.answer-ink')].map(n => n.dataset.graph ?? n.dataset.relation ?? (n.matches('.answer-ink') ? 'native' : undefined));
    const waves = [...el.querySelectorAll('.board-wave figure')].map(f => f.dataset.path);
    const chapters = el.querySelectorAll('.board-outline button').length;
    // A fork's curves extend into adjacent leaves by design. Check the
    // complete fork and the actual label boxes, not a single path's parent.
    const overflow = [...el.querySelectorAll('.board-outline,.board-outline button,.chapter-notes,.chapter-name,[data-chapter-text],.chapter-root,.cast-art,.paper-region,.cast-pairs,.board-question-map,.answer-map,.map-plate,.map-label,.answer-drawing,.answer-tree,.answer-fan,.answer-list-map,.answer-decision,.answer-scenes,.answer-twig')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    const decision = !!el.querySelector('.ink-decision');
    const scrollTop = el.querySelector('.turn-content-scroll')?.scrollTop;
    const choices = [...el.querySelectorAll('.ink-decision .ink-options button')];
    const labeled = choices.length > 1 && choices.every((button, i) => {
      const raw = button.getAttribute('aria-label') || '';
      return raw[0] === String.fromCharCode(65 + i) || !/^[A-Z][.)．、）](?:\s+\S|\p{Script=Han})/u.test(raw);
    });
    const choiceErrors = choices.filter(button => {
      const displayed = [...button.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('').trim();
      const raw = button.getAttribute('aria-label') || '';
      return displayed !== (labeled && /^[A-Z][.)．、）](?:\s+\S|\p{Script=Han})/u.test(raw) ? raw.slice(2) : raw).trim();
    }).length;
    const drawnHeadings = [...el.querySelectorAll('.paper-region:has(.cast-title[data-chapter-level])')];
    const doubleNumbers = drawnHeadings.filter(d => d.querySelector('.paper-index')?.textContent.trim()).length;
    return { map, diagrams, branches, waves, chapters, overflow, decision, choices: choices.length, labeled, choiceErrors, scrollTop, drawnHeadings: drawnHeadings.length, doubleNumbers };
  });
  const calls = turn.payload.steps?.filter(s => s.kind === 'tool');
  // Include tool continuations. Cached input contributes to context size
  // but the token count does not imply a particular billed price.
  const usage = {
    requests: receipts.length,
    drawingRequests: receipts.filter(r => r.sourceKind === 'diagram').length,
    inputIncludingCache: receipts.reduce((n, r) => n + r.inputTokens + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0), 0),
    output: receipts.reduce((n, r) => n + r.outputTokens, 0),
  };
  console.log(JSON.stringify({ stats, receipts, usage, boardNativeDrawing, toolCount: calls?.length ?? 0, view, answerChars: answer.length,
    thinkingSteps: turn.payload.steps?.filter(s => s.kind === 'thinking').length, errors }));
  assert.ok(!turn.payload.error && answer, 'Model did not return a public answer');
  assert.ok(!stats.inlineActivity, 'Tool activity was duplicated in the drawing');
  assert.ok(!stats.staleNarration, 'A previous progress caption remained beside new writing');
  assert.ok(!stats.openingInk?.replaced, 'The first unfinished line displaced the opening drawing');
  assert.ok(!stats.handoff?.errors, 'Progress displaced the committed explanation');
  assert.ok(!stats.stalePassage, 'Progress remained in the final answer');
  assert.ok(!stats.trail?.errors, 'Following clipped a landmark or displayed two maps');
  assert.ok(!stats.inlinePaths?.duplicates, 'The same arrow was drawn above the answer and inside its paragraph');
  assert.ok(!Object.values(stats.decisions ?? {}).some(s => s.shift > 1),
    'Appending a direction moved the first one within the diagram');
  assert.ok(!Object.values(stats.decisions ?? {}).some(s => s.actionShift > 1),
    'The first action changed columns while another action was appended');
  assert.ok(!stats.fanGrowth?.replaced && !(stats.fanGrowth?.shift > 1), 'Appending a branch displaced its first entry');
  assert.ok(!stats.motion?.reasonShifts, 'A reason flashed as a paragraph before moving to its branch');
  assert.ok(!stats.listCode?.overflow, 'A code example widened the containing list item');
  if (!readBack && !inspectTable && !readSource && !inspectMap && !inspectGraph && !inspectRoute && !calls?.length && stats.peakDrawings >= 8) {
    assert.ok(!stats.motion?.pageRetreats,
      'An expanding answer moved the reader back by more than a viewport');
  }
  assert.ok(!stats.ribbon?.overflow && !stats.ribbon?.changed, 'Compact branches differ from the opening drawing');
  assert.ok(receipts.some(r => r.sourceKind === 'conversation' && r.status === 'done' && r.outputTokens > 0), 'No fresh usage receipt');
  assert.ok(receipts.every(r => r.offsetMs >= 0 && r.providerId + '/' + r.modelId === model), 'Unexpected model or stale receipt');
  assert.equal(receipts.filter(r => r.sourceKind === 'diagram').length, 0);
  if (capture) await captureCard({ path: path.join(out, 'final.png') });
  if (process.argv.includes('--public')) console.log(answer);
  if (inspectRoute) {
    console.log({ routeReading });
    assert.ok(routeReading?.samples && routeReading.appended > 0, 'No live return with later content to measure');
    assert.ok(routeReading.maxShift <= 2, 'Selected live step shifted');
  }
  if (inspectGraph) {
    console.log({ activation: inspectGraphClick ? 'click' : 'Enter', inspectedEdges, graphSamples, grewWhileReading });
    assert.ok(graphSamples > 0, 'No live graph could be inspected');
    const fit = card.locator('.answer-graph[data-fit] .graph-toggle');
    if (await fit.count()) await fit.first().click();
  }
  if (readSource) {
    console.log({ sourceRead: stats.sourceRead });
    const opened = card.locator('.answer-grove .answer-reference[open] > summary');
    if (await opened.count()) await opened.first().click();
    if (!stats.sourceRead?.changes) console.warn('No open source with subsequent layout changes to measure');
  }
  const back = card.locator('header button').filter({ hasText: '回看图解' });
  if (stats.motion?.writing) {
    assert.equal(stats.motion.laneDelta, 0, 'The live writing baseline changed height');
    if (view.scrollTop > 16 && !readBack && !inspectTable && !readSource && !inspectMap && !inspectGraph && !inspectRoute && (view.map || view.chapters || view.waves.length)) {
      assert.equal(await back.count(), 1);
    }
  }
  if (await back.count()) {
    await back.click();
    assert.equal(await card.locator('.turn-content-scroll').evaluate(el => el.scrollTop), 0);
    if (capture) await captureCard({ path: path.join(out, 'overview.png') });
    console.log({ returnedToOverview: true });
  }
  assert.equal(errors.length, 0);
  assert.ok(stats.packets > 0 && stats.changes.some(c => c.state.startsWith('live/')), 'Missing live update');
  assert.deepEqual(view.overflow, []);
  assert.ok(!stats.unexpectedAxis, 'Automatic following skipped an available visual comparison');
  assert.ok(!stats.titleOverlap, 'A comparison illustration overlapped its own subject');
  assert.ok(!stats.cellWriting?.errors && !stats.axisNav?.errors, 'Live table fields or chapter controls overlap');
  assert.ok(!stats.hiddenValues, 'A live chart hid the comparison values');
  for (const group of Object.values(stats.graphs ?? {})) {
    assert.ok(Object.keys(group).every(at => /^\d+$/.test(at)), 'Graph missing its original answer offset');
  }
  assert.ok(!stats.wrongPage, 'Following did not reach the latest table');
  assert.ok(!stats.inspect?.lost, 'A new chapter displaced the selected source or axis');
  if (stats.mapRead) {
    const m = stats.mapRead;
    assert.ok(!m.lost && !m.remounts && m.retained && !m.mismatch, 'A selected source was lost or changed');
    assert.ok(m.updated, 'Missing action to return to the latest guide');
    assert.ok(!m.offscreen && m.maxShift <= 2, 'A selected source moved while reading');
    assert.equal(await card.locator('.answer-map .map-proof').count(), 0);
  } else if (inspectMap) console.warn('No visible overview with a readable branch during streaming');
  if (stats.inspect?.heldUntil) assert.ok(stats.inspect.visible && !stats.inspect.displaced, 'Selected cell left the reading viewport');
  if (inspectTable) {
    const selected = card.locator('.answer-comparison .comparison-spread button[aria-expanded=true]');
    if (await selected.count()) await selected.click();
  }
  assert.ok(!stats.staleThought && [stats.trace, stats.resumedTrace].every(t => !t?.missing && !t?.overflow), 'Invalid live question cues');
  if (stats.thinkingMs && stats.textMs - stats.thinkingMs > 2000) {
    const first = stats.phases[0].kind === 'tool' ? stats.resumedTrace : stats.trace;
    assert.ok(first && first.firstMs < stats.textMs, 'No visible feedback during the pre-answer thinking phase');
  }
  if (stats.question) assert.ok(stats.question.count >= 2 && !stats.question.missing, 'Opening branch not found in the actual question');
  assert.ok(!stats.subjects?.errors, 'Question subjects overflowed or differ from their original order');
  if (stats.questionScenes) assert.equal(stats.questionScenes.errors, 0);
  if (stats.quantities) assert.equal(stats.quantities.errors, 0, 'Question quantity or scale differs from the input');
  assert.equal(view.choiceErrors, 0, 'Displayed choice lost text or repeated its letter');
  assert.equal(view.doubleNumbers, 0, 'An illustrated heading has a second numbering system');
  // An opening sketch, moving pen or chapter list is not a drawing of
  // the answer. Plain prose may be appropriate, but needs human review.
  if (stats.waves && !view.waves.length) {
    console.warn('Review required: a visible wave path disappeared at completion.');
    process.exitCode = 2;
  }
  if (!view.waves.length && !view.map && !view.diagrams.length && !view.branches.length) {
    console.warn('Review required: no illustration of the final answer was observed.');
    process.exitCode = 2;
  }
  if (stats.figureMs && !view.diagrams.length && !view.branches.includes('native')) {
    // The model may have withdrawn a draft or superseded an interim update.
    console.warn('Review required: compare the illustrated stage against the final public text.');
    process.exitCode = 2;
  }
  if (stats.branchVisibleMs && !view.branches.length && !view.diagrams.length) {
    console.warn('Review required: a live answer drawing disappeared at completion.');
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
  const plain = node => node.type === 'html' && /^<br\s*\/?>$/iu.test(node.value) ? '\n'
    : node.children ? node.children.map(plain).join('') : node.value || '';
  const document = unified().use(remarkParse).use(remarkGfm).parse(answer);
  for (const [start, sample] of Object.entries(stats.reasons ?? {})) {
    if (!calls?.length && (sample.gaps || !await card.locator(`.paper-region [data-reason-start="${start}"]`).count())) {
      console.warn('Review required: a reason group disappeared or was revised during streaming');
      process.exitCode = 2;
    }
  }
  for (const [i, tree] of (await card.locator('.paper-region .cast-reasons').all()).entries()) {
    const start = Number(await tree.getAttribute('data-reason-start'));
    const meter = stats.reasons?.[start];
    if (meter && !calls?.length) assert.ok(meter.mounts === 1 && !meter.replaced && meter.shift <= 1,
      'Appending reasons moved or replaced the first branch');
    const offset = document.children.findIndex(n => n.position.start.offset === start);
    assert.ok(offset >= 0, 'Missing source for reason branches');
    let cursor = offset + Number(document.children[offset].type === 'heading');
    const list = document.children[cursor];
    const entries = await tree.evaluate(el => [...el.children].map(row => {
      const heading = row.querySelector('.cast-entry-text > strong');
      const branch = row.querySelector('.reason-branch');
      return { heading: heading.querySelector('.cast-response')?.textContent ??
          [...heading.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join(''),
        number: heading.querySelector(':scope > span:not(.cast-response)')?.textContent, branch: !!branch,
        fields: [...row.querySelectorAll('.cast-entry-text > dl dt')].map(n => n.textContent),
        values: [...row.querySelectorAll('.cast-entry-text > dl dd')].map(n => n.textContent),
        notes: [...row.querySelectorAll('.cast-step-notes > li')].map(n => n.textContent),
        icon: row.querySelector('[data-illustration]')?.getAttribute('data-illustration') };
    }));
    assert.ok(entries.length);
    if (list.type === 'table') assert.equal(entries.length, list.children.length - 1);
    for (const [index, item] of entries.entries()) {
      let title, notes, number;
      if (list.type === 'table') {
        const cells = list.children[index + 1].children.map(plain);
        title = cells[0];
        assert.deepEqual(item.fields, list.children[0].children.slice(1).map(n => plain(n).trim()));
        assert.deepEqual([item.heading, ...item.values], cells, 'Cause and observation no longer match the source row');
      } else if (list.type === 'list') {
        const row = list.children[index];
        assert.ok(row, 'Extra branch outside the original list');
        title = plain(row.children[0]);
        if (row.children[1]?.type === 'list') notes = row.children[1];
        if (list.ordered) number = (list.start ?? 1) + index;
      } else {
        const row = document.children[cursor++];
        assert.equal(row?.type, 'paragraph');
        const match = plain(row).match(/^(\d+)[.、．)]\s*(.+)/u);
        assert.ok(match, 'Missing ordinal in the reason heading');
        number = Number(match[1]);
        title = match[2];
        if (document.children[cursor]?.type === 'list') notes = document.children[cursor++];
      }
      assert.ok(item.branch && item.heading && normalize(title).startsWith(normalize(item.heading)),
        'Reason missing or unrelated to its source item');
      assert.equal(item.number, number == null ? undefined : number + '. ');
      assert.deepEqual(item.notes.map(normalize), notes?.children.map(n => normalize(plain(n))) ?? [],
        'A supporting note changed or appeared on another branch');
    }
    for (const narrow of [false, true]) {
      const fits = await tree.evaluate((el, narrow) => {
        if (narrow) el.style.maxWidth = '368px';
        el.scrollIntoView({ block: 'start' });
        return el.scrollWidth <= el.clientWidth + 1 && [...el.children].every(row => {
          const image = row.querySelector('.cast-picture').getBoundingClientRect();
          const title = row.querySelector('.cast-entry-text').getBoundingClientRect();
          const bend = row.querySelector('.reason-branch').getBoundingClientRect();
          return bend.right <= image.left + 1 && image.right <= title.left + 1 && row.scrollWidth <= row.clientWidth + 1;
        });
      }, narrow);
      if (capture && i < 3) await captureCard({ afterLayout: true,
        path: path.join(out, 'reasons-' + (narrow ? 'narrow-' : '') + i + '.png') });
      assert.ok(fits, 'Reason branch overlaps another element or exceeds paper width');
    }
    await tree.evaluate(el => el.style.removeProperty('max-width'));
    console.log({ checkedReasons: entries.length, source: list.type, icons: entries.map(e => e.icon), narrow: true });
  }
  // An illustrated closing paragraph does not cover an earlier procedure.
  // Check numbered arrow groups against their own source range.
  for (const node of document.children) {
    if (node.type !== 'code' || node.meta || !/^(?:text|plain|plaintext)?$/iu.test(node.lang ?? '')) continue;
    if (/[—–─-]\s*(?:[1NM]\s*[:：]\s*[1NM]|[一多]对[一多])\s*[—–─-]/u.test(node.value)
      && !await card.locator(`[data-graph="er"] + .answer-reference[data-answer-at="${node.position.start.offset}"]`).count()) {
      console.warn('Review required: explicit ER chain has no source-linked drawing');
      process.exitCode = 2;
    }
    const rows = node.value.match(/^[ \t]*[（(]?(?:\d+|[一二三四五六七八九十]+)[.、)）．][ \t]*[^\n→]+\r?\n[ \t]*→[^\n]+/gmu);
    if (!rows || rows.length < 2) continue;
    const ref = card.locator(`.answer-reference[data-answer-at="${node.position.start.offset}"]`);
    if (!await ref.count()) {
      console.warn('Review required: numbered arrow groups had no source-linked illustration');
      process.exitCode = 2;
    } else if (node.position.start.offset === 0 && stats.decisions?.[0] && stats.plainArrowFrames) {
      console.warn('Review required: directions flashed as raw code before the opening diagram');
      process.exitCode = 2;
    }
  }
  // Toolbar labels are not part of a quotation. Check the code separately
  // because normalizing the surrounding prose hides indentation changes.
  const citationText = el => {
    const copy = el.cloneNode(true);
    for (const bar of copy.querySelectorAll('.markdown-code-bar')) bar.remove();
    for (const math of copy.querySelectorAll('.md-math')) math.replaceWith(math.querySelector('math annotation').textContent);
    return copy.textContent;
  };
  // Match by source offset. Identical commands may occur under different
  // headings. Preserve whitespace and line order, and keep code out of logs.
  const continuations = card.locator('.paper-region .cast-continuation');
  if (await continuations.count()) {
    const originals = new Map(document.children.flatMap(n => n.type !== 'list' ? [] :
      n.children.map(row => [row.position.start.offset, row.children.slice(1)])));
    let checked = 0;
    for (const block of await continuations.all()) {
      const actual = await block.evaluate(el => ({
        start: Number(el.dataset.rowStart),
        lines: [...el.querySelectorAll('pre code')].map(code => code.textContent.replace(/\n$/, '')),
        paragraphs: [...el.querySelectorAll('.markdown > p')].map(p => p.textContent),
        overflow: el.closest('li').scrollWidth - el.closest('li').clientWidth,
      }));
      const source = originals.get(actual.start);
      assert.ok(source && actual.overflow <= 1, 'Missing or overflowing parent for a continued item');
      const code = source.filter(n => n.type === 'code');
      assert.ok(code.length === actual.lines.length && code.every((n, i) =>
        n.value.replace(/\r\n/g, '\n') === actual.lines[i]), 'Code content or indentation changed');
      const prose = source.filter(n => n.type === 'paragraph');
      assert.ok(prose.length === actual.paragraphs.length && prose.every((n, i) =>
        normalize(plain(n)) === normalize(actual.paragraphs[i])), 'Explanation after a command changed');
      checked += code.length;
    }
    console.log({ checkedListCode: checked, continuedItems: await continuations.count() });
    const sample = continuations.locator('pre').first();
    if (capture && await sample.count()) {
      await sample.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'list-code.png') });
    }
  }
  // Compare displayed landmarks to original top-level headings or
  // explicitly named steps, never to unrelated occurrences in the prose.
  // A pre-tool draft need not be part of the final public answer.
  if (trailSamples.length && !calls?.length) {
    const points = new Map();
    const add = (node, ordinal = 0) => points.set(node.position.start.offset,
      { end: node.position.end.offset, label: plain(node).trim(), ordinal });
    for (const block of document.children) {
      if (block.type === 'heading') add(block);
      if (block.type === 'paragraph' && block.children[0].type === 'strong') add(block.children[0]);
      if (block.type === 'list' && block.ordered) block.children.forEach((item, i) => {
        const first = item.children[0]?.children?.[0];
        if (first?.type === 'strong') add(first, block.start + i);
      });
    }
    for (const sample of trailSamples) {
      let end = 0;
      for (const { start, ...entry } of sample) {
        assert.ok(start >= end && start < entry.end);
        const source = points.get(start);
        assert.ok(source && source.end === entry.end && source.label === entry.label && source.ordinal === entry.ordinal,
          'Reading position differs from its source heading or step');
        end = entry.end;
      }
      if (sample.length > 1) assert.ok(!document.children.some(n => n.type === 'heading' &&
        n.position.start.offset > sample[0].start && n.position.start.offset < sample[1].start), 'Trail crossed a chapter');
    }
    console.log({ checkedTrails: trailSamples.length });
  }
  const walks = card.locator('.paper-region .cast-walk:has(.cast-return)');
  for (const [i, walk] of (await walks.all()).entries()) {
    const rows = await walk.evaluate(el => [...el.children].map(row => ({
      ordinal: Number(row.dataset.step),
      title: row.querySelector('.cast-entry-text > strong').textContent,
      routes: [...row.querySelectorAll('.cast-return')].map(link => ({ to: Number(link.dataset.return), text: link.textContent })),
    })));
    const lists = document.children.filter(n => n.type === 'list' && n.ordered && n.start === rows[0].ordinal);
    const matches = (row, source) => source && source.startsWith(normalize(row.title)) &&
      row.routes.every(route => source.includes(normalize(route.text)) &&
        route.to <= row.ordinal && rows.some(item => item.ordinal === route.to));
    const ordered = lists.some(list => rows.every((row, j) =>
      matches(row, list.children[j] && normalize(plain(list.children[j])))));
    const paragraphs = document.children.some((_, index) => rows.every((row, j) => {
      const node = document.children[index + j];
      const match = node?.type === 'paragraph' && normalize(plain(node)).match(/^(?:第(\d+)步[：:、.．]?|(\d+)[.、．)])(.*)$/u);
      return match && Number(match[1] ?? match[2]) === row.ordinal && matches(row, match[3]);
    }));
    assert.ok(ordered || paragraphs, 'Step or return link differs from the source list');
    for (const narrow of [false, true]) {
      await walk.evaluate((el, narrow) => {
        if (narrow) el.style.maxWidth = '390px';
        el.scrollIntoView({ block: 'center' });
      }, narrow);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (capture && i < 3) await captureCard({ path: path.join(out, (narrow ? 'routes-narrow-' : 'routes-') + i + '.png') });
      for (const link of await walk.locator('.cast-return').all()) {
        const prefix = await link.evaluate(el => {
          const range = document.createRange();
          range.selectNodeContents(el.closest('.cast-directions'));
          range.setEndBefore(el);
          return range.toString().split(/[，,。；;！？\n→]/u).at(-1);
        });
        assert.doesNotMatch(prefix, /不得|不准|不可|不用|无需|不必|不要|禁止/u, 'A prohibited return became an instruction');
        await link.hover();
        const result = await link.evaluate(el => {
          const list = el.closest('.cast-walk');
          const path = el.closest('[data-step]').querySelector('.cast-loop path');
          const target = list.children[Number(el.dataset.return) - list.start].querySelector('.cast-milestone');
          const box = target.getBoundingClientRect();
          const tip = path.getBoundingClientRect();
          return { overflow: list.scrollWidth > list.clientWidth + 1, drawn: tip.width > 0 && tip.top < box.bottom &&
            tip.bottom > box.top && tip.left >= list.getBoundingClientRect().left - 1 };
        });
        assert.deepEqual(result, { overflow: false, drawn: true });
        await link.click();
        assert.ok(await link.evaluate(el => {
          const title = document.activeElement;
          const box = title.getBoundingClientRect();
          const host = title.closest('.turn-content-scroll')?.getBoundingClientRect();
          return title.matches('.cast-entry-text > strong') && title.closest('[data-step]')?.dataset.step === el.dataset.return &&
            title.closest('ol') === el.closest('ol') && box.top >= (host?.top ?? 0) && box.bottom <= (host?.bottom ?? innerHeight);
        }), 'Return link did not reveal its own step');
      }
    }
    await walk.evaluate(el => el.style.removeProperty('max-width'));
    console.log({ checkedStepRoutes: rows.flatMap(row => row.routes.map(link => [row.ordinal, link.to])), narrow: true });
  }
  // Branch notes were matched to their own source paragraphs above.
  const stepNotes = card.locator(':is(.cast-walk,.cast-topics:not(.cast-reasons)) .cast-step-notes');
  if (await stepNotes.count()) {
    const originals = document.children.flatMap(n => n.type === 'list'
      ? n.children.flatMap((row, i) => {
          const [title, list] = row.children;
          if (title?.children?.[0]?.type !== 'strong' || list?.type !== 'list') return [];
          return [{ ordinal: n.ordered ? (n.start ?? 1) + i : null, title: normalize(plain(title.children[0])).replace(/[：:]$/u, ''),
            items: list.children.map(child => normalize(plain(child))) }];
        }) : []);
    for (const group of await stepNotes.all()) {
      const notes = await group.evaluate(el => ({
        title: el.parentElement.querySelector('strong').textContent,
        ordinal: el.closest('.cast-walk') ? el.closest('.cast-walk').start +
          [...el.closest('.cast-walk').children].indexOf(el.closest('li')) : null,
        items: [...el.children].map(child => child.textContent),
      }));
      const index = originals.findIndex(row => row.ordinal === notes.ordinal && row.title === normalize(notes.title));
      assert.ok(index >= 0, 'Missing parent step or topic for nested notes');
      assert.deepEqual(notes.items.map(normalize), originals[index].items, 'Step notes changed order or content');
      originals.splice(0, index + 1);
    }
    console.log({ checkedStepNotes: await stepNotes.count(), topics: await card.locator('.cast-topics .cast-step-notes').count() });
    if (capture) {
      await stepNotes.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'step-notes.png') });
    }
  }
  const tables = document.children.filter(n => n.type === 'table');
  for (const [i, walk] of (await card.locator('.paper-region .cast-walk[data-from-table]').all()).entries()) {
    const start = Number(await walk.getAttribute('data-step-source'));
    const table = tables.find(t => t.position.start.offset === start);
    assert.ok(table, 'Missing source for numbered table');
    const rows = table.children.slice(1).map(row => row.children.map(cell => plain(cell).trim()));
    const rendered = await walk.evaluate(el => [...el.children].map(row => [
      row.dataset.step, row.querySelector('.cast-entry-text > strong').textContent.trim(),
      ...[...row.querySelectorAll('dd')].map(cell => cell.textContent.trim()),
    ]));
    assert.deepEqual(rendered, rows.map(([n, ...rest]) => [n.match(/\d+/u)?.[0], ...rest]), 'Procedure differs from numbered table');
    if (capture && i < 3) {
      await walk.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await captureCard({ afterLayout: true, path: path.join(out, 'procedure-' + i + '.png') });
    }
    console.log({ checkedProcedure: rows.length, columns: rows[0].length });
  }
  for (const [i, block] of (await card.locator('.paper-region .cast-cases').all()).entries()) {
    const start = Number(await block.getAttribute('data-case-source'));
    const table = tables.find(t => t.position.start.offset === start);
    assert.ok(table, 'Missing source for exception table');
    const expected = table.children.map(row => row.children.map(cell => plain(cell).trim()));
    const grid = await block.evaluate(el => [...el.querySelectorAll('tr')].map(row => [...row.children].map(cell => {
      const content = (cell.querySelector('.cast-response') ?? cell).cloneNode(true);
      for (const caption of content.querySelectorAll('.case-target')) caption.remove();
      return content.textContent.trim();
    })));
    assert.deepEqual(grid, expected, 'Exception path differs from the source');
    const meter = stats.cases?.[start];
    if (meter && !calls?.length) assert.ok(meter.mounts === 1 && !meter.replaced && meter.shift <= 1,
      'Appending exceptions displaced the first row');
    const links = block.locator('.cast-return');
    const procedure = await block.getAttribute('data-procedure');
    const ordinals = procedure == null ? [] : await block.evaluate(el => [
      ...el.closest('.paper-illustrations').querySelectorAll('ol[data-step-source="' + el.dataset.procedure + '"] > li'),
    ].map(row => Number(row.dataset.step)));
    for (const [col, name] of expected[0].entries()) {
      if (ordinals.length && /^(?:重做步骤|接续步骤|退回步骤|从哪一?步继续|从第几步继续)$/u.test(name)) {
        const actual = await block.locator('tbody tr > :nth-child(' + (col + 1) + ')').evaluateAll(cells =>
          cells.map(cell => cell.querySelector('code') ? null :
            [...cell.querySelectorAll('.cast-return')].map(a => Number(a.dataset.return))));
        for (const [index, numbers] of actual.entries()) {
          const value = expected[index + 1][col];
          if (!numbers || !/^[\d\s、,，和及→]+$/u.test(value)) continue;
          const targets = (value.match(/\d+/gu) ?? []).map(Number).filter(n => ordinals.includes(n));
          assert.deepEqual(numbers, targets, 'A numeric step cell lost or duplicated a destination');
        }
      }
      if (/无需|不用|不必|不需|不得|禁止|跳过|省略|不应|不重复|无须/u.test(name)) {
        assert.equal(await block.locator('tbody tr > :nth-child(' + (col + 1) + ') :is(.cast-return,.case-arrow)').count(), 0,
          'An excluded step was drawn as a required action');
      }
    }
    for (const narrow of [false, true]) {
      const layout = await block.evaluate((el, narrow) => {
        if (narrow) el.style.maxWidth = '390px';
        el.scrollIntoView({ block: 'center' });
        const cells = [...el.querySelectorAll('tbody tr:first-child .cast-response')];
        const [first, second] = cells.map(el => el.getBoundingClientRect());
        return { width: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
          stacked: second.top >= first.bottom && Math.abs(second.left - first.left) < 2 };
      }, narrow);
      assert.ok(!layout.overflow && layout.stacked === (layout.width < 580), JSON.stringify(layout));
      if (capture && i < 3) await captureCard({ afterLayout: true, path: path.join(out, 'cases-' + (narrow ? 'narrow-' : '') + i + '.png') });
      for (const link of await links.all()) {
        await link.click();
        const ok = await link.evaluate(el => {
          const title = document.activeElement;
          const source = el.closest('.cast-cases').dataset.procedure;
          const frame = title.closest('.turn-content-scroll')?.getBoundingClientRect();
          const bounds = title.getBoundingClientRect();
          const caption = el.querySelector('.case-target');
          return (!caption || caption.textContent === title.textContent) &&
            title.matches('.cast-entry-text > strong') && title.closest('[data-step]')?.dataset.step === el.dataset.return &&
            title.closest('ol')?.dataset.stepSource === source &&
            title.closest('.paper-illustrations') === el.closest('.paper-illustrations') &&
            bounds.top >= (frame?.top ?? 0) && bounds.bottom <= (frame?.bottom ?? innerHeight);
        });
        assert.ok(ok, 'Exception link did not reveal the named procedure step');
      }
    }
    await block.evaluate(el => el.style.removeProperty('max-width'));
    console.log({ checkedCases: expected.length - 1, cells: grid.flat().length,
      captions: await block.locator('.case-target').count(),
      destinations: await links.evaluateAll(els => els.map(el => Number(el.dataset.return))), narrow: true });
  }
  if (stats.cellWriting && !calls?.length) {
    const checked = await page.evaluate(grids => window.checkWrittenFields(grids), tables.map(table =>
      table.children.map(row => row.children.map(cell => plain(cell).trim()))));
    console.log({ writtenFields: checked });
    assert.equal(checked.missing, 0, 'A live row or column label differs from the public table');
  }
  if (tables.length) console.log({ tables: tables.map(n => ({ rows: n.children.length - 1,
    columns: n.children[0].children.length, offset: n.position.start.offset })) });
  const body = normalize(plain(document));
  if (view.waves.length) {
    const wave = card.locator('.board-wave');
    const paragraphs = document.children.flatMap(n => n.type === 'list' ? n.children.map(item => item.children[0]) : n)
      .filter(n => n?.type === 'paragraph');
    for (const [i, figure] of (await wave.locator('figure').all()).entries()) {
      const start = Number(await figure.getAttribute('data-start'));
      const source = paragraphs.find(p => p.position.start.offset === start);
      assert.ok(source, 'Wave source address is missing');
      const button = figure.locator('button');
      await button.click();
      const sentence = await figure.locator('figcaption').innerText();
      assert.ok(normalize(plain(source)).includes(normalize(sentence)), 'Wave evidence is from another paragraph');
      const labels = await button.locator('.wave-subject span,b').allTextContents();
      assert.ok(await button.evaluate(el => [...el.querySelectorAll('.wave-subject span,b,small')].every(n =>
        n.offsetHeight <= parseFloat(getComputedStyle(n).lineHeight) + 2)), 'Wave labels must not be stacked character by character');
      assert.equal(labels.length, 3);
      assert.ok(labels.every(label => label.length && sentence.includes(label)), 'Unsupported wave label');
      const geometry = await button.evaluate(el => {
        const a = el.querySelector('.wave-in'), b = el.querySelector('.wave-out');
        const hit = a.getPointAtLength(a.getTotalLength()), out = b.getPointAtLength(0);
        const end = b.getPointAtLength(b.getTotalLength());
        const svg = b.ownerSVGElement;
        const box = svg.viewBox.baseVal;
        const matrix = svg.getScreenCTM().inverse().multiply(b.getScreenCTM());
        const point = end.matrixTransform(matrix);
        return { gap: Math.hypot(hit.x - out.x, hit.y - out.y), x: end.x,
          inside: point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height };
      });
      assert.ok(geometry.gap < 0.1);
      assert.equal(geometry.x < 0, view.waves[i] === 'reflect');
      assert.ok(geometry.inside, 'Wave exit is clipped by the drawing viewport');
      if (capture) await captureCard({ path: path.join(out, 'wave-proof-' + i + '.png') });
      await button.click();
    }
    const host = card.locator('.board-reading').first();
    const previous = await host.evaluate(el => el.style.maxWidth);
    try {
      await host.evaluate(el => { el.style.maxWidth = '392px'; });
      await wave.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(170);
      const narrow = await wave.evaluate(el => {
        const rows = [...el.querySelectorAll('figure')].map(f => f.getBoundingClientRect());
        return { width: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
          stacked: rows.every((r,i) => !i || rows[i-1].bottom <= r.top + 1) };
      });
      console.log({ checkedPaths: view.waves, narrow });
      assert.ok(narrow.width > 0 && narrow.width <= 392 && !narrow.overflow && narrow.stacked);
      if (capture) await captureCard({ path: path.join(out, 'wave-narrow.png') });
    } finally {
      await host.evaluate((el, v) => { el.style.maxWidth = v; }, previous);
      await wave.evaluate(el => el.scrollIntoView({ block: 'start' }));
    }
  }
  const protectedAnswer = protectMarkdownMath(answer);
  if (protectedAnswer !== answer) {
    const expected = [];
    function collect(n) {
      if (n.type === 'inlineCode') {
        const token = decodeMathCodeToken(n.value);
        if (token) expected.push(token.tex);
      }
      n.children?.forEach(collect);
    }
    collect(unified().use(remarkParse).use(remarkGfm).parse(protectedAnswer));
    const formula = card.locator(':is(.reading-answer-body,.paper-paragraph) .md-math');
    if (expected.length) {
      await formula.locator('math annotation').first().waitFor({ state: 'attached', timeout: 5000 });
      assert.deepEqual(await formula.locator('math annotation').allTextContents(), expected);
      console.log({ checkedMath: expected.length });
      if (capture) {
        await formula.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
        await captureCard({ path: path.join(out, 'formula.png') });
      }
    }
  }
  if (stats.mapVisibleMs && !view.map) {
    console.warn('Review required: a visible overview disappeared on completion.');
    process.exitCode = 2;
  }
  const pages = card.locator('.answer-pages button');
  const pageCount = await pages.count();
  const chartSources = [];
  assert.notEqual(pageCount, 1);
  for (let i = 0; i < Math.max(pageCount, 1); i++) {
    if (pageCount) {
      const switcher = pages.nth(i);
      const start = Number(await switcher.getAttribute('data-start'));
      const index = document.children.findIndex(n => n.position.start.offset === start);
      assert.ok(index >= 0);
      const chapter = document.children[index];
      const sibling = document.children[index + 1];
      const namedList = chapter.type === 'paragraph' && sibling?.type === 'list' ? sibling : undefined;
      assert.ok(chapter.type === 'heading' || namedList);
      assert.equal(normalize(await switcher.textContent()), normalize(plain(chapter)));
      const next = document.children.slice(index + 1).find(n => n.type === 'heading' && n.depth <= chapter.depth);
      await switcher.click();
      assert.equal(await switcher.getAttribute('aria-pressed'), 'true');
      assert.equal(await card.locator('.answer-pages [aria-pressed=true]').count(), 1);
      const addresses = await card.locator('.answer-map').evaluate(el => el.dataset.kind === 'comparison'
        ? [Number(el.dataset.start)]
        : [...el.querySelectorAll('button[data-start]')].flatMap(b => [Number(b.dataset.start), Number(b.dataset.end)]));
      if (namedList) assert.deepEqual(addresses, namedList.children.flatMap(item => [item.position.start.offset, item.position.end.offset]));
      assert.ok(addresses.length && addresses.every(at => at >= start && at <= (namedList?.position.end.offset ?? next?.position.start.offset ?? answer.length)),
        'The selected chart must belong to the selected chapter');
      await switcher.evaluate(el => el.parentElement.scrollIntoView({ block: 'start' }));
      if (capture) await captureCard({ path: path.join(out, 'section-' + i + '.png') });
    }
    const kind = pageCount ? await card.locator('.answer-map').getAttribute('data-kind') : view.map;
    if (kind === 'comparison') {
      const map = card.locator('.answer-comparison');
      const start = await map.getAttribute('data-start');
      const table = document.children.find(n => n.type === 'table' && n.position.start.offset === Number(start));
      assert.ok(table, 'Comparison missing its original table');
      chartSources.push(Number(start));
      const grid = table.children.map(row => row.children.map(cell => plain(cell).trim()));
      const axes = map.locator('.comparison-axes button');
      const subjects = map.locator('.comparison-spread button');
      const across = await map.getAttribute('data-across') === 'true';
      const [heading, ...originalRows] = grid;
      const gutter = heading.length > 2 && /^(?:#|序号|编号|No\.?|序)$/iu.test(heading[0])
        && originalRows.every((row, j) => row[0] === String(j + 1)) ? 1 : 0;
      const [columns, ...rows] = grid.map(row => row.slice(gutter));
      const names = across ? columns.slice(1) : rows.map(row => row[0]);
      const dimensions = across ? rows.map(row => row[0]) : columns.slice(1);
      const pairs = columns.length === 2;
      if (pairs) assert.deepEqual(await map.locator('.comparison-head span').allTextContents(), columns);
      else assert.deepEqual(await axes.allTextContents(), dimensions);
      assert.deepEqual(await subjects.locator('.map-label').allTextContents(), names);
      const lead = await map.locator('.comparison-lead,.comparison-context').allTextContents();
      assert.ok(lead.every(s => s && body.includes(normalize(s))));
      let checked = 0;
      const confirmCell = async (item, axis) => {
        const cell = map.locator('td[data-exact]');
        const active = await cell.evaluate(el => [el.parentElement.rowIndex, el.cellIndex, el.textContent]);
        const [r, c] = across ? [axis + 1, gutter + item + 1] : [item + 1, gutter + axis + 1];
        assert.deepEqual(active, [r, c, grid[r][c]], 'Wrong source cell');
        assert.ok(await cell.evaluate(el => {
          const region = el.closest('.comparison-source').getBoundingClientRect();
          const corner = el.closest('table').querySelector('thead th').getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return Math.min(region.right, box.right) > Math.max(corner.right, box.left)
            && Math.min(region.bottom, box.bottom) > Math.max(corner.bottom, box.top);
        }), 'The selected cell is hidden behind a frozen header or outside the table');
      };
      const verifyTracks = async (i, values, narrow = false) => {
        const label = dimensions[i];
        const drawings = map.locator('.comparison-footprint');
        if (await drawings.count()) {
          const pairs = values.map(v => [...v.matchAll(/\d+(?:\.\d+)?/gu)].map(m => Number(m[0])));
          assert.ok(pairs.every(p => p.length === 2));
          const boxes = await drawings.evaluateAll(els => els.map(svg => {
            const rect = svg.querySelector('rect');
            const { width, height } = rect.getBoundingClientRect();
            const pattern = svg.querySelector('pattern');
            if (!pattern || rect.getAttribute('fill') !== 'url(#' + pattern.id + ')') return null;
            return [width, height];
          }));
          assert.equal(boxes.length, values.length);
          assert.ok(boxes.every(p => p && p[0] > 0 && p[1] > 0));
          const scale = Math.max(...boxes.flat()) / Math.max(...pairs.flat());
          assert.ok(boxes.every((box, j) => box.every((v, k) => Math.abs(v - pairs[j][k] * scale) < 1)),
            'Drawing does not share the same physical scale across widths and heights');
          console.log({ narrow, sizedAxis: i, checkedLengths: boxes.flat().length });
          if (capture) {
            await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
            await captureCard({ path: path.join(out, (narrow ? 'sizes-narrow-' : 'sizes-') + start + '-' + i + '.png') });
          }
        }
        const tracks = map.locator('.comparison-measure');
        if (await tracks.count()) {
          const spans = values.map(v => [...v.split(/[（(]/u, 1)[0].replaceAll(',', '').matchAll(/\d+(?:\.\d+)?/gu)].map(m => Number(m[0])));
          const maximum = Math.max(...spans.flat());
          assert.equal(Number(await map.getAttribute('data-max')), maximum);
          const unit = await map.getAttribute('data-unit');
          assert.ok(unit && values.every(v => v.includes(unit) || label.includes(unit)));
          const positions = await tracks.evaluateAll(els => els.map(el => {
            const bar = el.querySelector('g path');
            if (bar) return [0, bar.getTotalLength()].map(at => bar.getPointAtLength(at).matrixTransform(bar.getScreenCTM()).x);
            const dot = el.querySelector('i').getBoundingClientRect();
            return [dot.left + dot.width / 2];
          }));
          const bounds = await tracks.evaluateAll(els => els.map(el => {
            const { left, width } = el.getBoundingClientRect();
            return { left, width };
          }));
          assert.equal(positions.length, names.length);
          for (const [j, points] of positions.entries()) {
            const { left, width } = bounds[j];
            assert.ok(width > 0 && Math.abs(left - bounds[0].left) < 1 && Math.abs(width - bounds[0].width) < 1);
            const expected = [...new Set(spans[j])];
            assert.equal(points.length, expected.length);
            points.forEach((x, k) => assert.ok(Math.abs(x - left - width * (expected[k] / maximum)) < 1,
              'A comparison endpoint is more than one pixel from its original value'));
          }
          console.log({ narrow, measuredAxis: i, endpoints: positions.flat().length });
          if (capture) {
            await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
            await captureCard({ path: path.join(out, (narrow ? 'measure-narrow-' : 'measure-') + start + '-' + i + '.png') });
          }
        }
      };
      for (const [i, label] of dimensions.entries()) {
        if (!pairs) {
          await axes.nth(i).click();
          assert.deepEqual(await map.locator('button[aria-pressed=true]').allTextContents(), [label]);
        }
        const values = await subjects.locator('.comparison-value > span').allTextContents();
        const sourceValues = across ? rows[i].slice(1) : rows.map(row => row[i + 1]);
        assert.deepEqual(values, sourceValues.map(v => v || '原表留空'));
        assert.deepEqual(await subjects.locator('.map-label').allTextContents(), names);
        await verifyTracks(i, values);
        const context = await subjects.locator('.comparison-value small').allTextContents();
        assert.deepEqual(context, values.flatMap((value, j) => {
          const [r, c] = across ? [i + 1, j + 1] : [j + 1, i + 1];
          if (value === '同左' && c > 1) return [columns[c - 1] + ' · ' + (rows[r - 1][c - 1] || '原表留空')];
          if (value === '同上' && r > 1) return [rows[r - 2][0] + ' · ' + (rows[r - 2][c] || '原表留空')];
          return [];
        }));
        checked += values.length;
        if (i === 0) {
          for (let j = 0; j < names.length; j++) {
            await subjects.nth(j).click();
            assert.equal(await map.locator('button[aria-expanded=true]').count(), 1);
            await confirmCell(j, i);
          }
          const source = await map.locator('tr').evaluateAll(trs => trs.map(tr => [...tr.cells].map(c => c.textContent)));
          assert.deepEqual(source, grid);
        } else await confirmCell(names.length - 1, i);
        if (capture && (pairs || i === 1)) {
          await page.waitForTimeout(220);
          await map.locator('td[data-exact]').scrollIntoViewIfNeeded();
          await captureCard({ path: path.join(out, 'comparison-proof.png') });
        }
      }
      await subjects.last().click();
      assert.equal(await map.locator('table').count(), 0);
      const reading = card.locator('.board-reading').first();
      const original = await reading.evaluate(el => el.style.maxWidth);
      try {
        await reading.evaluate(el => { el.style.maxWidth = '400px'; });
        const measured = await axes.evaluateAll(choices => choices.flatMap((el, i) => el.hasAttribute('data-measured') ? [i] : []));
        for (const i of new Set([dimensions.length - 1, ...measured])) {
          if (!pairs) await axes.nth(i).click();
          await verifyTracks(i, across ? rows[i].slice(1) : rows.map(row => row[i + 1]), true);
          await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
          await page.waitForTimeout(220);
          const narrow = await map.evaluate(el => {
            const boxes = [...el.querySelectorAll('.map-label,.comparison-value,.comparison-measure,.comparison-footprint,.comparison-axes button,.comparison-lead')].map(n => n.getBoundingClientRect());
            const edge = el.getBoundingClientRect();
            return { width: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1 || boxes.some(a =>
              !a.width || !a.height || a.left < edge.left - 1 || a.right > edge.right + 1),
              overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b =>
                Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)) };
          });
          if (capture) await captureCard({ path: path.join(out, 'comparison-narrow.png') });
          console.log({ across, gutter, checked, dimensions: dimensions.length, subjects: names.length, narrow });
          assert.ok(narrow.width > 0 && narrow.width <= 400 && !narrow.overflow && !narrow.overlap);
        }
      } finally {
        await reading.evaluate((el, width) => { el.style.maxWidth = width; }, original);
        if (!pairs) await axes.first().click();
      }
    } else if (kind) {
      const map = card.locator('.answer-map');
      const buttons = map.locator('button');
      const count = await buttons.count();
      assert.ok(count >= 2);
      const words = await map.locator('[data-map-text]').allTextContents();
      assert.ok(words.every(w => normalize(w) && body.includes(normalize(w))), 'Overview contains text outside the public response');
      await card.locator('.turn-content-scroll').evaluateAll(els => els.forEach(el => { el.scrollTop = 0; }));
      if (capture) await captureCard({ path: path.join(out, 'map.png') });
      if (kind === 'topics') {
        const form = await map.getAttribute('data-form');
        const entries = await buttons.evaluateAll(bs => bs.map(b => ({
          start: Number(b.dataset.start), end: Number(b.dataset.end), label: b.querySelector('.map-label').textContent,
          ordinal: Number(b.querySelector('.map-label').dataset.ordinal || 0),
        })));
        const split = Number(await map.getAttribute('data-split'));
        assert.ok(entries.length >= 3 && entries.length <= (split ? 16 : form === 'index' ? 12 : 8));
        if (form === 'index') {
          const list = document.children.find(n => n.type === 'list' && n.children[0].position.start.offset === entries[0].start);
          assert.ok(list && list.children.length === entries.length);
          for (const [i, row] of list.children.entries()) {
            const { ordinal, start, end, label } = entries[i];
            assert.equal(ordinal, list.ordered ? list.start + i : 0);
            assert.equal(start, row.position.start.offset);
            assert.equal(end, row.position.end.offset);
            assert.ok(normalize(plain(row.children[0])).startsWith(normalize(label)));
          }
        }
        if (split) {
          const chapters = document.children.filter(n => n.type === 'heading');
          const depth = Math.min(...chapters.map(n => n.depth));
          const root = chapters.filter(n => n.depth === depth);
          const captions = await map.locator('.topic-half .topic-title').allTextContents();
          assert.equal(captions.length, 2);
          let previous;
          for (const [i, rows] of [entries.slice(0, split), entries.slice(split)].entries()) {
            assert.ok(rows.length >= 3 && rows.length <= 8);
            const j = root.findLastIndex(h => h.position.start.offset < rows[0].start);
            assert.ok(j >= 0 && (i === 0 || j === previous + 1));
            assert.equal(normalize(captions[i]), normalize(plain(root[j])));
            assert.ok(rows.at(-1).end <= (root[j + 1]?.position.start.offset ?? answer.length));
            previous = j;
          }
          console.log({ leftTopics: split, rightTopics: entries.length - split });
        }
        if (await card.locator('.board-outline[data-indexed]').count()) {
          const jumps = await card.locator('.board-outline button').evaluateAll(bs => bs.map(b => ({
            title: b.getAttribute('aria-label'), numberedOnly: !b.querySelector('span'),
          })));
          assert.deepEqual(jumps.filter(j => j.numberedOnly).map(j => j.title), entries.map(t => t.label));
          console.log({ compactJumps: entries.length });
        }
        const blocks = document.children;
        let cursor = 0;
        for (const { start, end, label } of entries) {
          assert.ok(start >= cursor && end > start && end <= answer.length);
          if (form === 'index') {
            cursor = end;
            continue;
          }
          if (form === 'sentences') {
            assert.ok(blocks.length === 1 && blocks[0].type === 'paragraph');
            assert.equal(answer.slice(start, end), label);
            cursor = end;
            continue;
          }
          const original = form === 'items'
            ? blocks.filter(n => n.type === 'list').flatMap(n => n.children.map(row => row.children[0]))
            : blocks;
          const n = original.find(n => n.position.start.offset === start);
          assert.ok(n && normalize(plain(n)).startsWith(normalize(label)));
          if (form === 'headings') {
            assert.equal(n.type, 'heading');
            const stop = blocks.findIndex(m => m.position.start.offset > start && m.type === 'heading' && m.depth <= n.depth);
            assert.equal(end, blocks.at(stop < 0 ? -1 : stop - 1).position.end.offset);
          } else if (form === 'sections') {
            assert.equal(n.type, 'paragraph');
            assert.equal(n.children[0].type, 'strong');
            assert.equal(label, plain(n.children[0]).trim());
            if (n.children.length > 1) assert.match(answer.slice(n.children[0].position.end.offset, n.position.end.offset), /^ *(?:\\)?\r?\n/u);
            const rest = blocks.slice(blocks.indexOf(n) + 1);
            const stop = rest.findIndex(b => b.type === 'list' ? b.ordered || b.children.some(row => row.checked != null)
              : b.type !== 'paragraph' || b.children[0]?.type === 'strong' &&
                (b.children.length === 1 || /^第?(?:[一二三四五六七八九十]|\d{1,2})[、．.点步个）)]/u.test(plain(b))));
            const details = rest.slice(0, stop < 0 ? rest.length : stop);
            assert.ok(details.length > 0 || n.children.length > 1);
            assert.equal(end, (details.at(-1) ?? n).position.end.offset);
          } else assert.equal(end, n.position.end.offset);
          cursor = end;
        }
        const host = card.locator('.board-reading').first();
        const previous = await host.evaluate(el => el.style.maxWidth);
        try {
          for (const width of [0, 392]) {
            if (width) await host.evaluate((el, w) => { el.style.maxWidth = w + 'px'; }, width);
            await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
            await page.waitForTimeout(180);
            const layout = await map.evaluate(el => {
              const rects = [...el.querySelectorAll('button')].map(b => b.getBoundingClientRect());
              const wires = [...el.querySelectorAll('.topic-wires path')];
              const icons = [...el.querySelectorAll('button .sketch-symbol')].map(s => s.getBoundingClientRect());
              const wide = el.clientWidth >= 560;
              const attached = wires.every((wire, i) => {
                if (!wide) return !wire.closest('svg').getClientRects().length && Math.abs(icons[i].left - rects[i].left) < 5;
                const pt = wire.getPointAtLength(wire.getTotalLength()).matrixTransform(wire.getScreenCTM());
                const rect = icons[i];
                return Math.abs(pt.y - rect.top - rect.height / 2) < 2 &&
                  Math.min(Math.abs(pt.x - rect.left), Math.abs(pt.x - rect.right)) < 5;
              });
              return { width: el.clientWidth, wires: wires.length, attached,
                overflow: el.scrollWidth > el.clientWidth + 1,
                overlap: rects.some((a, i) => rects.slice(i + 1).some(b =>
                  Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1 &&
                  Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1)) };
            });
            console.log({ form, layout });
            assert.ok(layout.attached && layout.wires === entries.length && !layout.overflow && !layout.overlap && (!width || layout.width <= width));
            if (capture) await captureCard({ path: path.join(out, width ? 'topics-narrow.png' : 'topics.png') });
          }
        } finally {
          await host.evaluate((el, v) => { el.style.maxWidth = v; }, previous);
        }
      }
      if (kind === 'tradeoffs') {
        const sides = await map.locator('.trade-side').evaluateAll(els => els.map(el => ({
          title: el.querySelector('.map-label').textContent,
          fields: [...el.querySelectorAll('.trade-caption [data-map-text]')].map(n => n.textContent),
          sources: [...el.querySelectorAll('button')].map(button => ({
            start: Number(button.dataset.start), end: Number(button.dataset.end), group: Number(button.dataset.groupStart),
            words: [...button.querySelectorAll('[data-map-text]')].map(n => n.textContent),
          })),
        })));
        assert.ok(sides.length >= 2 && sides[0].fields.length >= 2);
        for (const [i, side] of sides.entries()) {
          assert.deepEqual(side.fields, sides[0].fields);
          const heading = document.children.find(n => n.position.start.offset === side.sources[0].start);
          assert.ok(heading && normalize(plain(heading)) === normalize(side.title));
          const stop = document.children.find(n => n.position.start.offset > heading.position.start.offset &&
            n.type === 'heading' && (heading.type !== 'heading' || n.depth <= heading.depth));
          const limit = Math.min(sides[i + 1]?.sources[0].start ?? Infinity, stop?.position.start.offset ?? answer.length);
          for (const { start, end, group, words } of side.sources) {
            if (Number.isFinite(group)) {
              const index = document.children.findIndex(n => n.type === 'heading' && n.position.start.offset === group);
              const list = document.children[index + 1];
              assert.ok(index >= 0 && list.type === 'list' && list.position.end.offset === end);
              assert.equal(plain(document.children[index]).trim(), words[0]);
              const row = list.children.find(r => r.children[0].position.start.offset === start);
              assert.ok(row && normalize(plain(row)).includes(normalize(words[1])));
              const key = plain(row).split(/[：:]/u)[0].trim();
              assert.deepEqual(sides.filter(s => s.title.includes(key)), [side]);
              continue;
            }
            assert.ok(start >= heading.position.start.offset && end <= limit && end > start);
            const fragment = unified().use(remarkParse).use(remarkGfm).parse(answer.slice(start, end));
            assert.ok(words.every(word => normalize(plain(fragment)).includes(normalize(word))));
          }
        }
        const host = card.locator('.board-reading').first();
        const previous = await host.evaluate(el => el.style.maxWidth);
        try {
          for (const width of [0, 392]) {
            if (width) await host.evaluate((el, w) => { el.style.maxWidth = w + 'px'; }, width);
            await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
            await page.waitForTimeout(160);
            const layout = await map.evaluate(el => {
              const boxes = [...el.querySelectorAll('button')].map(n => n.getBoundingClientRect());
              return { width: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
                overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b =>
                  Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1 &&
                  Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1)) };
            });
            console.log({ sides: sides.length, fields: sides[0].fields.length, layout });
            assert.ok(!layout.overflow && !layout.overlap && (!width || layout.width <= width));
            if (capture) await captureCard({ path: path.join(out, width ? 'trade-narrow.png' : 'trade.png') });
          }
        } finally {
          await host.evaluate((el, v) => { el.style.maxWidth = v; }, previous);
        }
      }
      for (let i = 0; i < count; i++) {
        const button = buttons.nth(i);
        await button.click();
        assert.equal(await map.locator('button[aria-expanded=true]').count(), 1);
        assert.equal(await button.getAttribute('aria-expanded'), 'true');
        const proof = map.locator('.map-proof');
        let quote = normalize(await proof.innerText());
        let matched = body.includes(quote);
        // KaTeX renders both accessible MathML and visual glyphs. Compare
        // the annotation once, at its exact location in this source range.
        if (await proof.locator('.md-math, .markdown-code').count()) {
          const start = Number(await button.getAttribute('data-start'));
          const end = Number(await button.getAttribute('data-end'));
          assert.ok(end > start && end <= answer.length);
          assert.equal(Number(await proof.getAttribute('data-start')), start);
          const fragment = unified().use(remarkParse).use(remarkGfm).parse(protectMarkdownMath(answer.slice(start, end)));
          const expected = [];
          const code = [];
          const withMath = n => {
            if (n.type === 'code') code.push(n.value.replace(/\r\n/g, '\n'));
            const math = n.type === 'inlineCode' && decodeMathCodeToken(n.value);
            if (math) {
              expected.push(math.tex);
              return math.tex;
            }
            return n.children ? n.children.map(withMath).join('') : plain(n);
          };
          const original = normalize(withMath(fragment));
          if (expected.length) await proof.locator('.md-math math annotation').first().waitFor({ state: 'attached' });
          assert.deepEqual(await proof.locator('.md-math math annotation').allTextContents(), expected);
          const shown = await proof.locator('.markdown-code pre code').allTextContents();
          assert.ok(shown.length === code.length && shown.every((s, j) => s.replace(/\n$/, '') === code[j]),
            'The selected topic changed a code example');
          console.log({ checkedTopicMath: expected.length, checkedTopicCode: code.length });
          quote = normalize(await proof.evaluate(citationText));
          matched = quote === original;
        }
        const selected = await button.locator('[data-map-text]').allTextContents();
        assert.ok(quote && matched && selected.every(w => quote.includes(normalize(w))),
          'Map node does not match its own passage');
        if (capture && i === count - 1) await captureCard({ path: path.join(out, 'map-proof.png') });
        await button.click();
        assert.equal(await proof.count(), 0);
      }
      console.log({ checkedMapButtons: count, checkedMapLabels: words.length, definitions: await map.locator('.map-note').count() });
    }
  }
  const refs = card.locator('.answer-table-link');
  const addresses = await refs.evaluateAll(els => els.map(el => Number(el.dataset.start)));
  const visibleTables = await card.locator(':is(.reading-answer-body,.paper-paragraph) table:visible')
    .evaluateAll(els => els.map(t => [...t.rows].map(r => [...r.cells].map(c => c.innerText))));
  if (!document.children.some(n => n.type === 'definition' || n.type === 'footnoteDefinition')) {
    assert.deepEqual(addresses, chartSources, 'Each projected table should have exactly one inline source');
  }
  for (const [i, start] of addresses.entries()) {
    const table = tables.find(t => t.position.start.offset === start);
    assert.ok(table && chartSources.includes(start));
    const grid = table.children.map(row => row.children.map(cell => normalize(plain(cell))));
    const sameTable = other => JSON.stringify(other.map(row => row.map(normalize))) === JSON.stringify(grid);
    const unmatched = tables.filter(t => !addresses.includes(t.position.start.offset) &&
      sameTable(t.children.map(r => r.children.map(plain))));
    assert.ok(visibleTables.filter(sameTable).length <= unmatched.length, 'Comparison repeated as a second visible table');
    const link = refs.nth(i);
    const summary = link.locator('summary');
    assert.equal(await link.locator('table').count(), 0);
    await summary.click();
    await link.locator('table').waitFor({ state: 'visible', timeout: 5000 });
    const cells = await link.locator('table tr').evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.innerText)));
    assert.deepEqual(cells.map(row => row.map(normalize)), grid, 'Inline source differs from public Markdown');
    if (capture) {
      await summary.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(180);
      await captureCard({ path: path.join(out, 'original-' + i + '.png') });
    }
    await summary.click();
    await link.locator('table').waitFor({ state: 'detached' });
    if (pageCount) await pages.nth((chartSources.indexOf(start) + 1) % pageCount).click();
    await link.locator('button').click();
    const target = card.locator(`.answer-comparison[data-start="${start}"]`);
    await target.waitFor({ state: 'visible' });
    await page.waitForTimeout(180);
    assert.ok(await target.evaluate(el => {
      const host = el.closest('.turn-content-scroll').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return box.top >= host.top - 1 && box.top < host.bottom &&
        !!el.closest('.board-reading').querySelector(':is(.answer-pages, .answer-comparison) :focus');
    }), 'Return to drawing lost the chapter or keyboard focus');
    console.log({ inlineOriginal: start, rows: grid.length - 1, columns: grid[0].length });
  }
  if (pageCount) {
    await pages.first().click();
    assert.equal(await card.locator('.answer-map').getAttribute('data-kind'), view.map);
    console.log({ checkedSectionCharts: pageCount });
  }
  for (const rest of await card.locator('.answer-table-rest').all()) {
    const group = rest.locator('..');
    const source = group.locator(':scope > .answer-reference');
    const at = Number(await source.getAttribute('data-answer-at'));
    const node = document.children.find(n => n.type === 'table' && n.position.start.offset === at);
    assert.ok(node, 'Partial drawing lost its original table');
    const grid = node.children.map(row => node.children[0].children.map((_, i) =>
      row.children[i] ? normalize(plain(row.children[i])) : ''));
    const prefix = await group.locator(':scope > .answer-tree').evaluateAll(rows =>
      rows.map(row => [...row.querySelectorAll('span[data-excerpt]')].map(cell => cell.textContent)));
    assert.ok(prefix.length >= 2 && prefix.length < grid.length - 1);
    assert.deepEqual(prefix.map(row => row.map(normalize)), grid.slice(1, prefix.length + 1));
    const readRows = async container => {
      await container.locator('table').waitFor({ state: 'visible' });
      const rows = await container.locator('table tr').evaluateAll(list =>
        list.map(row => [...row.cells].map(cell => cell.innerText)));
      return rows.map(row => row.map(normalize));
    };
    assert.deepEqual(await readRows(rest), [grid[0], ...grid.slice(prefix.length + 1)]);
    if (capture) {
      await rest.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'rest-' + at + '.png') });
    }
    const summary = source.locator('summary');
    await summary.click();
    assert.deepEqual(await readRows(source), grid, 'Full original table lost rows');
    await summary.click();
    console.log({ checkedTablePrefix: prefix.length, checkedRemainingRows: grid.length - 1 - prefix.length });
  }
  for (const [i, fork] of (await card.locator('.answer-decision').all()).entries()) {
    const evidence = await fork.evaluate(el => ({
      at: Number(el.nextElementSibling.dataset.answerAt),
      end: Number(el.nextElementSibling.dataset.answerEnd),
      labels: [...el.querySelectorAll('[data-excerpt]')].map(n => n.textContent),
      count: el.querySelectorAll('.decision-tip').length,
      continuations: el.querySelectorAll('.decision-next').length,
      joined: el.dataset.relation === 'routes' && !!el.querySelector('figcaption'),
      examples: el.hasAttribute('data-examples'),
      notes: el.querySelectorAll('.decision-note[data-excerpt], .decision-note [data-excerpt]').length,
    }));
    const { at, labels, count, joined } = evidence;
    const start = document.children.findIndex(n => n.position.start.offset === at);
    const minimum = document.children[start]?.type === 'code' ? 1 : 2;
    assert.ok(start >= 0 && count >= minimum && labels.length === count * 2 + Number(joined) + evidence.notes + evidence.continuations);
    const blocks = document.children.slice(start, start + 2).filter(n => n.position.end.offset <= evidence.end);
    assert.equal(blocks.at(-1)?.position.end.offset, evidence.end, 'The original passage is incomplete');
    assert.ok(!(await card.locator('.paper-region[data-path-start]').evaluateAll((els, { at, end }) =>
      els.some(el => Number(el.dataset.pathStart) >= at && Number(el.dataset.pathStart) < end), { at, end: evidence.end })),
      'Duplicate arrow from an inline decision');
    if (evidence.examples) {
      assert.ok(!await card.locator('.paper-region[data-diagram="trail"]').evaluateAll(els =>
        els.some(el => /[”」』"]\s*[、，,；;]?\s*[“「『"]/u.test(el.textContent))),
      'Quoted directions also appeared as a single continuous route');
      const quoted = [...plain(blocks[0]).matchAll(/“([^“”]+)”|「([^「」]+)」|『([^『』]+)』|"([^"]+)"/gu)]
        .map(m => m.slice(1).find(Boolean)).filter(s => s.includes('→'));
      assert.equal(count, quoted.length);
      assert.deepEqual(labels.slice(evidence.notes), quoted.flatMap(s => s.split('→').map(t => t.trim())),
        'An arrow crossed from one quoted example to another');
    }
    const comparable = s => normalize(s).replace(evidence.examples ? /[，,：:→“”「」『』"、；;（）()。.!！]/gu : /[，,：:→]/gu, '');
    assert.equal(comparable(labels.join('')), comparable(blocks.map(plain).join('')),
      'The decision lost, reordered or reassigned part of its original passage');
    const width = await fork.evaluate(el => el.closest('.answer-drawing').style.maxWidth);
    try {
      for (const narrow of [false, true]) {
        if (narrow) await fork.evaluate(el => { el.closest('.answer-drawing').style.maxWidth = '372px'; });
        await fork.evaluate(el => el.scrollIntoView({ block: 'center' }));
        assert.ok(await fork.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('li')].every(row => {
          if (el.dataset.relation === 'otherwise') {
            const b = row.getBoundingClientRect();
            const a = row.previousElementSibling?.getBoundingClientRect();
            return b.height && (!a || a.right <= b.left + 1 || a.bottom <= b.top + 1);
          }
          const a = row.querySelector('.decision-when').getBoundingClientRect();
          const b = row.querySelector('.decision-then').getBoundingClientRect();
          const steps = [...row.querySelectorAll('.decision-step')].map(n => n.getBoundingClientRect());
          if (steps.some((box, j) => !box.height || (j && steps[j - 1].bottom > box.top))) return false;
          return a.height && b.height && (a.right <= b.left + 1 || a.bottom <= b.top + 1);
        })), 'Decision columns overlap or overflow');
        if (capture && i < 3) await captureCard({ path: path.join(out, 'decision-' + (narrow ? 'narrow-' : '') + i + '.png') });
      }
    } finally {
      await fork.evaluate((el, x) => { el.closest('.answer-drawing').style.maxWidth = x; }, width);
    }
    console.log({ decision: { at, count, joined, continuations: evidence.continuations, live: stats.decisions?.[at] } });
  }
  const graphs = card.locator('.answer-graph');
  const erOffsets = document.children.filter(n => n.type === 'code' && n.lang === 'mermaid' &&
    /^erDiagram\b/u.test(n.value.trim())).map(n => n.position.start.offset);
  for (const offset of erOffsets) {
    assert.equal(await card.locator('.answer-graph[data-graph=er] + [data-answer-at="' + offset + '"]').count(),
      1, 'An ER diagram was left as source code');
  }
  for (const [i, graph] of (await graphs.all()).entries()) {
    const shape = await graph.evaluate(el => ({
      type: el.dataset.graph,
      references: el.hasAttribute('data-references'),
      associations: el.hasAttribute('data-associations'),
      at: Number(el.nextElementSibling.dataset.answerAt),
      nodes: el.querySelectorAll('[data-shape]').length,
      edges: el.querySelectorAll('[data-edge]').length,
      counts: el.querySelectorAll('.graph-count').length,
      labels: [...el.querySelectorAll('text:not(.graph-count)')].map(t => t.textContent),
    }));
    const { labels: words, ...summary } = shape;
    const source = document.children.find(n => n.position.start.offset === shape.at);
    if (shape.type === 'flow' && source?.type === 'paragraph') {
      assert.doesNotMatch(plain(source), /→[^→]*[”」』"]\s*[、，,；;]?\s*[“「『"][^→]*→/u,
        'Separate examples were joined into a false path');
    }
    const retained = new Set();
    const indirectEdges = [];
    assert.ok(source && shape.nodes && words.every(t => normalize(plain(source)).includes(normalize(t))),
      'Graph labels do not match their source block');
    if (shape.type === 'er' && erOffsets.includes(shape.at)) {
      const relations = source.value.split('\n').filter(s => /[}|o](?:--|\.\.)[|o]/u.test(s));
      assert.equal(shape.edges, relations.length);
      assert.equal(shape.counts, relations.length * 2);
      const cardinals = await graph.locator('.graph-count').allTextContents();
      const marks = ['||', '|o', 'o|', '}o', 'o{', '}|', '|{'];
      const values = ['1', '0..1', '0..1', '0..*', '0..*', '1..*', '1..*'];
      assert.deepEqual(cardinals, relations.flatMap(line => {
        const [a,b] = line.trim().split(/--|\.\./u);
        return [a.slice(-2), b.slice(0,2)].map(m => values[marks.indexOf(m)]);
      }), 'ER multiplicity changed');
    }
    if (shape.associations) {
      const rows = await graph.locator('.relation-row').evaluateAll(els => els.map(row => ({
        fields: [...row.querySelectorAll('dl > div')].map(field => [field.querySelector('dt').textContent, field.querySelector('dd').textContent]),
        pair: [...row.querySelectorAll('.relation-subject [data-excerpt], .relation-string > b')].map(t => t.textContent),
        separate: !!row.querySelector('.relation-string b > span'),
        ordinal: row.querySelector('.relation-picture > small')?.innerText,
        ends: [...row.querySelectorAll('.relation-string svg > g')].map(g => g.querySelectorAll('circle').length),
        dashed: !!row.querySelector('.relation-string svg[stroke-dasharray]'),
      })));
      const before = document.children[document.children.indexOf(source) - 1];
      assert.ok(rows.length && shape.edges);
      if (source.type === 'table') assert.equal(rows.length, source.children.length - 1);
      for (const [j, { pair: [from, label, to], ordinal, ends, separate, fields, dashed }] of rows.entries()) {
        if (fields.length) {
          assert.equal(source.type, 'table');
          assert.equal(ends.length, 0, 'Unresolved relationship gained an edge');
          assert.deepEqual(fields, source.children[j + 1].children.map((cell, k) =>
            [plain(source.children[0].children[k]).trim(), plain(cell).trim()]));
          retained.add(j);
          continue;
        }
        if (source.type === 'paragraph' && ordinal) assert.ok(plain(source).trim().startsWith(ordinal));
        else assert.equal(ordinal, source.type === 'list' && source.ordered ? String((source.start ?? 1) + j) + '.' : undefined);
        if (source.type === 'heading') {
          assert.equal(await graph.locator('[data-chapter-level]').innerText(), plain(source).trim());
          assert.equal(await graph.locator('[data-chapter-level]').getAttribute('aria-level'), String(source.depth));
        }
        const line = source.type === 'table' ? source.children[j+1] : source.type === 'list' ? source.children[j] : source;
        const original = normalize(plain(line));
        indirectEdges.push(dashed);
        assert.ok(original.includes(normalize(from)) && original.includes(normalize(to)));
        if (separate) {
          const flat = plain(line).replaceAll('（', '(').replaceAll('）', ')').replace(/\s/g, '');
          const first = flat.indexOf(from + '(' + label[0] + ')');
          assert.ok(first >= 0 && flat.indexOf(to + '(' + label.at(-1) + ')', first + from.length) > first);
        } else {
          assert.ok(original.includes(normalize(label)) || before && normalize(plain(before)).includes(normalize(label)));
          if (/^[一多1NM]\s*(?:—+|–+|-{1,3}>?|→|↔)\s*[一多1NM]$/u.test(label) && source.type !== 'table') {
            assert.ok(original.includes(normalize(from + label + to)), 'Spaced cardinalities are attached to the wrong entities');
          }
        }
        assert.deepEqual(ends, [label[0], label.at(-1)].map(x => x === '一' || x === '1' ? 1 : 3));
      }
      const live = stats.graphs?.er?.[shape.at];
      assert.equal(rows.length - retained.size, shape.edges);
      console.log({ associations: shape.edges, retained: [...retained], source: source.type, ordered: !!source.ordered, motion: live?.motion, mounts: live?.mounts });
      if (live && !calls?.length) assert.ok(live.mounts === 1 && !live.gaps, 'Relationship rows vanished or were remounted');
      if (live?.motion) assert.ok(!live.motion.replaced && live.motion.maxShift <= 2, 'An earlier relationship jumped on append');
      const originalWidth = await graph.evaluate(el => el.style.maxWidth);
      try {
        for (const narrow of [false, true]) {
          if (narrow) await graph.evaluate(el => { el.style.maxWidth = '390px'; });
          await graph.evaluate(el => el.scrollIntoView({ block: 'start' }));
          await page.waitForTimeout(130);
          assert.ok(await graph.evaluate(el => {
            if (!el.hasAttribute('data-compact')) return true;
            const control = el.querySelector('.graph-toggle').getBoundingClientRect();
            const picture = el.querySelector('.relation-picture').getBoundingClientRect();
            return control.bottom <= picture.top || control.left >= picture.right;
          }), 'A graph control covers the numbered caption');
          assert.ok(await graph.locator('.relation-row').evaluateAll(els => els.every(row => {
            if (row.hasAttribute('data-unlinked')) return row.clientHeight && row.scrollWidth <= row.clientWidth + 1;
            const b = row.querySelector('.relation-picture').getBoundingClientRect();
            const a = row.querySelector('.relation-note')?.getBoundingClientRect();
            return b.height && row.scrollWidth <= row.clientWidth + 1 && (!a || b.right <= a.left + 1 || b.bottom <= a.top + 1);
          })), 'Association diagram overlaps the public explanation');
          if (capture && i < 3) await captureCard({ path: path.join(out, 'associations-' + (narrow ? 'narrow-' : '') + i + '.png') });
        }
      } finally {
        await graph.evaluate((el, value) => { el.style.maxWidth = value; }, originalWidth);
      }
    } else if (shape.references) {
      assert.equal(shape.type, 'er');
      assert.equal(source.type, 'table');
      assert.equal(shape.nodes, source.children.length - 1);
      assert.equal(shape.counts, 0, 'An inferred cardinality was added to a foreign key');
      const refs = await graph.evaluate(el => {
        const labels = [...new Set([...el.querySelectorAll('.graph-link')].map(t => t.parentElement))];
        return [...el.querySelectorAll('[data-edge]')].map((edge, i) => [
          Number(edge.dataset.from.slice(1)), Number(edge.dataset.to.slice(1)),
          !!edge.getAttribute('marker-end'), labels[i]?.textContent,
        ]);
      });
      const sheet = graph.locator('.graph-sheet');
      console.log({ referenceTable: { at: shape.at, live: stats.graphs?.er?.[shape.at],
        overflow: await sheet.evaluate(el => el.scrollWidth - el.clientWidth) } });
      for (const [from, to, directed, field] of refs) {
        const row = source.children[from + 1], dest = source.children[to + 1];
        assert.ok(directed && row && dest, 'Missing directed reference or table row');
        const targets = row.children.flatMap(cell => Array.from(plain(cell).matchAll(/([\p{L}\d_-]+?)\s*(?:→|->|指向|引用|references\s+)\s*([\p{L}\d_-]+)/giu)));
        assert.ok(targets.some(([, key, t]) => key === field && dest.children.some(cell => plain(cell).includes(t))), 'Foreign key points to the wrong table');
      }
      const details = graph.locator('xpath=following-sibling::details[1]');
      const summary = details.locator('summary');
      await summary.click();
      await details.locator('table').waitFor({ state: 'visible', timeout: 5000 });
      const grid = await details.locator('table tr').evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.innerText)));
      assert.deepEqual(grid.map(row => row.map(normalize)), source.children.map(row =>
        row.children.map(cell => normalize(plain(cell)))), 'ER source table differs from the public answer');
      await summary.click();
      await details.locator('table').waitFor({ state: 'detached' });
    } else if (shape.type === 'er') {
      assert.equal(shape.counts, 2 * shape.edges);
      if ((source.type === 'paragraph' || (source.type === 'code' && source.lang?.toLowerCase() !== 'mermaid'))
        && /[—–─-]\s*(?:[1NM]\s*[:：]\s*[1NM]|[一多]对[一多])\s*[—–─-]/u.test(plain(source))) {
        const edges = await graph.evaluate(el => {
          const names = [...el.querySelectorAll('[data-shape]')].map(n =>
            [...n.querySelectorAll('[data-excerpt]')].map(t => t.textContent).join(''));
          const counts = [...el.querySelectorAll('.graph-count')].map(t => t.textContent);
          return [...el.querySelectorAll('[data-edge]')].map((edge, j) => [
            names[Number(edge.dataset.from.slice(1))], counts[j * 2],
            counts[j * 2 + 1], names[Number(edge.dataset.to.slice(1))],
          ]);
        });
        const original = plain(source).replace(/\s/gu, '').replace(/[—–─-]+([一多1NM])[:：对]([一多1NM])[—–─-]+/gu, '|$1$2|');
        assert.equal(edges.length, original.match(/\|[一多1NM]{2}\|/gu)?.length, 'Missing or extra ER chain link');
        for (const [from, left, right, to] of edges) {
          assert.ok(original.includes(from + '|' + left + right + '|' + to), 'Quantity belongs to a different ER link');
        }
        console.log({ checkedEntityEnds: edges.length * 2, source: source.type });
      }
    }
    if (shape.type === 'character') {
      assert.equal(source.type, 'code');
      const lanes = source.value.split('\n').filter(line => /^[ |v^]+$/u.test(line) && /[v^]/u.test(line));
      const ascii = lanes.length > 0 && /\+-{2,}\+/u.test(source.value) && /^ *\|.*\| *$/mu.test(source.value);
      const body = ascii ? source.value.split('\n').filter(line => !lanes.includes(line)).join('\n')
        .replace(/\+(?:-+\+)+|\|/gu, '') : source.value;
      const literal = body.replace(/[\s\u2500-\u257f↓▼⬇↑▲⬆→▶►➡←◀◄⬅\ufe0f]/gu, '');
      assert.equal(words.join('').replace(/[\s\ufe0f]/gu, ''), literal, 'Lost or reordered a character diagram caption');
      const arrows = ascii ? lanes.join('').replace(/[ |]/gu, '').length : 0;
      assert.equal(shape.edges, arrows + (source.value.match(/[↓▼⬇↑▲⬆→▶►➡←◀◄⬅]/gu)?.length ?? 0));
      assert.ok(await graph.evaluate(el => {
        const sheet = el.querySelector('svg').viewBox.baseVal;
        const labels = [...el.querySelectorAll('text')].map(node => node.getBBox());
        return labels.every((box, i) => box.x >= 0 && box.x + box.width <= sheet.width + 1 &&
          box.y >= 0 && box.y + box.height <= sheet.height + 1 &&
          (!i || labels[i-1].y !== box.y || labels[i-1].x + labels[i-1].width <= box.x + 1));
      }), 'Clipped or overlapping captions in character drawing');
    }
    console.log({ graph: summary });
    const button = graph.locator('.graph-toggle');
    await button.click();
    await graph.locator('button[aria-pressed=true]').waitFor();
    await graph.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.ok(await graph.locator('.graph-sheet').evaluate(el => {
      const host = el.closest('.turn-content-scroll')?.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && (!host || box.top >= host.top - 1 && box.bottom <= host.bottom + 1);
    }), 'Fit view clipped part of the graph');
    if (shape.type !== 'character') {
      assert.ok(await graph.locator('.graph-sheet > svg').evaluate(svg => {
        const frame = svg.viewBox.baseVal;
        return [...svg.querySelectorAll('[data-edge], .graph-count, .graph-link')].every(el => {
          const box = el.getBBox();
          return box.x >= frame.x && box.y >= frame.y && box.x + box.width <= frame.x + frame.width
            && box.y + box.height <= frame.y + frame.height;
        });
      }), 'A routed edge or its label extends beyond the SVG viewBox');
    }
    const regions = graph.locator('[data-region]');
    const total = await regions.count();
    assert.ok(total > 0, 'The complete graph has no readable areas');
    if (shape.associations) {
      assert.equal(await graph.locator('.graph-count').count(), 2 * shape.edges);
      assert.equal(await graph.locator('[data-edge]').count(), shape.edges);
      assert.deepEqual(await graph.locator('[data-edge]').evaluateAll(paths =>
        paths.map(edge => edge.hasAttribute('stroke-dasharray'))), indirectEdges, 'Full view changed the relationship type');
      if (source.type === 'table') {
        const paths = graph.locator('[data-edge]');
        if (retained.size) assert.ok((await graph.locator('.graph-unlinked').innerText()).includes(retained.size + ' 行未连线'));
        let index = 0;
        for (const [j, row] of source.children.slice(1).entries()) {
          if (retained.has(j)) continue;
          const edge = paths.nth(index++);
          if (!row.children.some(c => /^(?:这是)?(?:跨层)?(?:间接|派生)(?:关系|关联|[，：。]|$)/u.test(plain(c).trim()))) continue;
          assert.ok(await edge.getAttribute('stroke-dasharray'), 'Indirect relationship shown as direct');
        }
      }
    }
    const checkSelection = async expected => {
      const selected = await graph.evaluate(el => {
        const matches = el.querySelectorAll('[data-chosen]');
        const title = el.querySelector('.graph-name');
        const details = el.querySelector('.graph-reader');
        const sheet = el.querySelector('.graph-sheet');
        const a = sheet.getBoundingClientRect(), b = details.getBoundingClientRect();
        return {
          index: matches.length === 1 ? Number(matches[0].dataset.region) : -1,
          lines: [title.innerText, ...Array.from(details.querySelectorAll('code'), n => n.innerText)],
          stacked: b.top >= a.bottom - 1,
          linked: el.querySelectorAll('[data-connected]').length,
          neighbors: details.querySelectorAll('[data-neighbor]').length,
          ratios: details.querySelectorAll('[data-count]').length,
          clipped: details.clientHeight < 60 || details.scrollWidth > details.clientWidth + 1 ||
            sheet.scrollHeight > sheet.clientHeight + 1 || sheet.scrollWidth > sheet.clientWidth + 1 ||
            title.clientWidth + 1 < title.scrollWidth ||
            (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1),
        };
      });
      assert.equal(selected.index, expected);
      assert.equal(selected.neighbors, selected.linked, 'The highlighted links and readable links disagree');
      if (shape.type === 'er' && !shape.references) assert.equal(selected.ratios, selected.linked, 'Missing related entity quantity');
      assert.ok(!selected.clipped, 'Graph and detail panel overlap or overflow');
      assert.ok(selected.lines.flatMap(line => line.split('\n')).every(t => normalize(plain(source)).includes(normalize(t))),
        'Graph reader contains a label outside its source');
      return selected;
    };
    const sheet = graph.locator('.graph-sheet');
    await sheet.press('Home');
    await checkSelection(0);
    if (total > 1) {
      await sheet.press('ArrowRight');
      await checkSelection(1);
      const neighbor = graph.locator('.graph-neighbor:enabled').first();
      if (await neighbor.count()) {
        const dest = Number(await neighbor.getAttribute('data-neighbor'));
        await neighbor.click();
        await checkSelection(dest);
      }
      const target = Math.floor(total / 2);
      await regions.nth(target).click();
      await checkSelection(target);
    }
    if (capture) await captureCard({ path: path.join(out, 'graph-' + i + '.png') });
    const previousWidth = await graph.evaluate(el => el.style.maxWidth);
    try {
      await graph.evaluate(el => { el.style.maxWidth = '390px'; });
      await sheet.press('End');
      assert.ok((await checkSelection(total - 1)).stacked, 'Narrow graph reader did not stack below the diagram');
      if (capture) await captureCard({ path: path.join(out, 'graph-narrow-' + i + '.png') });
    } finally {
      await graph.evaluate((el, value) => { el.style.maxWidth = value; }, previousWidth);
    }
    const point = await graph.locator('[data-chosen]').evaluate(n => {
      const b = n.getBBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    });
    await button.click();
    if (shape.associations) {
      const selected = graph.locator('.relation-subject[data-selected]').first();
      assert.ok(await selected.evaluate(el => {
        const frame = el.closest('.turn-content-scroll').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.top >= frame.top && box.bottom <= frame.bottom;
      }), 'Reading the relationships lost the selected entity');
      if (retained.size) {
        await button.click();
        await graph.locator('.graph-unlinked').click();
        const first = graph.locator('[data-unlinked]').first();
        assert.ok(await first.evaluate(el => {
          const host = el.closest('.turn-content-scroll').getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return el === document.activeElement && box.top >= host.top - 1 && box.top < host.bottom;
        }), 'Returning to an unlinked row lost its position or focus');
        if (capture && i < 3) await captureCard({ path: path.join(out, 'unlinked-' + i + '.png') });
      }
      continue;
    }
    assert.ok(await sheet.evaluate((el, [x, y]) => {
      const p = new DOMPoint(x, y).matrixTransform(el.querySelector('svg').getScreenCTM());
      const frame = el.closest('.turn-content-scroll').getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return p.x >= b.left && p.x <= b.right && p.y >= frame.top && p.y <= frame.bottom;
    }, point), 'Enlarging the drawing lost the selected area');
    console.log({ graphRegions: total, narrow: true, zoomTarget: true });
  }
  const declarations = document.children.filter(b => b.type === 'code' && b.lang?.toLowerCase() === 'weave' &&
    !b.meta && /→|↔|->/u.test(b.value));
  const rendered = await card.locator('.answer-ink').evaluateAll(els => els.map(el =>
    Number(el.closest('.native-diagram').nextElementSibling.dataset.answerAt)));
  assert.ok(declarations.every(b => rendered.includes(b.position.start.offset)), 'A declared graph fell back to text');
  assert.equal(rendered.length, new Set(rendered).size, 'A diagram appeared twice');
  for (const [i, ink] of (await card.locator('.answer-ink').all()).entries()) {
    const at = await ink.evaluate(el => Number(el.closest('.native-diagram').nextElementSibling.dataset.answerAt));
    const block = document.children.find(node => node.position.start.offset === at);
    assert.ok(block?.type === 'code' && !block.meta && (block.lang?.toLowerCase() === 'weave' ||
      (!block.lang && /[→↔]/u.test(block.value.trimStart().split('\n')[0]) &&
        /[\p{L}\p{N}]\[[^\]]+\]/u.test(block.value.trimStart().split('\n')[0]))));
    const edges = await ink.evaluate(el => {
      const point = button => ({ id: button.dataset.point, name: button.querySelector('span').textContent,
        code: button.dataset.code });
      const stops = [...el.querySelectorAll('.ink-stop')];
      const wires = [...el.querySelectorAll('.ink-wire')];
      const byRow = new Map(stops.map(row => [row.dataset.row, row.querySelector('.ink-name')]));
      return stops.filter(row => !row.hasAttribute('data-root')).map(row => ({
        origins: wires.filter(w => w.dataset.stop === row.dataset.row).map(w => point(byRow.get(w.dataset.from))),
        op: row.hasAttribute('data-both') ? '↔' : '→',
        target: point(row.querySelector('.ink-name')), returns: row.hasAttribute('data-repeat'),
        condition: row.querySelector('.ink-bridge [data-condition]')?.textContent ?? '',
        note: row.querySelector('.ink-bridge [data-note]')?.textContent ?? '',
        row: row.dataset.row,
      }));
    });
    const checkPorts = async () => {
      const detached = await ink.evaluate(async el => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const rows = new Map([...el.querySelectorAll('.ink-stop')].map(r => [r.dataset.row, r]));
        return [...el.querySelectorAll('.ink-wire')].filter(path => {
          const origin = rows.get(path.dataset.from), end = rows.get(path.dataset.stop);
          if (!origin || !end || end.dataset.point !== path.dataset.to) return true;
          const length = path.getTotalLength();
          const dist = (row, at) => {
            const pin = row.querySelector('.ink-pin').getBoundingClientRect();
            const p = path.getPointAtLength(at).matrixTransform(path.getScreenCTM());
            return Math.hypot((p.x - pin.x)/pin.width - .5, (p.y - pin.y)/pin.height - .5);
          };
          const from = dist(origin, 0), to = dist(end, length);
          return !Number.isFinite(from + to) || from < .29 || from > .56 || to < .38 || to > .64 ||
            !path.hasAttribute('marker-end') || path.hasAttribute('marker-start') !== end.hasAttribute('data-both');
        }).length;
      });
      assert.equal(detached, 0, 'A live wire missed its node');
    };
    await checkPorts();
    const normalize = s => s.replace(/<->/gu, '↔').replace(/--?>/gu, '→').replace(/＋/gu,'+').replace(/：/gu, ':').replace(/\s/gu, '');
    // Check each expanded edge against the actual source, preserving
    // the distinction between shared prerequisites and parallel results.
    const rawLines = block.value.split('\n').map(line => line
      .replace(/(→|--?>)([^→|:：]+?)\s+(?:→|--?>)\s*\|([^|]+)\|\s*$/u, '$1$2：$3')
      .replace(/([\p{L}\p{N}][\p{L}\p{N}\p{M}_-]{0,15})[\[【{][^\]】}]+[\]】}]/gu, '$1'));
    const expanded = rawLines.flatMap(line => {
      const m = /^(.*(?:→|--?>)(?:\s*\|[^|]+\|)?)([^:：]+)(.*)$/u.exec(line);
      return m ? m[2].split(/\s+[+＋]\s+/u).map(to => m[1] + to + m[3]) : [line];
    });
    const normalized = expanded.map(normalize).join('\n');
    const wires = edges.reduce((n, edge) => n + edge.origins.length, 0);
    assert.equal(await ink.locator('.ink-wire').count(), wires);
    assert.ok(await ink.locator('.ink-name').evaluateAll(nodes => nodes.every(b => {
      const name = b.querySelector('span').textContent;
      const code = b.dataset.code;
      return b.querySelector('b')?.textContent === (code === name ? undefined : code);
    })), 'Displayed identifier differs from the referenced endpoint');
    const identities = new Map(), endpoints = new Map();
    const literal = p => p.code ?? p.name;
    for (const { origins, op, target, note, condition } of edges) {
      for (const p of [...origins, target]) {
        if (p.code) {
          const identity = JSON.stringify([p.code, p.name]);
          if (identities.has(identity)) assert.equal(identities.get(identity), p.id, 'A reference was split');
          assert.ok(normalize(block.value).replace(/[【{]/gu,'[').replace(/[】}]/gu,']').includes(normalize(p.code + '[' + p.name + ']')));
          identities.set(identity, p.id);
        }
        if (endpoints.has(p.id)) assert.deepEqual(endpoints.get(p.id), p, 'Different endpoints were merged');
        endpoints.set(p.id, p);
      }
      const connector = op + (condition ? '|' + condition + '|' : '');
      const suffix = note ? ':' + note : '';
      assert.ok(normalized.includes(normalize(origins.map(literal).join('+') + connector + literal(target) + suffix)) ||
        normalize(block.value).includes(normalize(origins.map(p => p.name).join('+') + connector + target.name + suffix)),
        'Link endpoints or label differ from the actual model answer');
    }
    assert.equal(await ink.locator('.ink-unparsed').count(), 0, 'Native output contains unresolved lines');
    const declared = rawLines.flatMap(line => line.replace(/[\[【{][^\]】}]+[\]】}]|\|[^|]*\|/gu, '').split(/[:：]/u)[0].match(/→|↔|->/gu) ?? []);
    assert.equal(edges.length, declared.length + expanded.length - rawLines.length, 'Lost a declared link');
    await ink.evaluate(el => el.scrollIntoView({ block: 'center' }));
    if (capture) await captureCard({ path: path.join(out, 'native-' + i + '.png'), afterLayout: true });
    const width = await ink.evaluate(el => el.closest('.answer-drawing').style.maxWidth);
    try {
      await ink.evaluate(el => { el.closest('.answer-drawing').style.maxWidth = '350px'; });
      await checkPorts();
      assert.ok(await ink.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (capture) await captureCard({ path: path.join(out, 'native-narrow-' + i + '.png'), afterLayout: true });
    } finally {
      await ink.evaluate((el, value) => { el.closest('.answer-drawing').style.maxWidth = value; }, width);
    }
    const diagram = card.locator('.native-diagram').nth(i);
    const codes = [...endpoints.values()].map(p => p.code).filter(Boolean);
    const mixed = edges.some(edge => edge.origins.length > 1 && edges.some(
      other => other.target.id === edge.target.id && other.origins.length === 1 && !other.returns));
    assert.equal(await diagram.locator('.ink-notice').count(), Number(new Set(codes).size < codes.length) + Number(mixed));
    for (const { origins, row } of edges) {
      const caption = ink.locator('.ink-stop[data-row="' + row + '"] .ink-bridge small');
      if (!await caption.count()) continue;
      const names = origins.map(p => p.code ? p.code + ' · ' + p.name : p.name);
      assert.equal((await caption.textContent()).replace(/ [↩→]$/u, ''), names.join(' + '), 'Alias or join mislabels its inputs');
    }
    const firstStop = ink.locator('.ink-name').first();
    await firstStop.press('Enter');
    assert.ok(await ink.locator('.ink-wire[data-related]').count() > 0);
    await firstStop.press('Enter');
    const toggle = diagram.locator('.native-controls button');
    if (await toggle.count()) {
      await toggle.click();
      const graph = diagram.locator('.ink-map');
      await graph.locator('.ink-panel').first().waitFor();
      const regions = graph.locator('[data-shape]');
      const titles = await regions.evaluateAll(nodes =>
        nodes.map(n => ({ id: n.dataset.point, label: [...n.querySelectorAll(':scope > text')].map(t => t.textContent).join('') })));
      assert.equal(titles.length, endpoints.size);
      for (const { id, label } of titles) assert.equal(endpoints.get(id).name, label);
      const routes = await graph.locator('[data-edge]').evaluateAll(paths => paths.map(p =>
        [p.dataset.from, p.dataset.to, p.hasAttribute('marker-start')]));
      const expected = [];
      for (const { row, origins, op, target } of edges) {
        const joint = origins.length > 1 ? 'j' + row : '';
        if (joint) expected.push([joint, target.id, false]);
        for (const p of origins) expected.push([p.id, joint || target.id, op === '↔']);
      }
      assert.deepEqual(routes.sort(), expected.sort(), 'Map changed the endpoints or the direction');
      console.log({ nativeMap: await graph.locator('.ink-panel > svg').evaluateAll(maps =>
        maps.map(svg => [svg.clientWidth, svg.clientHeight, svg.querySelectorAll('[data-edge][data-return]').length])) });
      const fit = graph.locator('.ink-zoom');
      if (await fit.count()) await fit.click();
      await graph.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (capture) await captureCard({ path: path.join(out, 'native-overview-' + i + '.png'), afterLayout: true });
      const collisions = await graph.evaluate(el => [...el.querySelectorAll('.ink-panel svg')].flatMap(svg => {
        const boxes = [...svg.querySelectorAll('[data-shape],[data-junction],.ink-tag')].map(g => g.getBoundingClientRect());
        return boxes.flatMap((b,i) => boxes.slice(i+1).filter(c =>
          Math.min(b.right,c.right) - Math.max(b.left,c.left) > 1 && Math.min(b.bottom,c.bottom) - Math.max(b.top,c.top) > 1));
      }).length);
      assert.equal(collisions, 0, 'Labels or nodes overlap');
      await regions.first().focus();
      await regions.first().press('Enter');
      assert.equal(await graph.locator('[aria-pressed=true][data-shape]').count(), 1);
      assert.ok(await graph.locator('[data-edge][data-linked]').count());
      const key = await regions.first().getAttribute('data-point');
      await toggle.click();
      await ink.waitFor();
      const selected = ink.locator('.ink-name[aria-pressed=true]').first();
      assert.equal(await selected.getAttribute('data-point'), key);
      assert.ok(await selected.evaluate(el => document.activeElement === el));
      await toggle.click();
      assert.equal(await graph.locator('[data-shape]:focus').getAttribute('data-point'), key);
      await graph.locator('[data-shape]:focus').press('Enter');
      await toggle.click();
      await ink.waitFor();
    }
    console.log({ nativeEdges: wires, narrow: true, overview: !!await toggle.count() });
  }
  if (stats.native) assert.ok(!stats.native.changed && !stats.native.gaps && stats.native.shifted < 2,
    'An existing point was replaced, hidden or moved during the stream');
  const excerpts = await card.locator('.answer-drawing [data-excerpt]').allTextContents();
  assert.ok(excerpts.every(text => normalize(text) && body.includes(normalize(text))), 'A branch contains unsupported text');
  console.log({ checkedExcerpts: excerpts.length });
  const scenes = card.locator(':is(.answer-map,.paper-region,.answer-grove) .board-scene');
  if (await scenes.count()) {
    const pictures = await scenes.evaluateAll(els => els.map(el => ({
      text: el.closest('figure,button,li,.answer-trunk')?.textContent,
      terms: JSON.parse(el.dataset.words), subject: el.dataset.object, effect: el.dataset.effect,
      width: el.getBoundingClientRect().width,
    })));
    for (const { terms, text, width } of pictures) {
      assert.ok(width && terms.length && terms.every(term => text?.includes(term) && body.includes(normalize(term))),
        'Scene lost the words that support it in its own caption');
    }
    console.log({ scenes: pictures.map(s => [s.subject, s.effect]) });
    if (capture) {
      const strip = card.locator('.answer-scenes').first();
      await (await strip.count() ? strip : scenes.first()).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'scenes.png') });
    }
  }
  for (const strip of await card.locator('.answer-scenes').all()) {
    const rows = await strip.locator('figure').evaluateAll(els => els.map(el => ({
      caption: el.querySelector('figcaption').textContent, n: el.querySelector('.scene-picture b')?.textContent,
      overflow: el.scrollWidth > el.clientWidth + 1,
    })));
    assert.ok(rows.every((r, i) => !r.overflow && (!r.n || Number(r.n) === Number(rows[0].n) + i)));
    const region = strip.locator('xpath=ancestor::*[contains(@class,"paper-region")][1]');
    const source = await region.count() ? region.locator('.cast-quote') : strip.locator('..').locator('.answer-reference');
    await source.locator('summary').click();
    const proof = source.locator('.markdown').first();
    await proof.waitFor({ state: 'visible' });
    const items = await proof.locator('li').allTextContents();
    if (items.length) {
      assert.deepEqual(items.map(normalize), rows.map(r => normalize(r.caption)));
      assert.equal(Number(rows[0].n), await proof.locator('ol').evaluate(el => el.start));
    } else {
      assert.equal(normalize(await proof.innerText()), normalize(rows.map(r => r.caption).join('')));
    }
    await source.locator('summary').click();
    console.log({ checkedSceneCaptions: rows.length });
  }
  const strips = card.locator('.answer-scenes');
  if (await strips.count()) {
    const host = card.locator('.board-reading').first();
    const previous = await host.evaluate(el => el.style.maxWidth);
    try {
      await host.evaluate(el => { el.style.maxWidth = '392px'; });
      await strips.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(180);
      const layout = await strips.evaluateAll(els => els.map(el => {
        const rows = [...el.querySelectorAll('figure')].map(f => f.getBoundingClientRect());
        return { width: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1,
          stacked: rows.every((r,i) => !i || rows[i-1].bottom <= r.top + 1) };
      }));
      console.log({ sceneLayout: layout });
      assert.ok(layout.every(r => r.width > 0 && r.width <= 392 && !r.overflow && r.stacked));
      if (capture) await captureCard({ path: path.join(out, 'scenes-narrow.png') });
    } finally {
      await host.evaluate((el, v) => { el.style.maxWidth = v; }, previous);
    }
  }
  const forks = card.locator('.answer-fan[data-relation=fork]');
  for (const fork of await forks.all()) {
    const title = await fork.locator('strong').allTextContents();
    const rows = await fork.locator('li [data-excerpt]').allTextContents();
    assert.ok(rows.length && body.includes(normalize([...title, ...rows].join(''))),
      'A fork must preserve the entire passage in order');
    const region = fork.locator('xpath=ancestor::*[contains(@class,"paper-region")][1]');
    const source = await region.count() ? region.locator('.cast-quote') : fork.locator('..').locator('.answer-reference');
    await source.locator('summary').click();
    const proof = source.locator('.markdown').first();
    await proof.waitFor({ state: 'visible' });
    const bullets = await proof.locator('ul > li').count();
    if (bullets) {
      assert.equal(rows.length, bullets, 'Each original bullet needs exactly one illustrated row');
      assert.equal(title.length, 1);
      assert.ok(await fork.evaluate(el => el.hasAttribute('data-stacked')));
    } else assert.equal(rows.length, 2, 'A paired passage needs both sides');
    assert.equal(normalize(await proof.innerText()), normalize([...title, ...rows].join('')));
    const emphasis = await fork.locator('li [data-excerpt] b').allTextContents();
    const original = await proof.locator('li strong').allTextContents();
    if (original.length) assert.deepEqual(emphasis.map(normalize), original.map(normalize));
    console.log({ forkRows: rows.length, bold: emphasis.length, stacked: await fork.getAttribute('data-stacked') });
    await source.locator('summary').click();
  }
  if (await forks.count()) {
    console.log({ checkedForks: await forks.count() });
    if (capture) {
      await forks.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'fork.png') });
    }
  }
  const nested = card.locator('.answer-tree[data-relation=nested]');
  if (await nested.count()) {
    const originals = document.children.filter(n => n.type === 'list').flatMap(list =>
      list.children.flatMap((row, i) => {
        const [title, items] = row.children;
        if (items?.type !== 'list') return [];
        return [{ title: plain(title).trim(), number: list.ordered ? (list.start ?? 1) + i : null,
          leaves: items.children.map(child => normalize(plain(child))) }];
      }));
    for (const tree of await nested.all()) {
      const actual = await tree.evaluate(el => ({
        title: el.querySelector('.answer-trunk span').textContent,
        number: el.querySelector('.answer-trunk b') ? parseInt(el.querySelector('.answer-trunk b').textContent, 10) : null,
        leaves: [...el.querySelectorAll('.answer-twig')].map(twig =>
          [...twig.querySelectorAll('[data-excerpt]')].map(n => n.textContent).join('：')),
      }));
      actual.leaves = actual.leaves.map(normalize);
      const i = originals.findIndex(row => row.title === actual.title && row.number === actual.number);
      assert.ok(i >= 0, 'Missing nested list parent');
      assert.deepEqual(actual, originals[i], 'Nested items changed order or moved to another parent');
      originals.splice(0, i + 1);
    }
    console.log({ checkedNested: await nested.count() });
    if (capture) {
      await nested.first().evaluate(el => el.scrollIntoView({ block: 'start' }));
      await captureCard({ path: path.join(out, 'nested.png') });
    }
  }
  if (await card.locator('.answer-grove').count()) {
    const first = card.locator('.answer-grove').first();
    await first.evaluate(el => el.scrollIntoView({ block: 'start' }));
    if (capture) await captureCard({ path: path.join(out, 'branches.png') });
    const fan = card.locator('.answer-fan').first();
    if (capture && await fan.count()) {
      await fan.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await captureCard({ path: path.join(out, 'fan.png') });
    }
    const compare = card.locator('.answer-reference > summary').filter({ hasText: '并排对照' }).first();
    if (await compare.count()) {
      const grove = compare.locator('../..');
      const rows = grove.locator('.answer-tree');
      const before = await rows.count();
      assert.ok(before >= 3 && before <= 6);
      await compare.click();
      const map = grove.locator('.answer-list-map');
      // The native details toggle schedules the lazy React content.
      await map.waitFor({ state: 'visible' });
      const points = map.locator('button');
      assert.equal(await points.count(), before);
      for (let i = 0; i < await points.count(); i++) {
        await points.nth(i).click();
        const distinct = await points.nth(i).evaluate(el => {
          const art = el.querySelector('.sketch-symbol').getBoundingClientRect();
          const number = el.querySelector('b').getBoundingClientRect();
          return art.height > 0 && art.bottom <= number.top + 1;
        });
        assert.ok(distinct, 'List marker overlaps its illustration');
        const active = map.locator('button[aria-pressed=true]');
        assert.equal(await active.count(), 1);
        assert.equal(await active.textContent(), await points.nth(i).textContent());
        const detail = normalize(await map.locator('.answer-caption').innerText());
        assert.ok(detail && body.includes(detail), 'Selected point lost its public explanation');
      }
      if (capture) await captureCard({ path: path.join(out, 'points.png') });
      await compare.click();
      await map.waitFor({ state: 'detached' });
      assert.equal(await map.count(), 0);
      assert.equal(await rows.count(), before);
      console.log({ checkedParallelIndex: before });
    }
    const original = first.locator('.answer-reference');
    await original.locator('summary').click();
    await original.locator('.markdown').first().waitFor({ state: 'visible' });
    if (await first.locator('.answer-ink').count()) {
      const at = Number(await original.getAttribute('data-answer-at'));
      const block = document.children.find(node => node.position.start.offset === at);
      assert.equal(normalize(await original.locator('pre').first().textContent()), normalize(block.value),
        'Native drawing disclosure differs from its actual source');
    } else {
      const source = normalize(await original.locator('.markdown').first().innerText());
      assert.ok(source && body.includes(source), 'Branch disclosure does not match public text');
    }
    await original.locator('summary').click();
  }
  const missing = labels.filter(name => !body.includes(normalize(name)));
  console.log({ checkedLabels: labels.length, unmatchedLabels: missing.length });
  assert.equal(missing.length, 0, 'Visible labels must occur in the final public answer');
  if (view.chapters) {
    const links = card.locator('.board-outline button');
    const markers = await links.evaluateAll(buttons => buttons.map(b => ({
      title: b.getAttribute('aria-label'), marker: b.querySelector('b')?.textContent,
    })));
    const headings = document.children.flatMap((node, i) => node.type === 'heading' ? [{ node, i }] : []);
    const level = [1, 2, 3].find(depth => headings.filter(h => h.node.depth === depth).length >= 2);
    const sections = headings.filter(h => h.node.depth === level);
    if (view.map === 'topics' || view.map === 'comparison') {
      const range = await card.locator('.answer-map').evaluate(el => {
        const spans = [...el.querySelectorAll('.topic-half button[data-start]')];
        const outline = el.parentElement.querySelector('.board-outline');
        return { start: Number(spans[0]?.dataset.start ?? el.dataset.start),
          end: Number(spans.at(-1)?.dataset.end ?? el.dataset.start),
          overviewFirst: !!(outline.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) };
      });
      const local = sections.some(({ node }, i) => range.start >= node.position.start.offset &&
        range.end <= (sections[i+1]?.node.position.start.offset ?? answer.length));
      if (local && !headings.some(h => h.node.depth < level && h.i > sections[0].i)) {
        assert.ok(range.overviewFirst, 'A chart from a single section displaced the whole answer');
        console.log({ checkedLocalOverview: view.map });
      }
    }
    assert.deepEqual(markers.map(m => normalize(m.title)), sections.map(h => normalize(plain(h.node))),
      'Jump targets must follow the public answer, including repeated headings at different offsets');
    for (const { title, marker } of markers) {
      const prefix = title.match(/^(?:第?([一二三四五六七八1-8])(?:[、．]|\.(?!\d))|第([一二三四五六七八1-8])章[：:\s])/u);
      if (prefix && marker !== '·') {
        const value = prefix[1] || prefix[2];
        assert.equal(Number(marker), Number(value) || '一二三四五六七八'.indexOf(value) + 1);
      }
    }
    const tree = card.locator('.board-outline[data-tree]');
    if (await tree.count()) {
      const root = await tree.locator('.chapter-root [data-chapter-text]').allTextContents();
      assert.ok(root.every(t => normalize(t) && body.includes(normalize(t))), 'Unmatched overview statement');
      const rows = await links.evaluateAll(list => list.map(button => ({
        title: button.getAttribute('aria-label'),
        kind: button.querySelector('.chapter-notes')?.dataset.shape,
        scope: button.querySelector('.chapter-notes small')?.textContent,
        fields: [...button.querySelectorAll('[data-chapter-text]')].map(el => el.textContent),
      })));
      // Check each branch inside its own section, not just anywhere in the answer.
      assert.equal(sections.length, rows.length);
      rows.forEach(({ title, fields, kind, scope }, i) => {
        const h = sections[i];
        assert.equal(normalize(title), normalize(plain(h.node)));
        const end = (kind === 'subheads' ? sections[i + 1] : headings.find(next => next.i > h.i))?.i ?? document.children.length;
        const blocks = document.children.slice(h.i + 1, end);
        if (kind === 'subheads') {
          const children = blocks.filter(b => b.type === 'heading' && b.depth === level + 1);
          assert.deepEqual(fields.map(normalize), children.map(b => normalize(plain(b))));
        }
        if (kind === 'subtitles') {
          const strong = blocks.flatMap(b => b.type === 'paragraph' && b.children[0]?.type === 'strong'
            ? [plain(b.children[0]).trim()] : []).filter(s => /^\d+[.、．](?!\d)/u.test(s));
          assert.deepEqual(fields.map(normalize), strong.map(normalize));
          strong.forEach((s, j) => assert.equal(Number.parseInt(s, 10), j + 1));
        }
        const text = kind === 'heading' ? normalize(plain(h.node)) : normalize(blocks.map(plain).join(''));
        let at = 0;
        for (const field of fields) {
          const label = normalize(field);
          const index = text.indexOf(label, at);
          assert.ok(label && index >= 0, 'Wrong section or order for chapter ' + (i + 1));
          at = index + label.length;
        }
        if (kind === 'first') {
          const items = blocks.find(b => b.type === 'list').children;
          assert.equal(scope, '首项 · 共 ' + items.length + ' 项');
          assert.equal(normalize(fields[0]), normalize(plain(items[0])));
        }
        if (kind === 'members' || kind === 'columns') {
          const items = kind === 'members' ? blocks.find(b => b.type === 'list')?.children
            : blocks.find(b => b.type === 'table')?.children[0].children;
          assert.equal(items?.length, fields.length);
          assert.ok(items.every((item, j) => normalize(plain(item)).startsWith(normalize(fields[j]))));
        }
      });
      console.log({ chapterRoot: root.length, chapterShapes: rows.map(row => row.kind || 'title'),
        checkedChapterFields: rows.reduce((n, row) => n + row.fields.length, 0) });
      // Reflow the same live application's settled answer. Only the
      // available column width changes, never its data or rendered nodes.
      const reading = card.locator('.board-reading').first();
      const original = await reading.evaluate(el => el.style.maxWidth);
      try {
        await reading.evaluate(el => { el.style.maxWidth = '400px'; });
        await tree.evaluate(el => el.scrollIntoView({ block: 'start' }));
        await page.waitForTimeout(180);
        const narrow = await tree.evaluate(el => {
          const labels = [...el.querySelectorAll('.chapter-name,[data-chapter-text],.chapter-link')]
            .filter(label => !label.matches('.chapter-link') || label.getClientRects().length);
          const rects = labels.map(label => label.getBoundingClientRect());
          const box = el.getBoundingClientRect();
          return {
            width: el.clientWidth,
            overflow: el.scrollWidth > el.clientWidth + 1 || rects.some(r => !r.width || !r.height
              || r.left < box.left - 1 || r.right > box.right + 1),
            overlap: rects.some((a, i) => rects.slice(i + 1).some(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
              && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)),
          };
        });
        if (capture) await captureCard({ path: path.join(out, 'narrow.png') });
        console.log({ narrow });
        assert.ok(narrow.width > 0 && narrow.width <= 400 && !narrow.overflow && !narrow.overlap);
      } finally {
        await reading.evaluate((el, width) => { el.style.maxWidth = width; }, original);
      }
    }
    for (let i = 0; i < view.chapters; i++) {
      const chapter = links.nth(i);
      await card.locator('.turn-content-scroll').evaluateAll(els => els.forEach(el => { el.scrollTop = 0; }));
      if (i === 0 && capture) {
        await page.waitForTimeout(250);
        await captureCard({ path: path.join(out, 'outline.png') });
      }
      const title = await chapter.getAttribute('aria-label');
      await chapter.click();
      await page.waitForFunction(title => document.activeElement?.textContent?.trim() === title
        && document.activeElement.matches('h1,h2,h3,[data-chapter-level]'), title, { timeout: 3500 });
      await page.waitForTimeout(240);
      const reached = await card.evaluate(el => {
        const v = el.querySelector('.turn-content-scroll')?.getBoundingClientRect();
        const h = document.activeElement?.getBoundingClientRect();
        return { inside: !!(v && h && h.bottom > v.top && h.top < v.bottom),
          top: v?.top, bottom: v?.bottom, heading: h?.top, tag: document.activeElement?.tagName,
          scroll: el.querySelector('.turn-content-scroll')?.scrollTop };
      });
      if (capture && i === view.chapters - 1) await captureCard({ path: path.join(out, 'jump.png') });
      assert.ok(reached.inside, 'Selected chapter ' + i + ' must enter the scroll viewport ' + JSON.stringify(reached));
    }
    console.log({ checkedChapterJumps: view.chapters });
  }
  const quotes = card.locator('.paper-region .cast-quote');
  const count = await quotes.count();
  const attributes = await card.locator('.cast-subjects').evaluateAll(tables => tables.map(table =>
    [...table.querySelectorAll('.cast-entry-text')].map(el => ({
      label: el.querySelector('strong').textContent,
      fields: [...el.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]),
    }))));
  const pairs = await card.locator('.cast-pairs[data-mapping]').evaluateAll(lists => lists.map(list => ({
    title: list.parentElement.querySelector('.cast-title').textContent,
    entries: [...list.children].map(row => ({
      cells: [row.querySelector(':scope > strong').textContent, ...[...row.querySelectorAll('.cast-response')].map(n => n.textContent)],
      fields: [...row.querySelectorAll('dt')].map(el => el.textContent),
    })),
  })));
  if (attributes.length || pairs.length) {
    const tables = document.children.filter(node => node.type === 'table').map(table =>
      table.children.map(row => row.children.map(cell => normalize(plain(cell)))));
    for (const subjects of attributes) {
      assert.ok(tables.some(([columns, ...rows]) => rows.length === subjects.length && subjects.every(({ label, fields }, i) =>
        normalize(label) === rows[i][0] && fields.length + 1 === columns.length && rows[i].length === columns.length
        && fields.every(([name, text], j) => normalize(name) === columns[j + 1] && normalize(text) === rows[i][j + 1])
      )), 'Subject, column name or value does not match the public table');
    }
    console.log({ checkedSubjects: attributes.flat().length });
    for (const { title, entries } of pairs) {
      assert.ok(tables.some(([headers, ...rows]) => headers[0] + '→' + headers.slice(1).join('·') === normalize(title)
        && rows.length === entries.length && rows.every((row, i) => row.length === entries[i].cells.length
          && row.every((cell, j) => cell === normalize(entries[i].cells[j]))
          && (headers.length === 2 || headers.slice(1).every((h, j) => h === normalize(entries[i].fields[j]))))),
      'Diagram changed a table mapping');
    }
    if (pairs.length) console.log({ checkedMappings: pairs.reduce((sum, p) => sum + p.entries.length, 0) });
    if (capture && pairs.length) {
      await card.locator('.cast-pairs[data-mapping]').first().scrollIntoViewIfNeeded();
      await captureCard({ path: path.join(out, 'mapping.png') });
    }
    if (capture && attributes.length) {
      await card.locator('.cast-subjects').first().scrollIntoViewIfNeeded();
      await captureCard({ path: path.join(out, 'subjects.png') });
    }
  }
  for (let i = 0; i < count; i++) {
    const quote = quotes.nth(i);
    const button = quote.locator('summary').first();
    await button.click();
    const content = quote.locator('.markdown').first();
    await content.waitFor({ state: 'visible' });
    if (capture && i === 0) await captureCard({ path: path.join(out, 'evidence.png') });
    const displayed = normalize(await content.evaluate(citationText));
    assert.ok(displayed && body.includes(displayed), 'Unmatched public citation ' + (i + 1));
    const shown = await content.locator('pre code').allTextContents();
    if (shown.length) {
      const blocks = node => node.type === 'code' ? [node.value.replace(/\r\n/g, '\n')] : node.children?.flatMap(blocks) ?? [];
      const originals = blocks(document);
      assert.ok(originals.some((_, start) => shown.every((s, j) => s.replace(/\n$/, '') === originals[start + j])),
        'Code in public citation changed or moved out of order');
      console.log({ checkedCitationCode: shown.length });
    }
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
      if (capture) await captureCard({ path: path.join(out, 'paused.png') });
      await player.getByRole('button', { name: '收起讲解' }).click();
      await player.waitFor({ state: 'detached' });
      assert.ok(await play.evaluate(el => el === document.activeElement), 'Focus must return to the original citation');
      assert.ok(await content.isVisible());
      console.log('Playback paused and returned to its original open citation');
    }
    await button.click();
  }
  console.log({ checkedCitations: count });
  if (!visible) assert.equal((await captureCard()).hidden, true, 'Desktop surfaced during hidden QA');
  if (stats.sourceRead) {
    assert.ok(!stats.sourceRead.missing && !stats.sourceRead.mismatch, 'Opened source lost or reassigned while reading');
    assert.ok(stats.sourceRead.maxShift <= 2, 'Opened source moved while reading');
  }
  if (stats.readBack?.matched && stats.readBack.changes) {
    assert.ok(stats.readBack.maxShift <= 2, 'Selected live chapter moved while reading');
  } else if (readBack) console.warn('No stable chapter with a subsequent layout change to measure');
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
