import assert from 'node:assert/strict';

// Observe the full section so a jump in its margins also fails the check.
export async function checkDisclosure(trigger, selector) {
  const { values, opening, reduced } = await trigger.evaluate(async (el, selector) => {
    const region = el.closest(selector);
    const opening = el.matches('summary') ? !region.open : (el.getAttribute('aria-expanded') ?? el.getAttribute('aria-checked')) === 'false';
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.reducedMotion === 'true';
    const read = () => [region.offsetHeight, el.getBoundingClientRect().top];
    const values = [read()];
    el.click();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      values.push(read());
    } while (performance.now() - start < 320);
    return { values, opening, reduced };
  }, selector);
  const heights = values.map(([h]) => h);
  const count = new Set(heights).size;
  console.log(selector, opening ? 'open' : 'close', count, 'heights');
  assert.ok(reduced ? count === 2 : count >= 3, selector + ' motion preference: ' + heights);
  assert.ok(values.every(([h, top], j) => Math.abs(top - values[0][1]) < 1 &&
    (!j || (opening ? 1 : -1) * (h - heights[j - 1]) >= -1)), 'Unstable layout on ' + selector + ': ' + JSON.stringify(values));
}
