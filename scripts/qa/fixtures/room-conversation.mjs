// Opt-in renderer observations for qa-room-live. No prompts, tool arguments,
// or answer bodies are retained by the probe. Keep model latency out of frame timings.
import assert from 'node:assert/strict';

export async function traceRoomConversation(page, log) {
  await page.evaluate(() => {
    const streams = new Map();
    const off = window.piApi.onTeamStateChanged(({ id, streamEvent: patch }) => {
      if (!id || !patch) return;
      const entry = streams.get(id) ?? { patches: 0, textChanges: 0, length: 0 };
      entry.patches++;
      const length = patch.content?.length ?? 0;
      if (length !== entry.length) entry.textChanges++;
      entry.length = length;
      streams.set(id, entry);
    });
    const frames = [];
    let last, frame;
    function tick(time) {
      // The isolated QA window keeps scheduling frames offscreen. These
      // intervals describe renderer work, not physical display presentation.
      if (last) frames.push(time - last);
      last = time;
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    window.finishConversationTrace = () => {
      off();
      cancelAnimationFrame(frame);
      frames.sort((a, b) => a - b);
      return {
        frames: frames.length, p95: Math.round(frames[Math.floor(frames.length * .95)] ?? 0),
        over50: frames.filter(delta => delta > 50).length, max: Math.round(frames.at(-1) ?? 0),
        streams: Object.fromEntries(streams),
      };
    };
  });
  const members = page.locator('.collab-nav-row.collab-choose');
  const leader = page.locator('.collab-leader');
  const times = [];
  const toolTimes = [];
  function stats(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const percentile = p => sorted[Math.floor(sorted.length * p)];
    return { count: sorted.length, p50: percentile(.5), p95: percentile(.95), max: sorted.at(-1) };
  }
  let last = 0, index = 0, toggles = 0;
  return {
    async sample(tasks) {
      if (!tasks.length || Date.now() - last < 2500) return;
      const count = await members.count();
      if (!count) return;
      const slot = index++ % (count + 1);
      const item = slot === count ? leader : members.nth(slot);
      // Measure in the renderer. A round-trip to the test runner adds polling
      // time to the frame budget, particularly on a freshly mounted pane.
      const ms = await item.evaluate(async el => {
        const lead = el.classList.contains('collab-leader');
        const name = el.dataset.hintHeading;
        const start = performance.now();
        el.click();
        for (;;) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const box = document.querySelector(lead ? '.t2-chat-feed' :
            '.collab-pane:not([hidden])[aria-label="' + CSS.escape(name) + '"] .collab-pane-scroll');
          const elapsed = Math.round(performance.now() - start);
          const selected = document.querySelector('.collab-nav-row[aria-current=page]');
          if (box?.clientHeight && selected?.dataset.hintHeading === name) return elapsed;
          if (elapsed > 5000) throw new Error('未显示对应成员的对话');
        }
      });
      times.push(ms);
      last = Date.now();
    },
    async readAnswer(target) {
      const id = await target.getAttribute('id');
      const answer = page.locator('[id="' + id + '"]');
      const cards = answer.locator('.thread-work-history > summary, .reply-card > summary');
      const count = await cards.count();
      for (let i = 0; i < count; i++) {
        const card = cards.nth(i);
        if (!await card.isVisible()) continue;
        await card.scrollIntoViewIfNeeded();
        const inspected = await card.evaluate(async node => {
          const details = node.closest('details');
          const open = details.open;
          const settle = async () => {
            await new Promise(resolve => requestAnimationFrame(resolve));
            await Promise.allSettled(details.getAnimations({ subtree: true })
              .filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished));
          };
          node.click();
          await settle();
          if (details.open === open) throw Error('Card did not toggle');
          const calls = [];
          const group = details.querySelector('.narrative-group-trigger[aria-label*="次工具调用"]');
          if (group) {
            group.click();
            await settle();
          }
          const step = details.querySelector('.narrative-step:not(.is-thinking) .narrative-step-trigger[aria-expanded=false]:enabled');
          if (step && step.getClientRects().length) {
            for (const expanded of ['true', 'false']) {
              const start = performance.now();
              step.click();
              await new Promise(resolve => requestAnimationFrame(resolve));
              calls.push(Math.round(performance.now() - start));
              await settle();
              if (step.getAttribute('aria-expanded') !== expanded) throw Error('Tool detail did not toggle');
            }
          }
          if (group) {
            group.click();
            await settle();
          }
          node.click();
          await settle();
          if (details.open !== open) throw Error('Card did not restore');
          return calls;
        });
        toolTimes.push(...inspected);
        toggles++;
      }
      log('成员卡片', count, '滚动区域', await answer.evaluate(el => {
        const box = el.closest('.collab-pane-scroll');
        return [box.clientHeight, box.scrollHeight];
      }));
    },
    async finish(details) {
      const { streams, ...frames } = await page.evaluate(() => window.finishConversationTrace());
      log('对话采样', frames, '切换到面板就绪帧 ms', stats(times), '卡片开合', toggles, '工具开合首帧 ms', stats(toolTimes));
      for (const { thread, events } of details) {
        const tools = events.filter(e => e.kind === 'agent_turn')
          .flatMap(e => e.payload.toolCalls ?? []);
        log(thread.engineId, streams[thread.id], '工具调用', tools.length);
      }
      assert.ok(times.length && frames.frames && toggles && toolTimes.length, 'expected member switches, frames and disclosures');
      for (const engine of ['codex', 'antigravity-cli']) {
        assert.ok(details.some(({ thread }) => thread.engineId === engine && streams[thread.id]?.patches),
          'expected real stream notifications from ' + engine);
      }
    },
  };
}
