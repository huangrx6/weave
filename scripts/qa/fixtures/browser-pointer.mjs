import assert from 'node:assert/strict';

export const pointerPage = `<!doctype html><title>Pointer interaction</title>
<style>
 body { height: 300vh; margin: 0; }
 button { position: absolute; top: 15vh; width: 90px; height: 40px; }
 #one { left: 12px; }
 #two { left: 120px; }
 #edge { position: fixed; right: -180px; width: 200px; top: 35vh; }
 #trigger, #cover { left: 36px; top: 50vh; }
 #far { top: 240vh; left: 12px; }
</style>
<button id="one">First</button><button id="two">Second</button>
<button id="edge">Edge</button>
<button id="trigger" onpointerenter="document.getElementById('cover').hidden=false">Trigger</button>
<button id="cover" hidden>Decoy</button>
<button id="far">Far</button>
<script>
  window.clicks = [];
  window.entries = 0;
  document.querySelector('#one').addEventListener('pointerenter', () => entries++);
  document.addEventListener('click', e => clicks.push(e.target.id));
</script>`;

export async function verifyPointerActions({ call, runInGuest, result }) {
  const capture = async mode => {
    const response = await call('browser_snapshot', { mode, interactiveOnly: true });
    assert.equal(response.isError, false, response.output?.[0]?.text);
    return Object.fromEntries(Object.entries(response.details.refs).map(([key, value]) => [value.name, key]));
  };
  const click = ref => {
    assert.ok(ref);
    return call('browser_click', { ref, snapshot: false }).catch(error => ({
      isError: true, output: [{ text: error.message.split('\n')[0] }],
    }));
  };
  const refs = await capture('a11y');
  const timings = [];
  const expected = [];
  await runInGuest('scrollTo(0, Math.round(innerHeight * 0.05))');
  const before = await runInGuest('scrollY');
  for (let i = 0; i < 12; i++) {
    const response = await click(i % 2 ? refs.Second : refs.First);
    assert.equal(response.isError, false, response.output?.[0]?.text);
    timings.push(response.durationMs);
    expected.push(i % 2 ? 'two' : 'one');
  }
  assert.deepEqual(await runInGuest('clicks'), expected);
  const after = await runInGuest('scrollY');
  await runInGuest('window.entries = 0');
  const hover = await call('browser_hover', { ref: refs.First, snapshot: false });
  assert.equal(hover.isError, false);
  assert.equal(await runInGuest('entries'), 1, 'hover must not send both synthetic and trusted enter events');
  const edge = await click(refs.Edge);
  const axEdge = await click((await capture('ax')).Edge);
  const trigger = await click(refs.Trigger);
  const actual = await runInGuest('clicks.slice(12)');
  const median = timings.toSorted((a, b) => a - b);
  console.log({ timings, medianMs: (median[5] + median[6]) / 2, before, after });
  assert.equal(after, before, 'clicking a visible button should not move the page');
  assert.equal(edge.isError, false, edge.output?.[0]?.text);
  assert.equal(axEdge.isError, false, axEdge.output?.[0]?.text);
  assert.equal(trigger.isError, true);
  assert.match(trigger.output[0].text, /遮挡|移动/);
  assert.deepEqual(actual, ['edge', 'edge']);
  assert.equal((await click(refs.Far)).isError, false);
  assert.equal(await runInGuest('clicks.at(-1)'), 'far');
  assert.equal((await click((await capture('ax')).Far)).isError, false);
  assert.deepEqual(await runInGuest('clicks.slice(12)'), ['edge', 'edge', 'far', 'far']);
  result.checks.push('A single trusted hover and scrolled AX clicks reach their intended controls');
  result.checks.push('Visible targets preserve scroll, DOM/AX click clipped controls, hover overlays cannot steal clicks, distant buttons scroll into view');
}
