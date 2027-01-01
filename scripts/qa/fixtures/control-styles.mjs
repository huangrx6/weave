// Opt in with node --import ./scripts/qa/fixtures/control-styles.mjs scripts/qa/qa-….mjs.
// Only inspect isolated test windows. Keep selectors and CSS values, never input values or page text.
import { _electron } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../.qa/', import.meta.url));
const roles = [
  'surface-canvas','surface-chrome','surface-raised','surface-section','surface-inset',
  'dialog-surface','surface-hover','surface-active','control-bg','control-hover-bg',
  'control-pressed-bg','button-bg','button-hover','button-disabled-text','button-secondary-text',
  'on-button','field-bg','field-hover-bg','field-focus-bg','field-focus-border','field-hover-border',
  'focus-color','segment-track-bg','segment-active-bg','selected-bg','selected-border',
  'text','text-2','muted','disabled-text','accent','danger','warning','success','border','border-strong',
  'border-hover','divider','studio-panel-border','settings-card-bg','settings-border',
];

function snapshot(roles) {
  const probe = document.createElement('span');
  document.body.append(probe);
  const colors = {};
  for (const name of roles) {
    if (!getComputedStyle(probe).getPropertyValue('--' + name)) continue;
    probe.style.color = 'var(--' + name + ')';
    const value = getComputedStyle(probe).color;
    colors[value] ??= name;
  }
  probe.remove();
  colors['rgba(0, 0, 0, 0)'] = '-';
  const color = raw => colors[raw] || raw;
  const key = n => n && (n.getAttribute('class') || n.localName).trim().replaceAll(/\s+/g,'.').slice(0,100);
  const rows = [];
  for (const el of document.querySelectorAll('button,input,textarea,select,summary,dialog,svg,[contenteditable=true],[role],[class*="card"],[class*="panel"],[class*="trigger"],[class*="search"],[class*="segment"],[class*="popover"],[class*="menu"],[class*="dialog"]')) {
    if (el.closest('svg') && el.localName !== 'svg') continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const css = getComputedStyle(el);
    if (css.visibility !== 'visible' || css.opacity === '0') continue;
    const { localName:tag } = el;
    rows.push({
      tag, role:el.getAttribute('role') || (tag === 'input' ? el.type : ''),
      cls:key(el), parent:key(el.parentElement),
      w:Math.round(rect.width), h:Math.round(rect.height),
      fg:color(css.color), bg:color(css.backgroundColor),
      edge:css.borderTopStyle === 'none' ? '-' : color(css.borderTopColor),
      radius:css.borderTopLeftRadius, font:css.fontSize + '/' + css.fontWeight,
      line:tag === 'svg' ? css.strokeWidth : undefined,
      state:el.matches(':disabled,[aria-disabled=true]') ? 'disabled'
        : el.matches(':focus-visible') ? 'focus'
        : el.matches(':hover') ? 'hover'
        : el.matches(':checked,[aria-checked=true],[aria-selected=true],[aria-pressed=true],[aria-current=page]') ? 'selected' : '',
      overflow:el.scrollWidth > el.clientWidth + 2 && css.textOverflow !== 'ellipsis' ? el.scrollWidth-el.clientWidth : undefined,
    });
  }
  return { theme:document.documentElement.dataset.theme, colors, rows };
}

const launch = _electron.launch.bind(_electron);
_electron.launch = async options => {
  const app = await launch(options);
  if (!options.env?.PI_STUDIO_USER_DATA) return app;
  const seen = new WeakSet();
  function attach(page) {
    if (seen.has(page)) return;
    seen.add(page);
    const shot = page.screenshot.bind(page);
    page.screenshot = async options => {
      if (options?.path) {
        const file = path.relative(root, path.resolve(options.path));
        if (!file.startsWith('..') && !path.isAbsolute(file)) {
          const dest = path.join(root, 'control-review', file + '.json');
          const record = await page.evaluate(snapshot, roles);
          await mkdir(path.dirname(dest), { recursive:true });
          await writeFile(dest, JSON.stringify(record));
        }
      }
      return shot(options);
    };
  }
  app.on('window', attach);
  app.windows().forEach(attach);
  return app;
};
