// WEAVE_QA_SCREEN=1 keeps light and dark comparisons in an isolated .qa directory.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

const answer = ':is(.t2-msg-markdown, .assistant-response.is-final-answer) > .markdown';
const nodes = {
  prompt: '.conversation-prompt :is(.user-text > span, .markdown > p)',
  progress: '.narrative-journal-note .markdown > p',
  summary: '.narrative-group-title',
  tool: '.narrative-step-trigger .narrative-step-prefix',
  status: '.narrative-live-label',
  answer: answer + ' > p',
  strong: answer + ' > p strong',
  title: answer + ' > h3',
  list: answer + ' > ul > li',
  code: answer + ' > ul code',
};
const lanes = ['project', 'member', 'temporary'];

// CSS font-family alone cannot verify which face rendered the Han and Latin glyphs.
async function fontsFor(page) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    for (const role of ['prompt', 'progress', 'tool', 'answer', 'strong']) {
      const faces = await Promise.all(lanes.map(async lane => {
        const selector = '[data-chat="' + lane + '"] ' + nodes[role];
        const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
        return fonts.map(font => font.familyName + ' / ' + font.postScriptName).sort().join(', ');
      }));
      console.log(role + ' fonts', [...new Set(faces)].join(' | '));
      assert.ok(faces[0] && faces.every(face => face === faces[0]), role + ' font substitution ' + faces.join(' | '));
    }
  } finally {
    await session.detach();
  }
}

async function measure(page, live = true) {
  return page.evaluate(({ selectors, live }) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    function inspect(node) {
      if (!node || !node.checkVisibility()) return null;
      const css = getComputedStyle(node);
      // Normalize color-mix() and legacy rgb() before comparing text colors.
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css.color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return { size: parseFloat(css.fontSize), weight: Number(css.fontWeight), line: parseFloat(css.lineHeight),
        color: [r, g, b, a].join(',') };
    }
    return Array.from(document.querySelectorAll('[data-chat]'), lane => {
      const [first, second] = lane.querySelectorAll(selectors.answer);
      const [one, two] = lane.querySelectorAll(selectors.tool);
      const top = node => node.getBoundingClientRect().top;
      const prompt = lane.querySelector('.conversation-prompt');
      const question = prompt.getBoundingClientRect();
      const bubbleStyle = node => {
        const style = getComputedStyle(node);
        return { fill: style.backgroundColor, border: style.border, radius: style.borderRadius,
          padding: style.padding, maxWidth: style.maxWidth };
      };
      // Compare the outer reading edges. Text inside a reply bubble has padding and a border.
      const bubble = first.closest('.assistant-response.is-final-answer, .t2-msg-markdown');
      const style = bubble && getComputedStyle(bubble);
      const inset = style ? parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) : 0;
      return { lane: lane.dataset.chat, ...Object.fromEntries(Object.entries(selectors)
        .map(([role, selector]) => [role, inspect(lane.querySelector(selector))])),
        answerBubble: bubbleStyle(bubble), promptBubble: bubbleStyle(prompt),
        authorGap: top(lane.querySelector('.conversation-reply')) - question.bottom,
        progressInset: live ? lane.querySelector(selectors.progress).getBoundingClientRect().left
          - (first.getBoundingClientRect().left - inset) : undefined,
        paragraphGap: top(second) - first.getBoundingClientRect().bottom,
        toolStride: live ? top(two) - top(one) : undefined,
      };
    });
  }, { selectors: nodes, live });
}

async function setAppearance(page, theme, size) {
  await page.evaluate(({ theme, size }) => {
    window.probe.preference('theme', theme);
    window.probe.preference('fontSize', size);
  }, { theme, size });
  await page.waitForFunction(({ theme, size }) => {
    const root = document.documentElement;
    return root.dataset.theme === theme && root.style.getPropertyValue('--chat-font-size') === (size ? size + 'px' : '');
  }, { theme, size });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function verify(rows, theme, size) {
  const reason = theme + ' / ' + (size || 'default');
  assert.deepEqual(rows.map(row => row.lane), lanes);
  const [reference] = rows;
  for (const role of Object.keys(nodes)) {
    assert.ok(reference[role], reason + ' missing ' + role);
    for (const row of rows.slice(1)) assert.deepEqual(row[role], reference[role], reason + ' ' + row.lane + ' ' + role);
  }
  const { answer, tool, strong, list, paragraphGap, toolStride } = reference;
  for (const row of rows) {
    for (const key of ['answerBubble', 'promptBubble']) {
      assert.deepEqual(row[key], reference[key], reason + ' ' + row.lane + ' ' + key);
    }
    assert.ok(Math.abs(row.authorGap - reference.authorGap) < 0.5, reason + ' author gap ' + row.lane);
    assert.ok(Math.abs(row.progressInset) < 0.5, reason + ' progress indent ' + row.lane);
    assert.ok(Math.abs(row.paragraphGap - paragraphGap) < 0.5, reason + ' paragraph gap ' + row.lane);
    assert.ok(Math.abs(row.toolStride - toolStride) < 0.5, reason + ' tool spacing ' + row.lane);
  }
  if (size) assert.equal(answer.size, size, reason);
  assert.deepEqual(reference.prompt, answer, reason + ' question');
  assert.deepEqual(reference.progress, answer, reason + ' public progress');
  assert.equal(list.size, answer.size, reason);
  assert.ok(strong.weight > answer.weight && tool.weight < answer.weight, reason + ' emphasis');
  assert.ok(answer.line >= 1.5 * answer.size && answer.line < 1.7 * answer.size
    && paragraphGap >= answer.size && toolStride > tool.line, reason + ' spacing');
  const brightness = role => {
    const [red, green, blue] = role.color.split(',').map(Number);
    return .2126 * red + .7152 * green + .0722 * blue;
  };
  assert.ok(theme === 'light' ? brightness(answer) < brightness(tool) : brightness(answer) > brightness(tool),
    reason + ' activity should be quieter than prose');
}

await withConversationRenderer('conversation-typography', async (page, origin, images) => {
  await page.setViewportSize({ width: 1800, height: 1100 });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.probe, null, { timeout: 40000 });
  for (const toggle of await page.locator('.room-workstream .narrative-group-trigger').all()) {
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  }
  await page.mouse.move(1, 1);
  const capture = async name => {
    if (!process.env.WEAVE_QA_SCREEN) return;
    const bottom = await page.locator('.conversation-reply').evaluateAll(nodes =>
      Math.max(...nodes.map(node => node.getBoundingClientRect().bottom)));
    images.set(name, await page.screenshot({ scale: 'css', animations: 'disabled',
      clip: { x: 0, y: 0, width: page.viewportSize().width, height: Math.ceil(bottom + 24) } }));
  };
  const { min, max } = await page.evaluate(() => window.probe.sizes);
  const defaults = new Map();
  for (const theme of ['light', 'dark']) {
    const samples = [];
    for (const size of [null, min, max]) {
      await setAppearance(page, theme, size);
      const rows = await measure(page);
      const [ref] = rows;
      samples.push(ref);
      const style = key => [ref[key].size, ref[key].weight, ref[key].line, ref[key].color].join('/');
      console.log(theme, size || 'default', 'answer', style('answer'), 'progress', style('progress'),
        'tool', style('tool'), 'paragraph', ref.paragraphGap, 'stride', ref.toolStride);
      if (!size) {
        defaults.set(theme, rows);
        await fontsFor(page);
        await capture(theme + '-live');
      }
      verify(rows, theme, size);
    }
    const [normal, small, large] = samples;
    for (const role of ['prompt', 'progress', 'tool', 'answer', 'list']) {
      assert.ok(small[role].size < normal[role].size && normal[role].size < large[role].size,
        role + ' should scale with chat size');
    }
  }
  // The composer owns the timer even when the answer has not started yet.
  const project = page.locator('[data-chat="project"] .conversation-reply');
  const steer = project.getByRole('button', { name: '补充本轮' });
  const stop = project.getByRole('button', { name: '停止本轮' });
  const wide = page.viewportSize();
  for (const [theme, size, width] of [['light', max, 960], ['dark', null, wide.width]]) {
    await page.setViewportSize({ ...wide, width });
    await setAppearance(page, theme, size);
    for (const hasAnswer of [true, false]) {
      await page.evaluate(value => window.probe.setHasAnswer(value), hasAnswer);
      await project.locator('.t2-msg-markdown').waitFor({ state: hasAnswer ? 'visible' : 'detached' });
      const positions = await page.locator('[data-chat]').evaluateAll(lanes => lanes.map(lane => {
        const status = lane.querySelector('.composer-reply-progress');
        const bar = status.querySelector('.narrative-live-status').getBoundingClientRect();
        const input = status.nextElementSibling.getBoundingClientRect();
        return { dx: bar.left - input.left, gap: input.top - bar.bottom,
          count: lane.querySelectorAll('.narrative-live-status').length };
      }));
      assert.ok(positions.every(row => row.count === 1 && Math.abs(row.dx) < 1 && row.gap >= 0 && row.gap <= 8),
        JSON.stringify(positions));
    }
    const summary = project.locator('.thread-attempts > summary');
    const heading = await summary.boundingBox();
    const actions = await steer.boundingBox();
    assert.ok(heading.x + heading.width <= actions.x && actions.y < heading.y + heading.height);
    assert.ok(await project.locator('.thread-turn-header').evaluate(node => node.scrollWidth <= node.clientWidth));
    await summary.click();
    await project.locator('.thread-attempt').waitFor({ state: 'visible' });
    await summary.click();
    await page.mouse.move(1, 1);
  }
  const status = page.locator('[data-chat="project"] .thread-reply-progress .narrative-live-status');
  const before = await status.boundingBox();
  await project.hover();
  await steer.click();
  assert.equal(await steer.getAttribute('aria-pressed'), 'true');
  await page.mouse.move(1, 1);
  await page.keyboard.press('Tab');
  assert.ok(await stop.evaluate(button => button.matches(':focus-visible') && button.checkVisibility({ checkOpacity: true })));
  assert.equal((await status.boundingBox()).y, before.y);
  await page.evaluate(() => {
    window.probe.setHasAnswer(true);
    window.probe.setLive(false);
  });
  await page.waitForFunction(() => document.querySelectorAll('.thread-work-history:not([open])').length === 2
    && document.querySelector('.temporary-chat .narrative-group-trigger[aria-expanded="false"]')
    && !document.querySelector('.conversation-reply[data-live]'));
  for (const [theme, active] of defaults) {
    await setAppearance(page, theme, null);
    const settled = await measure(page, false);
    for (const [index, row] of settled.entries()) {
      for (const role of ['prompt', 'answer', 'strong', 'list', 'title', 'code', 'paragraphGap', 'answerBubble', 'promptBubble']) {
        assert.deepEqual(row[role], active[index][role], row.lane + ' settled ' + role);
      }
    }
    await capture(theme + '-answered');
  }
  // Custom UI fonts must keep the platform fallback and leave code alone.
  const families = () => page.locator(answer).evaluateAll(roots => roots.map(root => ({
    text: getComputedStyle(root).fontFamily,
    code: getComputedStyle(root.querySelector('code')).fontFamily,
  })));
  const original = await families();
  await page.evaluate(() => window.probe.preference('uiFontFamily', 'Arial'));
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--font').includes('Arial'));
  const custom = await families();
  for (const [index, row] of custom.entries()) {
    assert.match(row.text, /^"?Arial"?, /);
    assert.ok(row.text.endsWith(original[index].text));
    assert.equal(row.code, original[index].code);
  }
});
