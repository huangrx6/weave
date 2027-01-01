import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// Vary the phase of each click relative to any background capture interval.
// Repeat the identical sequence for all runs to make changes comparable.
const gaps = [80, 280, 0, 160, 340, 40, 220, 100, 320, 200, 300, 140, 360, 240, 20, 380, 120, 260, 60, 180];

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return { median: (sorted[mid - 1] + sorted[mid]) / 2, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] };
}

/** End-to-end timing on the parked loopback tab. The guest and renderer
 * record their own wall-clock timestamps so IPC polling is outside the result. */
export async function measureBrowserPreview({ page, guest, tool }) {
  const observer = await page.evaluateHandle(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const selector = '.agent-browser-preview img';
    let blue, sample;
    function onLoad({ target }) {
      if (!sample || !target.matches?.(selector) || !target.naturalWidth) return;
      const loaded = Date.now();
      ctx.drawImage(target, 10, 10, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      // Ignore cursor changes, stale captures and the original light page.
      if (r > 70 || !(blue ? b > g + 70 : g > b + 70)) return;
      const ticket = sample;
      requestAnimationFrame(() => {
        if (sample !== ticket || !target.isConnected || !target.getClientRects().length) return;
        ticket.resolve({ loaded, frame: Date.now() });
      });
    }
    document.addEventListener('load', onLoad, true);
    return {
      arm(next) { blue = next; sample = Promise.withResolvers(); },
      async read() {
        let timeout;
        try {
          return await Promise.race([sample.promise, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Timed out waiting for a matching preview frame')), 5000);
          })]);
        } finally {
          clearTimeout(timeout);
          sample = null;
        }
      },
      close() { document.removeEventListener('load', onLoad, true); },
    };
  });
  try {
    const viewport = await guest(`(() => {
      const state = window.qaPreviewTiming = { original: document.body, count: 0 };
      document.body = document.createElement('body');
      document.body.style.cssText = 'margin:0;padding:48px;background:#fff';
      const button = document.createElement('button');
      button.textContent = '切换颜色';
      button.onclick = event => {
        if (!event.isTrusted) return;
        state.clicked = Date.now();
        document.body.style.background = ++state.count % 2 ? '#184bd9' : '#19bc62';
      };
      document.body.appendChild(button);
      return [innerWidth, innerHeight];
    })()`);
    const { refs } = await tool('browser_snapshot', { interactiveOnly: true });
    const ref = Object.entries(refs).find(([, item]) => item.name === '切换颜色')?.[0];
    assert.ok(ref, 'Timing target must be visible and clickable');
    const calls = [], loads = [], frames = [];
    for (const gap of [...gaps, ...gaps]) {
      await delay(gap);
      await observer.evaluate((probe, blue) => probe.arm(blue), calls.length % 2 === 0);
      const start = Date.now();
      await tool('browser_click', { ref, snapshot: false });
      calls.push(Date.now() - start);
      const [clicked, count] = await guest('[qaPreviewTiming.clicked, qaPreviewTiming.count]');
      assert.equal(count, calls.length, 'Each real browser_click should fire exactly once');
      const { loaded, frame } = await observer.evaluate(probe => probe.read());
      assert.ok(loaded >= clicked && frame >= loaded, 'Only frames following this click can count');
      loads.push(loaded - clicked);
      frames.push(frame - clicked);
    }
    console.log('Browser preview timings (ms)', {
      viewport, samples: calls.length, tool: stats(calls), clickToImageLoad: stats(loads), clickToNextFrame: stats(frames),
    });
  } finally {
    await guest('if (window.qaPreviewTiming) { document.body = qaPreviewTiming.original; delete window.qaPreviewTiming; }');
    await observer.evaluate(probe => probe.close());
    await observer.dispose();
  }
}
