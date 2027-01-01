import assert from 'node:assert/strict';

// Exercise real :hover in the renderer, including the floating window's native tab strip.
export async function checkTabHover(tab, selected, { dirty = false } = {}) {
  const transparent = 'rgba(0, 0, 0, 0)';
  const snapshot = () => tab.evaluate(async node => {
    await Promise.allSettled(node.getAnimations({ subtree: true })
      .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
    const title = node.querySelector('button:first-child');
    const close = node.querySelector('.tab-close');
    const rect = el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    };
    const appearance = [node, title, ...title.children].map(el => {
      const { backgroundColor, color, fontWeight, boxShadow, opacity } = getComputedStyle(el);
      return [rect(el), backgroundColor, color, fontWeight, boxShadow, opacity];
    });
    const css = getComputedStyle(close);
    return {
      stable: { appearance, label: title.textContent, closeRect: rect(close), color: css.color },
      opacity: Number(css.opacity), background: css.backgroundColor,
      dot: !!title.querySelector('i')?.getClientRects().length,
      cross: !!close.querySelector('svg').getClientRects().length,
      round: close.offsetWidth === close.offsetHeight && parseFloat(css.borderRadius) >= close.offsetWidth / 2,
    };
  });
  await tab.scrollIntoViewIfNeeded();
  await tab.page().mouse.move(1, 1);
  const idle = await snapshot();
  const { actual, expected } = await tab.evaluate((node, active) => {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:fixed;visibility:hidden;height:var(--space-7);border-radius:var(--radius-control);gap:var(--space-1)';
    probe.style.backgroundColor = active ? 'var(--panel-tab-active-bg)' : 'var(--surface-subtle)';
    node.append(probe);
    const metrics = (item, strip) => {
      const { backgroundColor, height, borderRadius } = getComputedStyle(item);
      return { backgroundColor, height, borderRadius, gap: getComputedStyle(strip).columnGap };
    };
    const expected = metrics(probe, probe);
    probe.remove();
    return { actual: metrics(node, node.closest('.workbench-tabs')), expected };
  }, selected);
  assert.deepEqual(actual, expected);
  assert.equal(idle.opacity, 1);
  assert.equal(idle.background, transparent);
  assert.equal(idle.dot, dirty);
  assert.ok(idle.cross);
  await tab.locator(':scope > button:first-child').hover();
  const title = await snapshot();
  assert.deepEqual(title.stable, idle.stable);
  assert.equal(title.opacity, 1);
  assert.equal(title.background, transparent);
  assert.ok(title.cross);
  assert.equal(title.dot, dirty);
  await tab.locator('.tab-close').hover();
  const close = await snapshot();
  assert.deepEqual(close.stable, idle.stable);
  assert.equal(close.opacity, 1);
  assert.notEqual(close.background, transparent);
  assert.ok(close.round && close.cross);
  assert.equal(close.dot, dirty);
}
