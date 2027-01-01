import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('composer-motion', async (page, origin, images) => {
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 690, height: 730 });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const wave = page.locator('.dictation-wave');
  const meter = page.locator('.context-fold');
  const afterFrames = count => page.evaluate(n => new Promise(resolve => {
    function step() { if (--n <= 0) resolve(); else requestAnimationFrame(step); }
    requestAnimationFrame(step);
  }), count);
  const sample = locator => locator.evaluate(el => {
    const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height);
    if (!pixels.data.some(value => value)) throw Error('Empty motion canvas');
    return [el.width, el.height, pixels.data.reduce((sum, v, i) => i % 4 === 3 ? sum + v : sum, 0)].join('/');
  });
  const motion = async (locator, expected) => {
    await afterFrames(3);
    const previous = await sample(locator);
    await afterFrames(4);
    const next = await sample(locator);
    assert.equal(previous !== next, expected, locator + ': ' + previous + ' → ' + next);
  };
  await wave.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await motion(wave, false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.reducedMotion = 'false';
  });
  await motion(wave, true);
  const bar = page.locator('.inline-dictation-bar');
  const caption = bar.locator('.dictation-preview');
  const height = async () => (await bar.boundingBox()).height;
  const baseHeight = await height();
  const checkSignal = async name => {
    await page.waitForTimeout(450);
    const [w, h] = await wave.evaluate(el => {
      const { width, height } = el;
      const pixels = el.getContext('2d').getImageData(0, 0, width, height).data;
      let top = height, bottom = 0, left = width, right = 0;
      for (let i = 0; i < width * height; i++) {
        if (pixels[4 * i + 3] < 64) continue;
        const y = Math.floor(i / width);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        left = Math.min(left, i % width);
        right = Math.max(right, i % width);
      }
      return [(right - left) / width, (bottom - top) / height];
    });
    assert.ok(w > .7 && h > .15, name + ' wave collapsed ' + [w, h]);
    assert.equal(await height(), baseHeight);
    if (process.env.WEAVE_QA_SCREEN) images.set(name, await bar.screenshot({ scale: 'css' }));
  };
  await checkSignal('quiet');
  await click('实时');
  await caption.waitFor();
  await checkSignal('live');
  await click('长句');
  const tailVisible = el => {
    const outer = el.getBoundingClientRect(), inner = el.firstElementChild.getBoundingClientRect();
    return inner.left < outer.left && inner.right <= outer.right && inner.right > outer.right - 40;
  };
  assert.ok(await caption.evaluate(tailVisible));
  await click('完成');
  await checkSignal('confirm');
  assert.ok((await caption.innerText()).endsWith('最后几个字'));
  await click('轻声');
  await click('完成');
  await checkSignal('batch');
  await motion(wave, true);
  assert.equal(await caption.count(), 0);
  assert.equal(await page.getByRole('textbox').innerText(), '原文，。');
  await click('轻声');
  await click('写入');
  await page.locator('.dictation-arrival').waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => Array.from(CSS.highlights.get('dictation-arrival'), String).join('')), '整理讨论记录');
  await page.keyboard.press('Escape');
  await page.locator('.dictation-arrival').waitFor({ state: 'detached' });
  const editor = page.getByRole('textbox');
  assert.equal(await editor.innerText(), '原文，整理讨论记录。');
  assert.equal(await page.evaluate(() => getSelection().anchorOffset), 9);
  assert.equal(await page.evaluate(() => CSS.highlights.has('dictation-arrival')), false);
  await editor.press('ControlOrMeta+z');
  assert.equal(await editor.innerText(), '原文，。');
  assert.equal(await page.evaluate(() => getSelection().anchorOffset), 3);
  await click('写入');
  await page.locator('.dictation-arrival').waitFor({ state: 'attached' });
  await page.locator('.dictation-arrival').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => CSS.highlights.has('dictation-arrival')), false);
  assert.equal(await editor.innerText(), '原文，整理讨论记录。');
  await editor.press('ControlOrMeta+z');
  await click('跨行');
  await page.locator('.dictation-arrival').waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => Array.from(CSS.highlights.get('dictation-arrival'), String).join('')), '第一行\n第二行👩‍💻');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.dictation-arrival').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => CSS.highlights.has('dictation-pending')), false);
  assert.equal(await editor.innerText(), '原文，第一行\n第二行👩‍💻。');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await editor.press('ControlOrMeta+z');
  assert.equal(await editor.innerText(), '原文，。');
  // Reproduce the 463/1M skipped request. Check the intermediate DOM before
  // completion too, since a single frame of toolbar movement is visible.
  await click('小用量');
  await click('查看用量');
  const action = page.locator('.context-usage-footer .settings-outline');
  const trigger = page.locator('.context-usage-trigger');
  await action.waitFor();
  const quick = await action.evaluate(async button => {
    const panel = button.closest('.context-usage-panel');
    const host = button.closest('[data-requests]');
    const model = host.querySelector('.thread-model-trigger');
    const complete = Array.from(document.querySelectorAll('button')).find(item => item.textContent === '无新读数');
    const snapshot = () => [button.textContent, button.offsetWidth, button.offsetLeft, panel.offsetHeight,
      model.offsetLeft, getComputedStyle(model).opacity, !!host.querySelector('.context-usage-trigger'),
      !!button.querySelector('.loading-indicator'), button.disabled];
    button.focus();
    const before = snapshot();
    button.click();
    await Promise.resolve();
    const during = snapshot();
    const locked = button.getAttribute('aria-disabled');
    button.click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    const nextFrame = snapshot();
    complete.click();
    await Promise.resolve();
    return { before, during, nextFrame, after: snapshot(), locked, focused: document.activeElement === button, calls: host.dataset.requests };
  });
  assert.deepEqual(quick.during, quick.before);
  assert.deepEqual(quick.nextFrame, quick.before);
  assert.deepEqual(quick.after, quick.before);
  assert.equal(quick.locked, 'true');
  assert.equal(quick.focused, true);
  assert.equal(quick.calls, '1');
  await page.keyboard.press('Escape');
  await click('正常用量');
  await click('查看用量');
  await click('立即压缩');
  await page.getByRole('button', { name: '正在压缩', exact: true }).waitFor();
  assert.equal(await trigger.count(), 0);
  await motion(meter, true);
  await motion(wave, true);
  assert.match(await page.locator('.context-usage-hero').innerText(), /86\.0%/);
  if (process.env.WEAVE_QA_SCREEN) images.set('fold', await page.screenshot({ scale: 'css' }));
  await page.keyboard.press('Escape');
  await trigger.waitFor();
  await trigger.click();
  await action.waitFor();
  assert.equal(await trigger.count(), 1);
  // The buttons outside the popover would dismiss it on pointerdown.
  await page.getByText('无新读数', { exact: true }).evaluate(button => button.click());
  await page.getByRole('button', { name: '立即压缩' }).waitFor();
  assert.match(await page.locator('.context-usage-hero').innerText(), /86\.0%/);
  await click('立即压缩');
  await page.getByText('新读数', { exact: true }).evaluate(button => button.click());
  await page.getByText('31.0%', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await meter.waitFor({ state: 'detached' });
  const host = page.locator('.weave-composer, .temporary-composer');
  const drag = type => host.evaluate((node, type) => {
    const dataTransfer = new DataTransfer();
    for (const [name, type] of [['数据.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      ['方案.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['构图.png', 'image/png'], ['演示.mp4', 'video/mp4']]) dataTransfer.items.add(new File(['test'], name, { type }));
    const rect = node.getBoundingClientRect();
    node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer,
      clientX: rect.x + rect.width * .7, clientY: rect.top + 1 }));
  }, type);
  await drag('dragover');
  await page.locator('.attachment-magnet').waitFor({ state: 'attached' });
  await drag('dragleave');
  assert.equal(await page.locator('.attachment-magnet').count(), 0);
  assert.equal(await host.locator('.composer-attachment').count(), 0);
  await click('聊天输入框');
  await page.setViewportSize({ width: 690, height: 305 });
  await drag('dragover');
  await page.locator('.attachment-magnet').waitFor({ state: 'attached' });
  await afterFrames(16);
  const fan = page.locator('.attachment-magnet');
  assert.equal(await fan.getAttribute('data-count'), '4');
  assert.ok(await fan.evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, Math.round(canvas.height * .59));
    return data.filter((v, i) => i % 4 === 3 && v > 240).length > 2300;
  }), 'The stack above the rim must contain visible paper, not just an edge highlight.');
  if (process.env.WEAVE_QA_SCREEN) images.set('edge', await page.screenshot({ scale: 'css' }));
  await drag('drop');
  await page.locator('.attachment-arriving').first().waitFor({ state: 'attached' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
  await page.locator('.attachment-arriving, .attachment-magnet').first().waitFor({ state: 'detached' });
  assert.equal(await host.locator('.composer-attachment').count(), 4);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await wave.waitFor();
  await page.setViewportSize({ width: 330, height: 650 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await motion(wave, false);
  await click('长句');
  await motion(wave, false);
  assert.ok(await caption.evaluate(tailVisible));
  await click('完成');
  await motion(wave, false);
  await click('轻声');
  await drag('dragover');
  assert.equal(await page.locator('.attachment-magnet').count(), 0);
  await click('查看用量');
  await click('立即压缩');
  await page.getByRole('button', { name: '正在压缩', exact: true }).waitFor();
  await motion(meter, false);
  assert.ok(await page.locator('.context-usage-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  console.log('Composer motion passed for both themes, real DOM range, attachment landing, interruption and unchanged/new usage.');
});
