// WEAVE_QA_SCREEN=1 keeps a light/dark, wide/narrow comparison for review.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';
import { textContrast } from './fixtures/text-contrast.mjs';

// Sample the actual painted fill on either side of each bubble. Different CSS
// declarations alone can't rule out a transparent or indistinguishable bubble.
async function checkBubbles(page, image, mode) {
  const prompts = page.locator('[data-case="short"] .conversation-prompt');
  const colors = await prompts.evaluateAll(async (nodes, data) => {
    const png = new Image();
    png.src = 'data:image/png;base64,' + data;
    await png.decode();
    const canvas = document.createElement('canvas');
    canvas.width = png.width;
    canvas.height = png.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(png, 0, 0);
    return nodes.map(node => {
      const box = node.getBoundingClientRect();
      const text = node.querySelector('.user-text-disclosure').getBoundingClientRect();
      const pixel = dx => [...ctx.getImageData(box.left + dx, box.top + box.height / 2, 1, 1).data].slice(0, 3);
      const row = node.closest('[data-case]').getBoundingClientRect();
      return { lane: node.closest('[data-chat]').dataset.chat, text: node.innerText.trim(),
        inside: pixel(5), outside: pixel(-10), start: text.left - box.left, end: box.right - text.right,
        edge: row.right - box.right, width: box.width, line: parseFloat(getComputedStyle(node).lineHeight), height: text.height };
    });
  }, image.toString('base64'));
  assert.equal(colors.length, 3);
  for (const sample of colors) {
    const reason = mode + ' ' + JSON.stringify(sample);
    assert.equal(sample.text, '帮我梳理整体架构');
    assert.ok(sample.start >= 10 && sample.end >= 10 && Math.abs(sample.edge) <= 1, reason);
    assert.ok(sample.height <= sample.line + 1 && sample.width < 220, reason);
    assert.ok(sample.inside.every((value, i) => Math.abs(value - sample.outside[i]) >= 10), reason);
  }
  for (const ratio of await prompts.evaluateAll(textContrast)) assert.ok(ratio >= 4.5, mode + ' text contrast ' + ratio);
}

// Crop the rendered content, not the full reading column or hidden toolbar.
async function capturePrompt(page, chat) {
  const clip = await page.locator(`[data-chat="${chat}"] [data-case="mixed"]`).evaluate(row => {
    const selector = '.t2-msg-sender, .user-attachments, .conversation-prompt';
    const boxes = Array.from(row.querySelectorAll(selector), el => el.getBoundingClientRect());
    const x = Math.floor(Math.min(...boxes.map(box => box.left))) - 12;
    const y = Math.floor(Math.min(...boxes.map(box => box.top))) - 12;
    const width = Math.ceil(Math.max(...boxes.map(box => box.right))) + 12 - x;
    const height = Math.ceil(Math.max(...boxes.map(box => box.bottom))) + 12 - y;
    return { x, y, width, height };
  });
  return page.screenshot({ clip, scale: 'device', animations: 'disabled' });
}

// Keep the entire reading width so the previews also show the message proportions.
async function captureColumn(page) {
  const clip = await page.locator('[data-chat="temporary"] .temporary-messages').evaluate(column => {
    const { left, width } = column.getBoundingClientRect();
    const first = column.querySelector('[data-case="short"] .conversation-prompt').getBoundingClientRect();
    const last = column.querySelector('[data-case="mixed"] .conversation-prompt').getBoundingClientRect();
    const y = Math.floor(first.top) - 12;
    return { x: Math.round(left), y, width: Math.round(width), height: Math.ceil(last.bottom) + 12 - y };
  });
  assert.equal(clip.width, 760);
  return page.screenshot({ clip, scale: 'css', animations: 'disabled' });
}

function measureAttachments(row) {
  const bounds = el => {
    const { top, bottom, left, right, height } = el.getBoundingClientRect();
    return { top, bottom, left, right, height };
  };
  const attachments = row.querySelector('.user-attachments');
  const tiles = Array.from(attachments.querySelectorAll('.conversation-image-tile, .prompt-image-missing'));
  const files = Array.from(attachments.querySelectorAll('.attachment-card'));
  const prompt = row.querySelector('.conversation-prompt');
  const containers = [row, prompt, attachments, ...files, ...attachments.querySelectorAll('.conversation-image-strip')];
  return {
    width: window.innerWidth,
    overflow: Math.max(...containers.filter(Boolean).map(el => el.scrollWidth - el.clientWidth)),
    lane: bounds(row.closest('[data-chat]')), row: bounds(row), box: bounds(attachments),
    images: tiles.map(bounds), files: files.map(bounds), prompt: prompt && bounds(prompt),
  };
}

function contains(outer, inner) {
  return inner.top >= outer.top - 1 && inner.left >= outer.left - 1
    && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
}

async function checkLayout(row, reason) {
  const layout = await row.evaluate(measureAttachments);
  const { lane, box, images, files, prompt, width } = layout;
  const context = reason + ' ' + JSON.stringify(layout);
  assert.ok(layout.overflow <= 1 && contains(lane, box) && contains(layout.row, box), context);
  const items = [...images, ...files];
  for (const [i, item] of items.entries()) {
    assert.ok(contains(box, item) && item.height > 0 && item.right - item.left > item.height, context);
    assert.ok(Math.abs(item.height - items[0].height) <= 1, context);
    for (const other of items.slice(0, i)) {
      const overlapX = Math.min(item.right, other.right) - Math.max(item.left, other.left);
      const overlapY = Math.min(item.bottom, other.bottom) - Math.max(item.top, other.top);
      assert.ok(overlapX <= 1 || overlapY <= 1, context);
    }
  }
  if (prompt) {
    assert.ok(contains(lane, prompt) && contains(layout.row, prompt), context);
    assert.ok(Math.abs(layout.row.right - prompt.right) <= 1 && Math.abs(box.right - prompt.right) <= 1, context);
    assert.ok(prompt.top >= box.bottom && prompt.top - box.bottom <= 16, context);
    const height = prompt.bottom - box.top;
    const sameLine = Math.max(...items.map(item => item.top)) < Math.min(...items.map(item => item.bottom));
    if (width >= 640) assert.ok(sameLine, context);
    if (width === 360) {
      assert.ok(!sameLine, context);
      assert.equal(new Set(items.map(item => Math.round(item.top))).size, 2, context);
    }
    return height;
  }
}

function fileDetails(file) {
  const icon = file.querySelector('.attachment-thumbnail > .attachment-format[data-file-icon]');
  const info = file.querySelector('.attachment-format + .attachment-file-info');
  const caption = info?.querySelector('.studio-filename');
  const meta = info?.querySelector('.studio-filename + .attachment-file-meta');
  const describedBy = (file.getAttribute('aria-describedby') || '').split(/\s+/)
    .map(id => document.getElementById(id)?.textContent);
  return {
    kind: icon?.dataset.fileIcon,
    caption: caption?.clientWidth ? caption.textContent : null,
    tail: caption?.matches('.attachment-stem') && caption.lastElementChild.scrollWidth <= caption.lastElementChild.clientWidth + 1
      ? caption.lastElementChild.textContent : null,
    meta: meta?.clientWidth && meta.scrollWidth <= meta.clientWidth + 1 ? meta.innerText.trim() : '',
    horizontal: icon && info && icon.getBoundingClientRect().right <= info.getBoundingClientRect().left + 1,
    preview: !!file.querySelector('.attachment-preview, canvas, img:not(.studio-file-icon)'),
    title: file.title,
    accessible: [file.getAttribute('aria-label'), file.querySelector('button')?.getAttribute('aria-label'),
      file.getAttribute('aria-description'), ...describedBy].join(' '),
  };
}

async function checkFileCards(files, attachments, reason, hasSize = true) {
  for (const [index, { name, bytes }] of attachments.entries()) {
    const label = await files.nth(index).evaluate(fileDetails);
    const context = reason + ' ' + JSON.stringify(label);
    const ext = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
    assert.equal(label.kind, ['pdf', 'table', 'word'][index], context);
    assert.equal(label.preview, false, context);
    assert.ok(label.horizontal, context);
    assert.equal(label.caption, name.slice(0, name.lastIndexOf('.')), context);
    if (ext === 'DOCX') assert.equal(label.tail, '12 月', context);
    assert.equal(label.meta, hasSize ? ext + ' · ' + bytes / 1024 + ' KB' : ext, context);
    assert.ok(label.title.includes(name) && label.accessible.includes(name), context);
  }
}

async function checkAttachments(page, chat, mode) {
  const lane = page.locator(`[data-chat="${chat}"]`);
  const only = lane.locator('[data-case="only"]');
  const mixed = lane.locator('[data-case="mixed"]');
  const files = mixed.locator('.user-attachments .attachment-card');
  const images = mixed.locator('.user-attachments .conversation-image-tile');
  const reason = mode + ' ' + chat;
  assert.equal(await only.locator('.conversation-prompt').count(), 0, reason + ' empty bubble');
  assert.equal(await only.locator('.user-attachments').count(), 1, reason);
  if (chat !== 'temporary') {
    assert.equal(await lane.locator('[data-case="short"] .t2-msg-sender').innerText(), '你');
    assert.ok(await only.locator('.prompt-image-missing').isVisible(), reason);
  }
  assert.equal(await files.count(), 3, reason);
  assert.equal(await images.count(), 2, reason);
  assert.equal(await mixed.locator('.user-attachments + .conversation-prompt').count(), 1, reason);
  await checkLayout(only, reason + ' only');
  const height = await checkLayout(mixed, reason + ' mixed');
  const attachments = await page.evaluate(() => window.probe.files);
  // Older member events omit the byte count. Never invent a zero in their place.
  await checkFileCards(files, attachments, reason, chat !== 'member');
  // The project row has a failed asset in the middle. Skip it when paging.
  const skipMissing = chat === 'project';
  await (skipMissing ? only.locator('.conversation-image-tile') : images).first().click();
  const close = page.getByRole('button', { name: '关闭图片预览' });
  await close.waitFor();
  if (skipMissing) {
    const preview = page.locator('.studio-lightbox .yarl__slide_current');
    await preview.locator('img[alt="图标 1"]').waitFor();
    await page.getByRole('button', { name: '下一张', exact: true }).click();
    await preview.locator('img[alt="图标 2"]').waitFor();
    await page.getByRole('button', { name: '上一张', exact: true }).click();
    await preview.locator('img[alt="图标 1"]').waitFor();
  }
  await page.keyboard.press('Escape');
  await close.waitFor({ state: 'hidden' });

  const expected = [];
  await images.last().focus();
  for (const [index, { name }] of attachments.entries()) {
    const file = files.nth(index);
    await page.keyboard.press('Tab');
    assert.ok(await file.evaluate(node => node === document.activeElement), reason + ' Tab ' + name);
    await page.keyboard.press('Enter');
    expected.push((chat === 'temporary' ? 'preview:' : 'attachment:') + '/uploads/' + name);
  }
  if (chat !== 'temporary') {
    await only.getByRole('button', { name: '打开项目文件 App.tsx' }).click();
    await only.getByRole('button', { name: '显示文件夹 docs' }).click();
    expected.push('workspace:src/App.tsx', 'reveal:/sample/docs');
  }
  assert.deepEqual(await page.evaluate(() => window.probe.opened.splice(0)), expected, reason);
  return height;
}

async function checkDraft(page, mode) {
  const composer = page.locator('[data-draft] form');
  const strip = composer.locator('.attachment-strip');
  const cards = strip.locator('.composer-attachment');
  const items = await cards.evaluateAll(nodes => nodes.map(node => {
    const { width, height, top } = node.getBoundingClientRect();
    return { width, height, top, photo: !!node.querySelector('.composer-image-preview-trigger img')?.naturalWidth };
  }));
  assert.equal(items.length, 5, mode);
  const attachments = await page.evaluate(() => window.probe.files);
  const names = attachments.map(file => file.name);
  await checkFileCards(strip.locator('.composer-attachment.is-file'), attachments, mode + ' draft');
  assert.deepEqual(items.map(item => item.photo), [true, true, false, false, false], mode);
  assert.ok(items.every(item => Math.abs(item.height - items[0].height) <= 1 && item.top === items[0].top
    && item.width > item.height && item.height > 0), mode + ' ' + JSON.stringify(items));
  assert.ok(await composer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), mode);
  const remove = cards.last().getByRole('button', { name: '移除 ' + names[2] });
  await remove.focus();
  await page.keyboard.press('Enter');
  assert.equal(await cards.count(), 4, mode);
  const editor = composer.locator('[contenteditable]');
  for (const action of ['paste', 'drop']) {
    await editor.evaluate((node, action) => {
      const input = new DataTransfer();
      input.items.add(new File(['sample'], action + '.txt', { type: 'text/plain' }));
      const options = { bubbles: true, cancelable: true };
      node.dispatchEvent(action === 'paste' ? new ClipboardEvent(action, { ...options, clipboardData: input })
        : new DragEvent(action, { ...options, dataTransfer: input }));
    }, action);
    await strip.getByRole('button', { name: '移除 ' + action + '.txt' }).waitFor();
  }
  const send = composer.getByRole('button', { name: '发送', exact: true });
  await send.click();
  assert.equal(await cards.count(), 6, mode + ' keep attachments if send fails');
  await send.click();
  await strip.waitFor({ state: 'hidden' });
  const sent = await page.evaluate(() => window.probe.sent.map(payload => ({
    markers: payload.referencedFiles.map(item => item.marker),
    sizes: payload.referencedFiles.map(item => item.bytes),
    images: payload.images.filter(img => img.dataUrl.startsWith('data:image/png;base64,')).length,
  })));
  assert.equal(sent.length, 2);
  for (const item of sent) assert.deepEqual(item, {
    images: 2, markers: [...names.slice(0, 2), 'paste.txt', 'drop.txt'].map(s => '@' + s),
    sizes: [attachments[0].bytes, attachments[1].bytes, 6, 6],
  });
}

async function checkTools(page, mode, images) {
  const form = page.locator('[data-draft] form');
  const plus = form.getByRole('button', { name: '添加与更多' });
  const warning = form.getByRole('button', { name: '上下文估算已用 75%' });
  const menu = page.getByRole('menu', { name: '添加与更多' });
  const usage = page.getByRole('dialog', { name: '上下文窗口' });
  const chooser = page.getByRole('dialog', { name: '选择上下文' });
  const fits = async () => assert.ok(await form.locator('.weave-composer-footer').evaluate(row =>
    row.scrollWidth <= row.clientWidth + 1 && [...row.querySelectorAll('button')].every(b =>
      b.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1)), mode);
  const elevated = mode === 'light-360';
  assert.equal(await form.locator('.weave-composer-tools button').count(), elevated ? 2 : 1);
  await fits();
  if (process.env.WEAVE_QA_SCREEN) {
    images.set('composer-' + mode, await form.screenshot({ animations: 'disabled', scale: 'css' }));
  }
  if (elevated) await warning.click();
  else {
    await plus.press('ArrowDown');
    await menu.getByRole('menuitem', { name: '上下文用量' }).click();
  }
  await usage.waitFor();
  assert.equal(await usage.getByRole('button', { name: '立即压缩' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  await usage.waitFor({ state: 'hidden' });
  await (elevated ? warning : plus).and(page.locator(':focus')).waitFor();
  await plus.click();
  if (process.env.WEAVE_QA_SCREEN) {
    images.set('tools-' + mode, await menu.screenshot({ animations: 'disabled', scale: 'css' }));
  }
  await menu.getByRole('menuitem', { name: '选择上下文' }).click();
  await chooser.getByRole('button', { name: '不带历史', exact: true }).click();
  await chooser.getByRole('button', { name: '应用' }).click();
  await chooser.waitFor({ state: 'hidden' });
  await form.getByRole('button', { name: '选择上下文，不带历史' }).waitFor();
  await fits();
  await form.getByRole('button', { name: '恢复自动上下文' }).click();
  assert.equal(await form.locator('.round-context-trigger').count(), 0);
}

await withConversationRenderer('conversation-prompts', async (page, origin, images) => {
  await page.addInitScript(() => { window.includeDraft = true; });
  for (const width of [960, 640, 360]) {
    await page.setViewportSize({ width, height: width === 360 ? 2600 : 2150 });
    for (const theme of ['light', 'dark']) {
      const mode = theme + '-' + width;
      await page.mouse.move(0, 0);
      await page.goto(mode === 'light-360' ? origin + '?warning' : origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.locator('.conversation-image-tile.is-ready').nth(9).waitFor({ timeout: 30000 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await checkTools(page, mode, images);
      await page.locator('[data-draft]').getByRole('button', { name: '添加与更多', exact: true }).click();
      await page.getByRole('menuitem', { name: /^添加附件/ }).click();
      await page.mouse.move(0, 0);
      await page.locator('[data-draft] .composer-attachment').nth(4).waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.querySelectorAll('.user-attachments img, .composer-attachments img'), icon => icon.decode()));
      });
      const png = await page.screenshot({ scale: 'css', animations: 'disabled' });
      if (process.env.WEAVE_QA_SCREEN) {
        images.set(mode, png);
        images.set('draft-' + mode, await page.locator('[data-draft] form').screenshot({ animations: 'disabled' }));
        for (const chat of ['project', 'temporary']) images.set(chat + '-' + mode, await capturePrompt(page, chat));
        if (width === 960) images.set('column-' + theme, await captureColumn(page));
      }
      await checkBubbles(page, png, mode);
      await checkDraft(page, mode);
      const heights = {};
      for (const chat of ['project', 'member', 'temporary']) heights[chat] = await checkAttachments(page, chat, mode);
      console.log(mode, '混合消息高度 (px)', heights);
    }
  }
});
console.log('PASS · 明暗与宽窄布局、气泡、图片预览、无封面文件卡片，以及选择、粘贴、拖放、移除、重试和发送');
