const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { DEBUG_ONLY, settingsKey, normalizeConfig, normalizePoints, discoverConfigs, MAX_CONFIGS } = require('./configs.cjs');
const { createRun, sampleMemory } = require('./process.cjs');
const { languageStatus, onLanguageStatus, releaseLanguage, assertNotProtected } = require('../workspace/index.cjs');

const MAX_LIVE = 16;
const MAX_HISTORY = 8;
const DEBUGGABLE = new Set(['node', 'python', 'java', 'spring-boot', ...DEBUG_ONLY]);

// Resolve old detected IDs only in the preview. A launch must still match the
// exact IDs the user saw, even if discovery has changed since that preview.
function snapshotConfigs(configs, detected) {
  const all = [...configs, ...detected];
  if (!detected.some(item => item.legacyId)) return all;
  const aliases = new Map(all.map(item => [item.id, null]));
  for (const { id, legacyId } of detected) {
    if (legacyId) aliases.set(legacyId, aliases.has(legacyId) ? null : id);
  }
  return all.map(item => {
    if (item.legacyId && !aliases.get(item.legacyId)) {
      const { legacyId, ...current } = item;
      return current;
    }
    if (item.kind !== 'group') return item;
    const members = item.members.map(id => aliases.get(id) || id);
    return new Set(members).size === members.length ? { ...item, members } : item;
  });
}

function createRuntime({ cwd, database, changed, assertOpen }) {
  const root = fs.realpathSync(cwd);
  assertNotProtected(root, { projectRoot: root });
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) throw new Error('请选择有效的本机项目目录');
  const key = settingsKey(cwd);
  const saved = database.getSetting(key, {});
  let configs = [], points = [], detected = [], runs = [];
  let scan, pending, measurement;
  let closed = false;
  let publishedActive = false;
  for (const item of (Array.isArray(saved?.configs) ? saved.configs : []).slice(0, MAX_CONFIGS)) {
    try { configs.push(normalizeConfig(item)); } catch { /* Drop incompatible saved fields. */ }
  }
  for (const point of (Array.isArray(saved?.points) ? saved.points : []).slice(0, 500)) {
    try { points.push(...normalizePoints(root, [point])); } catch { /* File no longer in this tree. */ }
  }

  function assertRoot() {
    if (closed) throw new Error('开发视图已关闭');
    assertOpen();
    const current = fs.statSync(cwd, { throwIfNoEntry: false });
    if (!current?.isDirectory() || current.ino !== stat.ino || current.dev !== stat.dev || fs.realpathSync(cwd) !== root) {
      throw new Error('项目或工作树目录已变化，请重新打开项目');
    }
  }

  function live() { return runs.filter(run => run.active); }

  function notify() {
    if (pending || closed) return;
    pending = setTimeout(() => {
      pending = undefined;
      const current = live();
      publishedActive = current.length > 0;
      changed(cwd, { running: current.length, paused: current.filter(run => run.data.state === 'paused' || run.data.targets?.some(item => item.paused)).length });
      if (!current.length && measurement) {
        clearInterval(measurement);
        measurement = undefined;
      }
    }, 100).unref();
  }

  function persist(nextConfigs, nextPoints) {
    database.setSetting(key, { configs: nextConfigs, points: nextPoints });
    configs = nextConfigs;
    points = nextPoints;
    notify();
  }

  function targets(config) {
    if (config.kind !== 'group') return [config];
    const all = [...configs, ...detected];
    const ports = new Set();
    return config.members.map(id => {
      const target = all.find(item => item.id === id);
      if (!target || target.kind === 'group' || DEBUG_ONLY.has(target.kind)) {
        throw new Error('组合包含无效目标。请检查引用，不能嵌套组合或加入仅调试的目标。');
      }
      if (target.port) {
        if (ports.has(target.port)) throw new Error('组合内服务端口重复，请检查端口 ' + target.port);
        ports.add(target.port);
      }
      return target;
    });
  }

  async function syncPoints(value) {
    const next = normalizePoints(root, value);
    if (JSON.stringify(points) === JSON.stringify(next)) return;
    persist(configs, next);
    await Promise.all(live().map(run => run.change(next)));
  }

  async function launchGroup(members) {
    for (const run of members) {
      if (!await run.start()) {
        for (const remaining of members.slice(members.indexOf(run) + 1)) {
          if (remaining.active) await remaining.fail('前序服务「' + run.data.name + '」未就绪，已取消启动。');
        }
        break;
      }
    }
  }

  async function start(request) {
    const config = normalizeConfig(request.config);
    const debug = request.debug === true;
    if (!debug && DEBUG_ONLY.has(config.kind)) throw new Error('此入口仅支持调试，请选择调试或附加调试');
    const groupId = config.kind === 'group' ? randomUUID() : undefined;
    const list = targets(config);
    if (debug && !list.some(item => DEBUGGABLE.has(item.kind))) {
      throw new Error(groupId ? '组合中没有可调试的源码服务，请使用运行或添加源码入口。' : '此配置不支持调试');
    }
    if (request.points !== undefined) {
      await syncPoints(request.points);
      assertRoot();
    }
    const active = live();
    if (active.length + list.length > MAX_LIVE) throw new Error('同时运行的目标不能超过 16 个');
    if (list.some(item => active.some(run => run.data.configId === item.id))) {
      throw new Error('目标已在运行中，请先停止');
    }
    // Reserve IDs even for members waiting for a port. There is no await
    // between the duplicate check above and inserting the new run records.
    const members = list.map(item => createRun({
      root, database, config: item, groupId, groupConfigId: groupId ? config.id : undefined,
      // Only source targets use debugger readiness. Commands and JARs keep
      // their normal startup and port checks even in a debug group.
      debug: debug && DEBUGGABLE.has(item.kind), getPoints: () => points, changed: notify, assertRoot,
    }));
    runs = [...members, ...active, ...runs.filter(run => !run.active).slice(0, MAX_HISTORY)];
    if (!measurement) measurement = setInterval(() => {
      sampleMemory(runs);
      notify();
    }, 3000).unref();
    notify();
    void launchGroup(members);
  }

  function findRun(id) {
    const run = runs.find(item => item.data.id === id);
    if (!run) throw new Error('本工作区没有这个运行实例');
    return run;
  }

  async function request(input) {
    // A vanished directory must not prevent stopping its existing processes.
    if (input.action !== 'stop') assertRoot();
    switch (input.action) {
      case 'state':
        if (!scan || input.refresh) {
          scan = discoverConfigs(root);
          const current = scan;
          const result = await current;
          if (scan === current) detected = result;
        } else await scan;
        break;
      case 'save': {
        const item = normalizeConfig(input.config);
        if (item.id.startsWith('detected:')) throw new Error('请将探测结果另存为本机配置');
        targets(item);
        const next = [item, ...configs.filter(other => other.id !== item.id)];
        if (next.length > MAX_CONFIGS) throw new Error('本工作区的启动配置已达上限');
        persist(next, points);
        break;
      }
      case 'remove': {
        const next = configs.filter(item => item.id !== input.id);
        if (configs.length === next.length) throw new Error('未找到本机配置');
        persist(next, points);
        break;
      }
      case 'start': await start(input); break;
      case 'stop': {
        if (!input.id) throw new Error('缺少运行实例');
        const matching = runs.filter(item => item.data.id === input.id || item.data.groupId === input.id);
        if (!matching.length) throw new Error('本工作区没有这个运行实例');
        await Promise.all(matching.map(item => item.stop()));
        break;
      }
      case 'points': await syncPoints(input.points); break;
      case 'control': await findRun(input.id).control(input.command, input.frame, input.targetId); break;
      case 'target': await findRun(input.id).selectTarget(input.targetId); break;
      case 'input': await findRun(input.id).input(input.text); break;
      case 'clear': findRun(input.id).clear(); break;
      case 'release': await releaseLanguage(); break;
      default: throw new Error('未知的开发视图操作');
    }
    return { configs: snapshotConfigs(configs, detected), points, runs: runs.map(run => run.snapshot(input.outputId, input.knownLogVersion)), resources: languageStatus() };
  }

  // The worker can start through the code editor and idle out independently.
  const unsubscribe = onLanguageStatus(notify);
  const trials = require('./pause-trial.cjs').createPauseTrials({root,findRun,assertRoot});
  async function dispose() {
    closed = true;
    unsubscribe();
    trials.close();
    clearTimeout(pending);
    clearInterval(measurement);
    await Promise.all(runs.map(run => run.stop()));
    if (publishedActive) changed(cwd, { running: 0, paused: 0 });
    publishedActive = false;
    runs = [];
  }

  return { request, dispose, live, root, pauseTrial: trials.request };
}

module.exports = { createRuntime };
