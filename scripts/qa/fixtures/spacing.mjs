import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

// Opt in with WEAVE_QA_SPACING=<run-name>. Measure the final cascade, including
// nested containers below the fold. Never persist input values or page text.
export async function recordSpacing(page, name, selector) {
  const run = process.env.WEAVE_QA_SPACING;
  if (!run) return;
  if (!/^[\w-]+$/.test(run)) throw new Error('Invalid spacing run name');
  const sample = await page.evaluate(selector => {
    const scope = (selector && document.querySelector(selector)) || document;
    const gaps = {}, buttons = {}, overflow = new Set(), controls = [];
    const count = (table, key) => { table[key] = (table[key] || 0) + 1; };
    for (const el of scope.querySelectorAll('*')) {
      if (!(el instanceof HTMLElement) || !el.offsetWidth || !el.offsetHeight || el.closest('[inert], [hidden], [aria-hidden=true]')) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible') continue;
      const isLayout = /flex|grid/.test(style.display) && el.childElementCount > 1;
      const gap = isLayout ? [style.rowGap, style.columnGap].join('/') : '—';
      if (isLayout) count(gaps, gap);
      if (!el.matches('button, [role=button]')) continue;
      count(buttons, [el.offsetHeight, style.padding, gap].join(' · '));
      // A text node next to an icon also participates in flex layout.
      controls.push([el.localName, el.className, el.offsetWidth, el.offsetHeight,
        style.padding, style.rowGap, style.columnGap, style.margin]);
      if (el.scrollWidth > el.clientWidth + 1 && style.overflowX === 'visible') {
        overflow.add([el.localName, ...el.classList].join('.') + ' +' + (el.scrollWidth - el.clientWidth));
      }
    }
    return { width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme, gaps, buttons, controls, overflow: [...overflow] };
  }, selector);
  const dir = path.resolve('.qa/spacing', run);
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, 'samples.jsonl'), JSON.stringify({ name, ...sample }) + '\n');
}
