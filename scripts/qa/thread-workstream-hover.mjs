import assert from 'node:assert/strict';

// Sample the actual hit target so labels, icons and failure states can be checked independently.
export async function checkWorkstreamHover(trigger, theme, capture) {
  const sample = () => trigger.evaluate(async button => {
    await Promise.allSettled(button.getAnimations({ subtree: true })
      .filter(a => a instanceof CSSTransition).map(a => a.finished));
    const color = el => getComputedStyle(el).color;
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;color:var(--text-1)';
    button.append(probe);
    const foreground = color(probe);
    probe.remove();
    const labels = button.querySelectorAll('.narrative-group-title,.narrative-step-prefix,.narrative-step-detail,.room-tool-finding,.direct-agent-name,.direct-agent-status');
    const icons = button.querySelectorAll(':scope > svg,.narrative-icon,.direct-agent-icons > *,.narrative-failure');
    return {
      foreground, text: Array.from(labels, color), icons: Array.from(icons, color),
      background: getComputedStyle(button).backgroundColor,
      boxes: [button, ...labels, ...icons].map(el => el.getBoundingClientRect().toJSON()),
    };
  });
  const page = trigger.page();
  await page.mouse.move(5, 5);
  await trigger.scrollIntoViewIfNeeded();
  const before = await sample();
  assert.ok(before.text.length && before.text.every(value => value !== before.foreground));
  await trigger.hover();
  assert.deepEqual(await sample(), { ...before, text: before.text.map(() => before.foreground) },
    theme + ' hover should change only the text color');
  await capture?.();
  await page.mouse.move(5, 5);
  assert.deepEqual(await sample(), before, theme + ' should restore the resting style');
}
