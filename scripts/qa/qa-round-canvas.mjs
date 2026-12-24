// Live desktop acceptance only. Supply trusted, non-sensitive prompts on stdin,
// one line per turn. Full access applies to this disposable workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

assert.ok(process.argv.includes('--real') && !process.stdin.isTTY, 'Pass --real and a fresh prompt on stdin');
let text = '';
for await (const part of process.stdin.setEncoding('utf8')) text += part;
const prompts = text.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
assert.ok(prompts.length > 0 && prompts.length <= 5 && prompts.every(s => s.length < 8000));
const model = process.env.WEAVE_QA_MODEL || 'opencode/deepseek-v4.1-flash-free';
assert.match(model, /^opencode(?:-go)?\/[a-z0-9.-]+$/i);
const shots = process.env.WEAVE_QA_SCREEN === '1';
// Only opt in for a harmless writing choice. Never accept a permission
// request, plan, or shell operation in response to a model question.
const choose = process.argv.includes('--choose-first');
const note = choose && prompts.length === 2 ? prompts.pop() : '';
if (choose) assert.equal(prompts.length, 1, 'Supply a choice-only prompt and optionally a line of additional guidance');
await mkdir('.qa', { recursive: true });
const out = await mkdtemp(path.resolve('.qa/open-rounds-'));
const profile = path.join(out, 'profile');
const workspace = path.join(profile, 'Workbench');
const errors = [];
let app, page;
try {
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  execFileSync('git', ['init', '--quiet', workspace]);
  Object.assign(process.env, { PI_WORKSPACE: workspace, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile,'studio.sqlite') });
  const { getStudioDatabase, closeStudioDatabase } = await import('../../electron/main/core/studio-db.cjs');
  getStudioDatabase().upsertWorkspace({cwd: workspace, name: 'Workbench'});
  closeStudioDatabase();
  console.log({ model, output: shots ? path.basename(out) : false });
  ({app, page} = await launchTestDesktop(workspace, profile, 1510, 1020, {extraArgs:['--weave-qa-hidden']}));
  page.on('pageerror', error => errors.push(error.name));
  const call = (key,...args) => page.evaluate(([k,a]) => window.piApi[k](...a), [key,args]);
  const wait = (ms = 360) => page.waitForTimeout(ms);
  const theme = async name => {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, name);
    await wait();
  };
  const capture = async name => {
    if (!shots) return;
    await wait();
    const png = await app.evaluate(async ({BrowserWindow}) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('renderer/index.html'));
      if (!win || win.isVisible() || win.isFocused()) throw Error('Expected hidden QA window');
      const frame = await win.webContents.capturePage(undefined, {stayHidden:true, stayAwake:true});
      if (frame.isEmpty()) throw Error('Empty capture');
      return frame.resize({ width: win.getContentBounds().width }).toPNG().toString('base64');
    });
    await writeFile(path.join(out, name + '.png'), Buffer.from(png,'base64'));
  };
  const tab = async name => {
    const target = page.locator('.t2-thread-tabs [aria-label="' + name + '"]');
    if (await target.getAttribute('aria-selected') !== 'true') await target.click();
    await wait();
  };
  const board = page.locator('.conversation-round');
  const click = async (label, scope = page) => {
    await scope.getByRole('button', {name: label, exact:true}).click();
    await wait();
  };
  const chooseSiblings = async () => {
    await page.locator('.round-context-trigger button').first().click();
    const dialog = page.locator('.round-context-dialog');
    await click('不带历史', dialog);
    const search = dialog.getByRole('searchbox');
    for (const number of [3,2]) {
      await search.fill('#' + number);
      await dialog.getByRole('checkbox').click();
    }
    await search.fill('');
    assert.equal(await dialog.locator('[role=checkbox][aria-checked=true]').count(), 2);
    await capture('context');
    await click('应用', dialog);
  };
  await page.locator('.spatial-shell').waitFor({ timeout: 30000 });
  await call('modeSet',{scope:'workspace',cwd:workspace,mode:'full'});
  const title = '对话与画板';
  const thread = await call('teamThreadCreate',workspace,{title,prompt:prompts[0],engineId:'opencode',
    model,permissionMode:'full_auto',isolation:'workspace',autoStart:false});
  assert.equal(thread.model, model);
  assert.equal(thread.engineId,'opencode');
  await page.evaluate(()=>localStorage.setItem('pi-studio:spatial-nav:v2',JSON.stringify({level:'desktop'})));
  await page.reload();
  await page.locator('.spatial-shell').waitFor({ timeout: 30000 });
  await page.locator('.launch-screen').waitFor({state:'hidden'});
  await page.locator('.spatial-folder-open').filter({hasText:'Workbench'}).first().click();
  await page.locator('.spatial-board-card').filter({hasText:title}).first().click();
  await page.locator('.t2-chat-feed').waitFor();
  await tab('画板');
  await theme('light');
  const stats = () => board.evaluateAll(nodes => nodes.map(node => {
    const body = node.querySelector('.round-content');
    return { width: node.offsetWidth, height: node.offsetHeight,
      overflow: Math.max(0, node.scrollWidth - node.clientWidth, body.scrollWidth - body.clientWidth),
      top: body.scrollTop, end: body.scrollHeight - body.clientHeight - body.scrollTop,
      files: node.querySelectorAll('.turn-file-row').length, tasks: node.querySelectorAll('.turn-todo-card').length };
  }));
  await page.evaluate(id => {
    window.roundSamples = [];
    window.piApi.onTeamStateChanged(event => {
      if (event.id !== id || !event.streamEvent) return;
      const {content, payload} = event.streamEvent;
      window.roundSamples.push([content?.length || 0,payload?.steps?.length || 0, payload?.todos?.length || 0]);
    });
  }, thread.id);
  const turns = choose ? [...prompts, null] : prompts;
  let expectedReply;
  for (const [index,prompt] of turns.entries()) {
    const start = Date.now();
    if (!index) await call('teamThreadDispatch',thread.id,{trigger:'initial'});
    else if (choose) {
      const question = page.locator('.thread-decision[data-decision=escalation]:not(.is-resolved)');
      await question.waitFor();
      await page.locator('.round-pending').click();
      await wait();
      const radio = question.getByRole('radio').first();
      await radio.click();
      const input = question.getByRole('textbox');
      const option = (await radio.textContent()).trim();
      assert.ok(option);
      assert.equal(await input.inputValue(),'');
      if (note) await input.fill(note);
      await click('清除选择', question);
      assert.equal(await radio.getAttribute('aria-checked'),'false');
      assert.equal(await input.inputValue(),note);
      await radio.click();
      expectedReply = [option, note].filter(Boolean).join('\n');
      await capture('choice-board');
      await tab('对话');
      await theme('dark');
      assert.equal(await input.inputValue(),note);
      assert.equal(await radio.getAttribute('aria-checked'),'true');
      await capture('choice-chat');
      await tab('画板');
      await click('回复并继续',question);
    } else {
      if (index === 2) {
        await board.first().getByText('从这里继续',{exact:true}).click();
        await wait();
      }
      if (index === 3) await chooseSiblings();
      const editor = page.locator('.weave-composer--chat [contenteditable]').first();
      await editor.fill(prompt);
      await editor.press('Enter');
    }
    let done = false, captured = false, checkedDock = false, readingAt = null;
    const sizes = new Set();
    while (Date.now() - start < 180000) {
      await wait(420);
      const result = await page.evaluate(id => {
        return window.piApi.teamThreadGet(id).then(detail => {
          const answers = detail.events.filter(e => e.kind === 'agent_turn');
          const ev = answers.at(-1), p = ev?.payload || {};
          const user = detail.events.find(e=>e.id===p.userEventId);
          const question = detail.events.some(e => e.kind==='escalation' && !e.resolved);
          const fail = !question && detail.thread.lastError || (p.error && 'Agent execution failed');
          return {n:answers.length, done:ev?.resolved, failure: fail ? String(fail).slice(0,130) : undefined,
            body:(p.finalContent || ev?.content || '').length, steps:p.steps?.length,
            tools:p.steps?.filter(s=>s.kind==='tool').map(s=>[s.name,s.status,!!s.patch]),
            tasks:p.todos?.length, tokens:detail.thread.totalTokens, turnTokens:p.tokens,
            selected:(user?.payload?.contextAnswerIds ?? p.contextAnswerIds)?.map(id=>answers.findIndex(a=>a.id===id)+1),
            parent:answers.findIndex(a=>a.id===p.parentAnswerEventId)+1,
            packets:window.roundSamples.length};
        });
      }, thread.id);
      if (result.failure) throw Error(result.failure);
      if (result.n < index + 1) continue;
      const rects = await stats();
      const node = rects[index];
      if (node) sizes.add(node.width + 'x' + node.height);
      if (!captured && node && !result.done && (node.tasks || result.body > 80)) {
        await capture('live-' + index);
        captured = true;
      }
      if (!result.done && node?.tasks && !checkedDock && readingAt === null) {
        await tab('对话');
        const dock = page.locator('.turn-todo-card[data-placement=dock]');
        if (await dock.count()) {
          assert.equal(await dock.count(),1);
          await capture('dock-' + index);
        }
        await tab('画板');
        checkedDock = true;
      }
      if (node && readingAt !== null && node.top > 2) throw Error('Reading position lost during streaming');
      if (node && !result.done && !node.tasks && node.top > 80 && result.body > 120 && readingAt === null) {
        await board.nth(index).locator('.round-content').evaluate(body=> { body.scrollTop = 0; });
        readingAt = result.packets;
      }
      if (result.done) {
        assert.ok(result.body > 0);
        await wait(550);
        const cards = await stats();
        console.log({ elapsed:Date.now()-start, ...result, sizes:[...sizes], card:cards[index],
          updatesWhileReading: readingAt === null ? 0 : result.packets - readingAt });
        if (readingAt !== null) assert.ok(cards[index].top < 2);
        assert.deepEqual([...sizes], ['576x408']);
        assert.equal(cards.length, index + 1);
        assert.ok(cards.every(c => c.width === 576 && c.height === 408 && !c.overflow));
        if (result.tasks) assert.equal(cards[index].tasks,1);
        if (result.tools?.some(([,status,patch]) => patch && status === 'completed')) assert.ok(cards[index].files > 0);
        if (index === 2) assert.equal(result.parent,1);
        if (index === 3) assert.deepEqual(result.selected,[2,3]);
        if (choose && index === 1) {
          assert.equal(result.parent,1);
          assert.equal(await page.evaluate(async ([id,expected]) => {
            const {events} = await window.piApi.teamThreadGet(id);
            const replies = events.filter(e=>e.kind === 'escalation' && e.resolved);
            return replies.length === 1 && replies[0].payload.reply === expected;
          }, [thread.id,expectedReply]), true);
        }
        done = true;
        break;
      }
    }
    assert.ok(done,'Live turn did not finish');
    await capture('round-'+index);
    if (index === 2) {
      await theme('dark');
      await capture('branches');
      await theme('light');
    }
    const card = board.nth(index);
    if (await card.locator('.turn-todo-card').count()) {
      if (await card.locator('[aria-label=定位本轮任务]').count()) await click('定位本轮任务', card);
      const toggle = card.locator('.turn-todo-toggle');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      await capture('tasks-' + index);
      await toggle.click();
    }
    if (await card.locator('.turn-file-row').count()) {
      if (await card.locator('[aria-label=定位本轮改动]').count()) await click('定位本轮改动', card);
      const change = card.locator('button.turn-file-main[aria-expanded]').first();
      if (await change.count()) {
        await change.click();
        await card.locator('.turn-file-patches').first().waitFor();
        await wait();
        assert.ok(await card.locator('.turn-file-patches').first().evaluate(panel => {
          const {top,bottom} = panel.closest('.round-content').getBoundingClientRect();
          const rect = panel.getBoundingClientRect();
          return rect.top >= top - 1 && rect.bottom <= bottom + 1;
        }), 'Patch falls outside the visible area');
        await capture('patch-' + index);
        await change.click();
      }
    }
  }
  const last = board.last();
  // Read a real block in the middle of a long answer across a change in
  // column width. Short answers have no interior passage to preserve.
  const passage = await last.evaluate(article => {
    const body = article.querySelector('.round-content');
    const blocks = Array.from(body.querySelectorAll('.t2-msg-markdown :is(p,tr,h2,h3,li)'));
    if (body.scrollHeight < 3 * body.clientHeight || blocks.length < 6) return null;
    const index = Math.floor(blocks.length / 2);
    const node = blocks[index];
    body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
    return index;
  });
  await wait();
  await click('放大卡片',last);
  if (passage !== null) {
    const seen = await last.evaluate((node,i) => {
      const frame = node.querySelector('.round-content').getBoundingClientRect();
      const content = node.querySelectorAll('.t2-msg-markdown :is(p,tr,h2,h3,li)')[i].getBoundingClientRect();
      return content.bottom > frame.top && content.top < frame.bottom;
    }, passage);
    assert.ok(seen, 'Reader lost the current passage');
    await capture('passage');
  }
  console.log({ passage });
  assert.ok((await stats()).at(-1).height > 408);
  const directory = page.locator('.t2-chat-feed-wrap > .round-directory');
  const search = directory.getByRole('searchbox');
  const target = page.locator('.round-context-trigger button').first();
  const destination = await target.getAttribute('aria-label');
  const inspectReader = async (index, narrow = false) => {
    const visible = page.locator('.conversation-round:visible');
    assert.equal(await visible.count(),1);
    assert.equal(await visible.getAttribute('data-round-id'),await board.nth(index).getAttribute('data-round-id'));
    assert.equal(await directory.locator('[aria-current=location]').getAttribute('data-number'),String(index + 1));
    assert.equal(await target.getAttribute('aria-label'),destination);
    const bounds = await visible.evaluate(node => {
      const host = node.closest('.t2-chat-feed');
      const rect = node.getBoundingClientRect(), frame = host.getBoundingClientRect();
      const content = node.querySelector('.round-content');
      const top = node.querySelector('header').getBoundingClientRect().top;
      const bottom = node.querySelector('footer').getBoundingClientRect().bottom;
      const hit = y => node.contains(document.elementFromPoint(rect.left + rect.width / 2,y));
      return {top, bottom, width:rect.width, height:rect.height, frame:[frame.top,frame.bottom],
        left:host.scrollLeft, outer:host.scrollTop, inner:content.scrollTop,
        overflow:content.scrollWidth - content.clientWidth,
        fits: rect.left >= frame.left - 1 && rect.right <= frame.right + 1 && top >= frame.top - 1
          && bottom <= frame.bottom + 1 && hit(top + 10) && hit(bottom - 10)};
    });
    assert.ok(bounds.fits && (narrow || bounds.width > 576) && bounds.overflow <= 0, JSON.stringify(bounds));
  };
  await last.locator('.round-content').evaluate(body => { body.scrollTop = 0; });
  await capture('reading');
  await inspectReader(turns.length-1);
  const chapters = directory.locator('.round-sections button');
  const chapterCount = await chapters.count();
  const headings = last.locator('.t2-msg-markdown :is(h1,h2,h3,h4)');
  if (await headings.count() >= 2) {
    assert.equal(chapterCount, await headings.count());
    const chapter = Math.floor(chapterCount / 2);
    await chapters.nth(chapter).click();
    await wait();
    assert.ok(await headings.nth(chapter).evaluate(el => {
      const frame = el.closest('.round-content').getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return rect.top >= frame.top - 1 && rect.top < frame.bottom;
    }), 'Chapter outside reader');
    await capture('chapter');
  }
  console.log({chapterCount});
  await search.fill('#1');
  assert.equal(await directory.locator('.round-directory-list button').count(),1);
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  await wait();
  await inspectReader(0);
  await search.fill('');
  await theme('dark');
  await capture('directory-dark');
  const initial = (await stats())[0];
  if (initial.files) {
    await click('有改动', directory);
    await directory.locator('[data-number="1"]').click();
    await wait();
    await inspectReader(0);
    await capture('directory-files');
    await click('全部', directory);
  }
  if (initial.tasks) {
    await click('有任务', directory);
    await directory.locator('[data-number="1"]').click();
    await wait();
    await inspectReader(0);
    await click('全部', directory);
  }
  if (prompts.length >= 4) {
    // #1 was omitted from the manually composed #2+#3 history. Looking it
    // up must not change where the next message will be sent.
    await click('在对话中查看',board.first());
    assert.equal(await target.getAttribute('aria-label'),destination);
    assert.equal(await page.locator('.chat-round').count(),turns.length);
    await click('打开轮次目录');
    const dialog = page.getByRole('dialog', {name:'浏览轮次'});
    const query = dialog.getByRole('searchbox');
    await query.fill('#2');
    await capture('lookup');
    await query.press('Enter');
    await dialog.waitFor({state:'hidden'});
    await wait();
    assert.equal(await target.getAttribute('aria-label'),destination);
    // Exercise the same live transcript through repeated filter changes.
    // Check each painted frame as well as the final list after the switch.
    await page.evaluate(() => {
      window.emptyFrames = 0;
      const sample = () => {
        if (!document.querySelector('.t2-chat-feed .t2-msg-user')?.getClientRects().length) window.emptyFrames++;
        window.filterFrame = requestAnimationFrame(sample);
      };
      sample();
    });
    for (let i = 0; i < 5; i++) {
      const all = i % 2 === 1;
      await click(all ? '显示全部 ' + turns.length + ' 轮' : '只看当前支路');
      const subset = await page.evaluate(() => ({
        cards: document.querySelectorAll('.chat-round').length,
        questions: document.querySelectorAll('.t2-chat-feed .t2-msg-user').length,
        failure: document.querySelector('.app-error-boundary')?.innerText?.slice(0,220),
      }));
      const expected = all ? turns.length : turns.length - 1;
      assert.equal(subset.questions,expected,JSON.stringify({...subset,errors}));
      assert.equal(await target.getAttribute('aria-label'),destination);
    }
    const emptyFrames = await page.evaluate(() => {
      cancelAnimationFrame(window.filterFrame);
      return window.emptyFrames;
    });
    console.log({branchSwitches:5, emptyFrames});
    assert.equal(emptyFrames,0);
    await capture('filtered');
    await tab('画板');
  }
  await theme('light');
  await directory.locator('[data-number="' + turns.length + '"]').click();
  await wait();
  await inspectReader(turns.length-1);
  await click('恢复默认大小',last);
  assert.equal((await stats()).at(-1).height,408);
  const checkSources = async () => {
    if (prompts.length < 4) return;
    assert.equal(await page.locator('.round-links > path[data-reference=true]').count(), 1);
    assert.match(await board.nth(3).locator('.round-history summary').innerText(), /#2、#3/);
  };
  await checkSources();
  await click('总览路径');
  await capture('overview');
  assert.equal(await board.locator('.round-summary').count(), turns.length);
  assert.ok(await board.locator('.round-summary > small').last().innerText());
  await checkSources();
  await click('改为横向布局');
  await capture('horizontal');
  await click('展开节点');
  await checkSources();
  await click('改为纵向布局');
  await board.locator('.round-content').evaluateAll(bodies => bodies.forEach(body => body.scrollTop = 0));
  await wait();
  for (const name of ['light','dark']) {
    await theme(name);
    await tab('画板');
    await checkSources();
    assert.ok((await stats()).every(c=>!c.overflow));
    await capture('board-'+name);
    await tab('对话');
    assert.ok(await page.locator('.t2-chat-feed').evaluate(el => el.scrollWidth <= el.clientWidth));
    await capture('chat-'+name);
  }
  await tab('画板');
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(980,720));
  await wait();
  await click('定位当前轮次');
  await capture('narrow');
  await click('分栏阅读');
  assert.equal(await directory.isVisible(),false);
  await click('打开轮次目录');
  const lookup = page.getByRole('dialog', {name:'浏览轮次'});
  await capture('narrow-lookup');
  await lookup.locator('[data-number="' + turns.length + '"]').click();
  await lookup.waitFor({state:'hidden'});
  await wait();
  await capture('narrow-reader');
  await inspectReader(turns.length-1,true);
  assert.equal(await target.getAttribute('aria-label'),destination);
  assert.equal((await stats()).at(-1).overflow,0);
  await click('返回节点');
  assert.ok((await stats()).every(c=>!c.overflow));
  await click('在对话中查看',last);
  assert.equal(await page.locator('.t2-thread-tabs [aria-label=对话]').getAttribute('aria-selected'),'true');
  await capture('chat-narrow');
  assert.deepEqual(errors,[]);
} catch (error) {
  if (page && !page.isClosed()) {
    console.error({ errors, state: await page.evaluate(() => ({
      ready: document.readyState, shell: !!document.querySelector('.spatial-shell'),
      boundary: document.querySelector('.app-error-boundary')?.innerText?.slice(0,180),
    })).catch(() => undefined) });
  }
  throw error;
} finally {
  try { await app?.close(); }
  finally { await rm(shots ? profile : out, {recursive:true,force:true}); }
}
