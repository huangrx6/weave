/**
 * A tool tab owns its storage before the first network request. Only the trusted
 * toolbar can replace a live guest with one bound to a saved environment.
 * A grant lives with that guest. Only its display label reaches the preview.
 */
const { createHash, randomUUID } = require('node:crypto');

const plans = new Map();
const bindings = new Map();
const observedHosts = new WeakSet();
const blocked = '此标签页只允许访问已授权的网站，请先切回独立环境。';

function independentPartition(key) {
  if (!key || typeof key !== 'string') throw new Error('浏览器缺少所属对话');
  const digest = createHash('sha256').update(key).digest('hex');
  return (/^(conversation|thread):/.test(key) ? 'persist:' : '') + 'pi-chat-' + digest;
}

function siteOrigin(url) {
  try {
    const site = new URL(url);
    if (site.username || site.password) return '';
    if (site.protocol === 'https:' ||
        (site.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname))) return site.origin;
  } catch { /* Blank, local and internal pages cannot receive an account. */ }
  return '';
}

function prepareEnvironment(host, owner, input, profiles, activeId, prepare) {
  const { id, profileId, origin, webContentsId } = input;
  const previous = plans.get(id);
  const key = owner.browserOwnerKey || owner.key;
  const personal = owner.independent === true;
  const mode = personal ? 'personal' : key.startsWith('temporary:') ? 'temporary' : 'thread';
  const plan = { host, id, key, mode, ticket: randomUUID() };
  if (profileId || personal) {
    const profile = profiles.find(item => item.id === (personal ? activeId : profileId));
    if (!profile) throw new Error('这个浏览器环境已删除');
    if (!personal) {
      const live = previous?.guest;
      if (!owner.canGrant) throw new Error('请在右侧面板打开当前对话的标签页再授权');
      if (previous?.host !== host || previous.key !== key || !live || live.isDestroyed() || live.id !== webContentsId) {
        throw new Error('标签页已变化，请重新选择浏览器环境');
      }
      if (live.isLoadingMainFrame()) throw new Error('请等待网页加载完成后再授权');
      if (!origin || siteOrigin(live.getURL()) !== origin) {
        throw new Error('当前网站已变化，请重新确认授权');
      }
      plan.origin = origin;
    }
    plan.partition = profile.partition;
    plan.profileId = profile.id;
    plan.name = profile.name;
  } else {
    plan.partition = independentPartition(key);
  }
  plan.session = prepare(plan.partition);
  if (previous) {
    plan.replacing = previous.contentsId;
    revokeEnvironment(id);
  }
  plans.set(id, plan);
  if (!observedHosts.has(host)) {
    observedHosts.add(host);
    host.once('destroyed', () => {
      for (const attached of plans.values()) {
        if (attached.host === host) revokeEnvironment(attached.id);
      }
    });
  }
  return {
    mode, partition: plan.partition, ticket: plan.ticket,
    ...(plan.profileId ? { profileId: plan.profileId, name: plan.name } : {}),
    ...(plan.origin ? { origin: plan.origin } : {}),
  };
}

function mayAttachBrowserGuest(host, partition) {
  for (const plan of plans.values()) {
    if (plan.host === host && !plan.guest && plan.partition === partition) return true;
  }
  return false;
}

function bindEnvironment(host, owner, { id, ticket }, guest) {
  const plan = plans.get(id);
  if (!plan || (plan.origin && !owner.canGrant) || plan.host !== host || plan.ticket !== ticket || plan.key !== (owner.browserOwnerKey || owner.key) ||
      plan.guest || guest?.getType() !== 'webview' || guest.hostWebContents !== host ||
      guest.session !== plan.session || guest.getURL() !== 'about:blank' || bindings.has(guest.id)) {
    throw new Error('浏览器环境已变化，请重新打开标签页');
  }
  const contentsId = guest.id;
  plan.guest = guest;
  plan.contentsId = contentsId;
  bindings.set(contentsId, plan);
  guest.once('destroyed', () => {
    bindings.delete(contentsId);
    if (plans.get(id) === plan) revokeEnvironment(id);
  });
  if (plan.origin) {
    const guard = (event, url) => {
      if (plan.revoked || siteOrigin(event.url || url) !== plan.origin) {
        event.preventDefault();
        if (!host.isDestroyed()) host.send('pi:browser-event', { type: 'site-blocked', id });
      }
    };
    guest.on('will-navigate', guard);
    guest.on('will-frame-navigate', guard);
    guest.on('will-redirect', guard);
    guest.setWindowOpenHandler(({ url }) => {
      if (!plan.revoked && siteOrigin(url) === plan.origin) void guest.loadURL(url).catch(() => {});
      else if (!host.isDestroyed()) host.send('pi:browser-event', { type: 'site-blocked', id });
      return { action: 'deny' };
    });
  }
  return true;
}

function visibleGrant(id) {
  const plan = plans.get(id);
  if (plan?.origin && plan.guest && !plan.guest.isDestroyed()) return { name: plan.name, origin: plan.origin };
}

function clearablePartition(host, id) {
  const plan = plans.get(id);
  if (plan?.host !== host || plan.origin) throw new Error('请在设置中管理已保存的浏览器环境');
  return plan.partition;
}

function replacingGuest(id, contentsId) {
  return Boolean(contentsId && plans.get(id)?.replacing === contentsId);
}

function isBoundGuest(id, guest) {
  return Boolean(guest && plans.get(id)?.guest === guest);
}

function revokeEnvironment(id, { onlyGrant = false } = {}) {
  const plan = plans.get(id);
  if (!plan || (onlyGrant && !plan.origin)) return false;
  plans.delete(id);
  plan.revoked = true;
  if (plan.guest && !plan.guest.isDestroyed()) plan.guest.stop();
  return Boolean(plan.origin);
}

function revokeProfile(profileId) {
  for (const plan of plans.values()) {
    if (plan.profileId === profileId) revokeEnvironment(plan.id);
  }
}

function allowEnvironmentRequest(partition, { webContentsId, resourceType, url }) {
  const rule = bindings.get(webContentsId);
  if (rule && (rule.revoked || partition !== rule.partition)) return false;
  if (!rule) {
    // Worker and speculative requests may have no guest. Never attribute one
    // to a user-controlled tab when an origin-limited guest shares its session.
    for (const live of bindings.values()) {
      if (live.partition === partition && live.origin) return false;
    }
    return true;
  }
  if (!rule.origin) return true;
  if (resourceType !== 'mainFrame' && resourceType !== 'subFrame') {
    if (url.startsWith('data:')) return true;
    if (url.startsWith('blob:')) return siteOrigin(url.slice(5)) === rule.origin;
  }
  return siteOrigin(url) === rule.origin;
}

function assertEnvironmentNavigation(guest, url) {
  const rule = bindings.get(guest.id);
  if (rule?.revoked || (rule?.origin && siteOrigin(url) !== rule.origin)) throw new Error(blocked);
}

function isRestrictedGuest(contentsId) {
  const rule = bindings.get(contentsId);
  return Boolean(rule?.origin || rule?.revoked);
}

module.exports = {
  independentPartition, siteOrigin, visibleGrant, clearablePartition, replacingGuest, prepareEnvironment, mayAttachBrowserGuest, bindEnvironment, isBoundGuest,
  revokeEnvironment, revokeProfile, allowEnvironmentRequest, assertEnvironmentNavigation, isRestrictedGuest,
};
