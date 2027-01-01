function appIcon(item) {
  const icon = document.createElement('span');
  icon.className = 'cc-app-icon';
  icon.setAttribute('aria-hidden', 'true');
  const initial = () => { icon.textContent = Array.from(item.title)[0] || ''; };
  if (item.icon?.startsWith('data:image/svg+xml,')) {
    const glyph = document.createElement('i');
    glyph.style.maskImage = `url("${item.icon}")`;
    icon.append(glyph);
  } else if (item.icon?.startsWith('data:image/')) {
    const image = document.createElement('img');
    image.alt = '';
    image.draggable = false;
    image.onerror = initial;
    image.src = item.icon;
    icon.append(image);
  } else {
    initial();
  }
  return icon;
}

export function createControls(root, send, tray = false) {
  root.className = 'cc-controls';
  root.innerHTML = `
    <div class="cc-block">
      <section class="cc-awake" hidden>
        <div class="cc-line">
          <button class="cc-detail" type="button" title="防休眠设置" aria-label="防休眠设置">
            <svg class="cc-meter" viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="20" cy="20" r="18"/>
              <circle cx="20" cy="20" r="18" pathLength="100" stroke-dasharray="100" transform="rotate(-90 20 20)"/>
              <path d="M12 17h13v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3zM25 18h2a2.5 2.5 0 0 1 0 5h-2M15 12v2m4-2v2m4-2v2"/>
            </svg>
            <span><strong>防休眠</strong><small></small></span>
          </button>
          <button class="cc-power" type="button" role="switch" aria-label="防休眠开关"></button>
        </div>
        <div class="cc-choices"></div>
      </section>
      <button type="button" class="cc-services">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6h.1M6 17h.1"/></svg>
        运行服务<small></small>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
      </button>
      <div class="cc-ports" hidden></div>
    </div>
    <section class="cc-apps" hidden>
      <div class="cc-caption">独立打开 ↗<button type="button"></button></div>
      <div class="cc-grid"></div>
    </section>`;
  const get = selector => root.querySelector(selector);
  const awake = get('.cc-awake');
  const power = get('.cc-power');
  const detail = get('.cc-detail');
  const services = get('.cc-services');
  const ports = get('.cc-ports');
  const choices = get('.cc-choices');
  const expand = get('.cc-caption button');
  const grid = get('.cc-grid');
  let expanded = false;
  let apps = [];
  let lastApps = '';
  let lastChoices = '';
  detail.onclick = () => send({ kind: 'settings', id: 'awake' });
  power.onclick = () => send({ kind: 'awake', id: power.getAttribute('aria-checked') === 'true' ? 'stop' : 'start45' });
  services.onclick = () => {
    if (!tray) return send({ kind: 'services', id: '' });
    ports.hidden = !ports.hidden;
    services.setAttribute('aria-expanded', String(!ports.hidden));
  };
  function drawApps() {
    get('.cc-apps').hidden = !apps.length;
    expand.hidden = apps.length <= 4;
    expand.textContent = expanded ? '收起' : '全部应用';
    expand.setAttribute('aria-expanded', String(expanded));
    const active = document.activeElement?.dataset.app;
    grid.replaceChildren(...apps.slice(0, expanded ? apps.length : 4).map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.app = item.id;
      button.title = (item.open ? '切换到窗口 · ' : '独立打开 · ') + item.title;
      button.classList.toggle('is-running', item.open);
      const name = document.createElement('span');
      name.textContent = item.title;
      button.append(appIcon(item), name);
      button.onclick = () => send({ kind: 'app', id: item.id });
      return button;
    }));
    if (active) [...grid.children].find(el => el.dataset.app === active)?.focus({ preventScroll: true });
  }
  expand.onclick = () => { expanded = !expanded; drawApps(); };
  return state => {
    const next = state.awake;
    awake.hidden = !next;
    if (next) {
      awake.dataset.status = next.status;
      get('.cc-meter circle:last-of-type').setAttribute('stroke-dashoffset', String(100 - next.progress));
      get('.cc-detail small').textContent = next.detail;
      power.disabled = next.busy;
      power.setAttribute('aria-checked', String(next.on));
      power.title = next.on ? '结束防休眠' : '开启 45 分钟';
      const key = JSON.stringify(next.choices);
      if (key !== lastChoices) {
        lastChoices = key;
        choices.replaceChildren(...next.choices.map(({ label, action }) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.dataset.action = action;
          button.onclick = () => send({ kind: 'awake', id: action });
          return button;
        }));
      }
      for (const button of choices.children) button.disabled = next.busy && button.dataset.action !== 'retry';
    }
    const count = state.services.count;
    services.querySelector('small').textContent = count == null ? '查看' : count + ' 项';
    ports.textContent = state.services.ports.length ? '端口　' + state.services.ports.join(' · ') : count == null ? '暂时无法读取服务' : '暂无相关服务';
    const key = JSON.stringify(state.apps);
    if (lastApps !== key) {
      lastApps = key;
      apps = state.apps;
      drawApps();
    }
  };
}
