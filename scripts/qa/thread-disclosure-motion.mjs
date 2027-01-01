import assert from 'node:assert/strict';
import { recordDesktopRegion } from './fixtures/desktop-region.mjs';

async function recordReply(app, reply, output) {
  const bounds = await reply.evaluate(el => {
    const box = el.getBoundingClientRect();
    const bottom = el.closest('.t2-chat-feed').getBoundingClientRect().bottom;
    return { x: box.x - 18, y: box.y - 12, width: box.width + 36, height: Math.min(433, bottom - box.y), viewport: innerWidth };
  });
  return recordDesktopRegion(app, output, bounds);
}

// Observe the rendered height including margins, not just the arrow animation.
async function measure(trigger, name, opening) {
  const samples = await trigger.evaluate(async button => {
    const panel = button.closest('.narrative-step, .narrative-group, .thread-work-history');
    const feed = panel.closest('.t2-chat-feed');
    const read = () => [panel.getBoundingClientRect().height, button.getBoundingClientRect().top, feed.scrollTop, feed.scrollHeight - feed.clientHeight];
    const frames = [read()];
    button.click();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      frames.push(read());
    } while (performance.now() - start < 320);
    return frames;
  });
  const heights = samples.map(([h]) => Math.round(h));
  // Scrolling beyond the end is impossible when a short feed shrinks.
  // Account only for that physical clamp, never for following a growing feed.
  const initialTop = samples[0][2];
  const positions = samples.map(([, y, top, max]) => {
    // scrollHeight and clientHeight round independently, while scrollTop can be fractional.
    const atEnd = max < initialTop && Math.abs(top - max) <= 1;
    return y - Math.max(0, initialTop - (atEnd ? top : max));
  });
  const drift = Math.max(...positions) - Math.min(...positions);
  console.log(name, [...new Set(heights)].join(' '), 'drift', drift);
  assert.ok(drift < 1, name + ' moved the trigger');
  assert.ok(new Set(heights).size >= 3, name + ' skipped intermediate heights');
  for (let i = 1; i < heights.length; i++) {
    assert.ok((heights[i] - heights[i - 1]) * (opening ? 1 : -1) >= -1, name + ' reversed direction');
  }
}

export async function checkTraceMotion({ app, page, reply, long, output }) {
  const summary = reply.locator('.thread-work-history > summary');
  const group = reply.locator('.narrative-group-trigger').first();
  const step = reply.locator('.narrative-step-list .narrative-step-trigger').nth(1);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const original = await page.evaluate(() => document.documentElement.dataset.reducedMotion);
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
  await reply.evaluate(el => {
    const feed = el.closest('.t2-chat-feed');
    feed.scrollTop = feed.scrollHeight - feed.clientHeight;
  });
  await page.waitForTimeout(250);
  const record = process.env.WEAVE_QA_MOTION === '1';
  const stop = record && await recordReply(app, reply, output);
  try {
    if (record) await page.waitForTimeout(650);
    for (const [button, name, open] of [
      [summary, 'history-open', true], [group, 'tools-open', true], [step, 'output-open', true],
      [step, 'output-close', false], [group, 'tools-close', false], [summary, 'history-close', false],
    ]) {
      if (record && button !== summary) {
        await button.hover();
        await page.waitForTimeout(120);
      }
      await measure(button, name, open);
      if (record) {
        await page.mouse.move(20, 32);
        await page.waitForTimeout(460);
      }
      if (name === 'output-open') {
        await group.evaluate(async button => {
          button.click();
          await new Promise(resolve => setTimeout(resolve, 55));
          button.click();
        });
        await page.waitForTimeout(record ? 820 : 280);
        assert.equal(await step.getAttribute('aria-expanded'), 'true', 'Reversing a close must preserve the open command');
      }
    }
  } finally {
    if (stop) await stop();
  }

  await summary.click();
  await group.click();
  await step.click();
  await page.waitForTimeout(270);
  await measure(summary, 'history-close-with-output', false);
  await reply.locator('.narrative-branch').first().waitFor({ state: 'detached' });
  const history = long.locator('.thread-work-history > summary');
  const batch = long.locator('.narrative-group-trigger').last();
  await history.click();
  await page.waitForTimeout(280);
  await measure(batch, '41-tools-open', true);
  assert.equal(await long.locator('.narrative-step').count(), 41);
  await measure(batch, '41-tools-close', false);
  await history.click();
  await long.locator('.room-workstream').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
  await summary.click();
  await group.click();
  assert.equal(await reply.locator('.thread-work-history').evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).length), 0);
  await group.click();
  assert.equal(await reply.locator('.narrative-step-list .narrative-step').count(), 0);
  await summary.click();
  await page.evaluate(previous => {
    if (previous === undefined) delete document.documentElement.dataset.reducedMotion;
    else document.documentElement.dataset.reducedMotion = previous;
  }, original);
}
