const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readWorkspaceScripts } = require('../terminal/index.cjs');
const { SEARCH_IGNORED_DIRS, workspaceFile } = require('../workspace/index.cjs');
const { redact } = require('./output.cjs');
const { executableJars, normalizeJavaOptions } = require('./java-jar.cjs');
const { normalizeEnvironment, normalizeRuntimeArgs } = require('./launch-options.cjs');
const { BUILD_FILE, normalizeSpring, validateSpringPaths, springScanner } = require('./spring-config.cjs');

const { browserUrl } = require('./browser-url.cjs');
const KINDS = new Set(['node', 'java', 'java-jar', 'spring-boot', 'java-attach', 'python', 'command', 'group', 'browser', 'electron']);
const DEBUG_ONLY = new Set(['java-attach', 'browser', 'electron']);
const FILE_KINDS = new Set(['node', 'python', 'java', 'java-jar', 'spring-boot']);
const MAX_CONFIGS = 128;
// Match the exact script commands recognised by package-launch.ts. Never
// append arguments to shell expressions or already customised command lines.
const PACKAGE_SCRIPT = /^(?:(?:npm|pnpm|yarn|bun) run |yarn )[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;

function settingsKey(cwd) {
  return 'studio.dev-studio.' + createHash('sha256').update(cwd).digest('hex');
}

function stringField(value, label, limit, optional = false) {
  if (typeof value !== 'string' || value.includes('\0') || value.length > limit || (!optional && !value.trim())) {
    throw new Error(label + '无效');
  }
  return value;
}

function relative(value) {
  const input = stringField(value, '项目相对路径', 4096);
  if (path.isAbsolute(input) || path.win32.isAbsolute(input) || /^[A-Za-z]:/.test(input) || input.split(/[\\/]/).some(part => part === '..' || part === '.pi')) {
    throw new Error('请选择项目内的相对路径');
  }
  return input;
}

function reservedElectronArgument(arg) {
  return /^[-/]+(?:inspect|debug|remote-debugging|remote-allow-origins|user-data-dir|js-flags|no-sandbox|disable-sandbox|disable-web-security|allow-file-access|proxy-|host-resolver|app(?:=|$)|load-extension|type(?:=|$)|require|eval|import|node-options|run-as-node)|^-(?:e|r|p)(?:=|$)/i.test(arg.trim());
}

function normalizeConfig(value) {
  const kind = value?.kind;
  if (!KINDS.has(kind)) throw new Error('请选择启动类型');
  const config = {
    id: stringField(value.id, '配置 ID', 256),
    name: stringField(value.name, '配置名称', 256).trim(),
    kind,
    dir: relative(value.dir || '.'),
    entry: '',
    args: [],
  };
  if (value.env !== undefined || kind === 'spring-boot') {
    config.env = normalizeEnvironment(kind, value.env === undefined ? [] : value.env, value.port);
  }
  if (value.runtimeArgs !== undefined) config.runtimeArgs = normalizeRuntimeArgs(kind, value.runtimeArgs);
  if (kind === 'browser' || kind === 'electron') {
    if (value.port !== undefined) throw new Error('调试窗口不使用服务端口字段');
    if (kind === 'browser' && (value.runtime || value.args?.length)) throw new Error('浏览器配置不接受外部运行时或参数');
  }
  if (kind === 'browser') {
    config.entry = browserUrl(value.entry).href;
  } else if (kind === 'group') {
    if (!Array.isArray(value.members) || !value.members.length || value.members.length > 16) {
      throw new Error('请选择 1 到 16 个启动目标');
    }
    config.members = value.members.map(id => stringField(id, '启动目标', 256));
    if (config.members.includes(config.id) || new Set(config.members).size !== config.members.length) {
      throw new Error('组合不能重复或包含自身');
    }
  } else {
    if (value.port !== undefined || kind === 'java-attach') {
      if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('端口应为 1 到 65535 之间的整数');
      config.port = value.port;
    }
    if (kind === 'command') {
      config.entry = stringField(value.entry, '命令', 8192);
      if (value.args?.length) throw new Error('请将 Shell 参数直接写在命令中');
    } else {
      if (value.runtime) config.runtime = stringField(value.runtime, '运行时', 4096).trim();
      if (FILE_KINDS.has(kind) || kind === 'electron') {
        config.entry = relative(value.entry);
        const extensions = { node: /\.[cm]?[jt]s$/i, python: /\.pyw?$/i, java: /\.java$/, 'java-jar': /\.jar$/i, 'spring-boot': BUILD_FILE };
        if (kind !== 'electron' && !extensions[kind].test(config.entry.split(/[\\/]/).at(-1))) throw new Error('入口文件与所选运行时不匹配');
        if (!Array.isArray(value.args) || value.args.length > 128) throw new Error('请按列表填写启动参数');
        config.args = value.args.map(arg => stringField(arg, '参数', 4096, true));
        if (kind === 'java' && value.vmArgs !== undefined) {
          config.vmArgs = normalizeJavaOptions(value).vmArgs;
          if (config.vmArgs.some(arg => /^-(?:agentlib:jdwp|Xrunjdwp)/i.test(arg))) {
            throw new Error('调试端口由工作台管理，请移除 JDWP 参数');
          }
        }
        if (kind === 'java-jar' || kind === 'spring-boot') Object.assign(config, normalizeJavaOptions(value));
        if (kind === 'spring-boot') normalizeSpring(config, value, relative);
        if (kind === 'electron' && config.args.some(reservedElectronArgument)) {
          throw new Error('请移除控制 Electron 调试端口、用户数据目录或运行环境的保留参数');
        }
      }
    }
  }
  if (value.packagePort !== undefined && typeof value.packagePort !== 'boolean') throw new Error('端口参数选项无效');
  if (value.packagePort) {
    if (kind !== 'command' || !PACKAGE_SCRIPT.test(config.entry)) throw new Error('仅可为单个项目脚本追加 --port');
    if (!config.port) throw new Error('使用 --port 时请填写服务端口');
    config.packagePort = true;
  }
  const text = [config.id, config.name, config.dir, config.runtime, config.entry, config.buildRoot,
    config.mainClass, config.profiles, config.mavenProfiles, config.mavenSettings, config.mavenRepository,
    config.buildTool, ...(config.env || []),
    ...(config.runtimeArgs || []), ...(config.vmArgs || []), ...config.args, ...(config.members || [])].join(' ');
  if (text.length > 32_768) throw new Error('启动配置过长');
  if (redact(text) !== text) throw new Error('请移除配置中的凭据与控制字符，使用本地环境变量');
  return config;
}

function resolveLaunch(root, config) {
  const cwd = workspaceFile(root, config.dir);
  if (!fs.statSync(cwd).isDirectory()) throw new Error('工作目录不可用');
  if (config.kind === 'command') {
    const separator = config.entry.startsWith('npm run ') ? ' --' : '';
    const command = config.packagePort ? config.entry + separator + ' --port ' + config.port : config.entry;
    return { cwd, command };
  }
  if (config.kind === 'electron') {
    const file = workspaceFile(root, config.entry);
    const stat = fs.statSync(file);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('请选择 Electron 应用目录或主进程入口文件');
    return { cwd, file };
  }
  if (!FILE_KINDS.has(config.kind)) return { cwd };
  const file = workspaceFile(root, config.entry);
  if (!fs.statSync(file).isFile()) throw new Error('请选择可运行的文件');
  if (config.kind === 'spring-boot') validateSpringPaths(root, config, file, cwd);
  return { cwd, file };
}

function normalizePoints(root, points) {
  if (!Array.isArray(points) || points.length > 500) throw new Error('最多可设置 500 个断点');
  const unique = new Map();
  for (const point of points) {
    const file = relative(point?.path);
    if (!Number.isSafeInteger(point.line) || point.line < 1) throw new Error('断点行号无效');
    // A previously open file may have disappeared. Never pass stale paths to an adapter.
    try {
      if (!fs.statSync(workspaceFile(root, file)).isFile()) continue;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    unique.set(file + ':' + point.line, { path: file, line: point.line });
  }
  return [...unique.values()];
}

// Discovery is read-only and bounded. Never evaluate package metadata, import
// source files, run a wrapper, or follow symlinks when looking for candidates.
async function discoverConfigs(root) {
  const configs = [];
  const queue = [{ dir: '.', depth: 0, manager: null }];
  const modules = [];
  const springSources = new Set();
  const scanSpring = springScanner(root, springSources);
  const visited = new Set();
  let budget = 4000;
  function detectedId(...parts) {
    return 'detected:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
  }
  function add(dir, kind, entry, source, name, script, spring, legacyId = spring?.legacyId) {
    const id = spring ? detectedId(dir, kind, entry, spring.mainClass) : detectedId(dir, kind, entry);
    const candidate = { id, name: dir === '.' ? name : dir + ' · ' + name, dir, kind, entry, args: [] };
    if (spring) Object.assign(candidate, { dir: spring.buildRoot, buildRoot: spring.buildRoot, mainClass: spring.mainClass });
    try {
      const item = { ...normalizeConfig(candidate), source, script };
      if (legacyId) item.legacyId = legacyId;
      configs.push(item);
    } catch { /* untrusted names */ }
  }
  for (let index = 0; index < 64 && (modules.length || queue.length) && budget > 0 && configs.length < MAX_CONFIGS; index++) {
    const { dir, depth, reactor, gradle, manager } = modules.shift() ?? queue.shift();
    if (visited.has(dir)) continue;
    visited.add(dir);
    const cwd = path.join(root, dir);
    const files = new Set();
    const directories = new Set();
    let linkedScript = false;
    try {
      const directory = await fs.promises.opendir(cwd);
      for await (const item of directory) {
        if (--budget < 0) break;
        const name = item.name;
        if (name.startsWith('.')) continue;
        if (item.isFile()) files.add(name);
        else if (item.isSymbolicLink() && /^(package\.json|Makefile|GNUmakefile|makefile)$/.test(name)) linkedScript = true;
        else if (item.isDirectory() && !SEARCH_IGNORED_DIRS.has(name)) directories.add(name);
      }
    } catch { continue; }
    if (budget < 0) break;
    // Carry the nearest package manager through monorepo folders such as
    // apps/ and packages/ without looking above the selected project.
    let childManager = manager;
    if (!linkedScript && ['package.json', 'Makefile', 'GNUmakefile', 'makefile'].some(file => files.has(file))) {
      const workspace = readWorkspaceScripts(cwd, manager);
      childManager = workspace.packageManager ?? manager;
      for (const script of workspace.scripts) {
        if (!/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(script.name)) continue;
        const preview = script.source === 'package.json' ? redact(script.detail) + (script.detail.length === 140 ? '…' : '') : undefined;
        const legacyId = script.legacyCommand && detectedId(dir, 'command', script.legacyCommand);
        add(dir, 'command', script.command, script.source, script.command, preview, undefined, legacyId);
      }
    }
    if (!linkedScript && files.has('package.json')) {
      // Electron's package main can itself be outside the package (or be
      // resolved by a loader). Discover directories only for local entries.
      try {
        const manifest = path.join(cwd, 'package.json');
        const stat = await fs.promises.lstat(manifest);
        if (stat.isFile() && stat.size <= 512 * 1024) {
          const pkg = JSON.parse(await fs.promises.readFile(manifest, 'utf8'));
          if (typeof (pkg?.devDependencies?.electron ?? pkg?.dependencies?.electron) === 'string') {
            const main = relative(pkg.main || 'index.js');
            const file = workspaceFile(root, path.resolve(cwd, main));
            if ((await fs.promises.stat(file)).isFile()) add(dir, 'electron', dir, 'package.json', 'Electron');
          }
        }
      } catch { /* A missing build output is not a launchable application. */ }
    }
    const gradleRoot = files.has('settings.gradle') || files.has('settings.gradle.kts') ? dir : gradle;
    for (const file of files) {
      const entry = dir === '.' ? file : dir + '/' + file;
      if (/^(main|app|server|index)\.(cjs|mjs|js|ts|mts|cts)$/.test(file)) add(dir, 'node', entry, 'Node.js', file);
      if (/^(main|app|server|manage|__main__)\.py$/.test(file)) add(dir, 'python', entry, 'Python', file);
      if (/^(Main|App|[A-Za-z0-9_]*Application)\.java$/.test(file)) add(dir, 'java', entry, 'Java', file);
      if (!BUILD_FILE.test(file)) continue;
      const buildFile = path.join(cwd, file);
      try {
        if ((await fs.promises.stat(buildFile)).size > 512 * 1024) continue;
        const maven = file === 'pom.xml';
        const build = (await fs.promises.readFile(buildFile, 'utf8')).replace(/<!--[\s\S]*?-->/g, '');
        if (maven && (/<packaging>\s*pom\s*<\/packaging>/.test(build) || /<modules>/.test(build))) {
          // An aggregator may import Spring's BOM without having any runnable code.
          // Prioritize declared child directories within the same traversal budget.
          // Check each segment of a nested module before descending. Paths from
          // the POM can never opt into following a link or browsing a parent.
          for (const [, raw] of build.matchAll(/<module>([^<]{1,512})<\/module>/g)) {
            if (modules.length >= 64 || depth >= 10 || budget <= 0) break;
            const parts = raw.trim().replace(/^\.\//, '').replace(/\/$/, '').split(/[\\/]/);
            if (parts.length + depth > 10 || !directories.has(parts[0]) ||
                parts.some(name => !name || name.startsWith('.') || name.includes(':') || SEARCH_IGNORED_DIRS.has(name))) continue;
            let child = path.posix.join(dir, parts[0]);
            for (const part of parts.slice(1)) {
              child = path.posix.join(child, part);
              if (--budget < 0 || !(await fs.promises.lstat(path.join(root, child)).catch(() => null))?.isDirectory()) {
                child = '';
                break;
              }
            }
            if (child) modules.push({ dir: child, depth: depth + parts.length, reactor: reactor ?? dir, manager: childManager });
          }
          continue;
        }
        const buildRoot = (maven ? reactor : gradleRoot) ?? dir;
        const classes = await scanSpring(cwd, build, maven);
        let legacyId;
        if (classes.length === 1 && /spring-boot|org\.springframework\.boot/.test(build)) {
          // Restore the old module selection only if it maps to exactly one main class.
          const wrapper = process.platform === 'win32' ? (maven ? 'mvnw.cmd' : 'gradlew.bat') : (maven ? 'mvnw' : 'gradlew');
          const executable = files.has(wrapper) ? (process.platform === 'win32' ? wrapper : './' + wrapper) : (maven ? 'mvn' : 'gradle');
          legacyId = detectedId(dir, 'command', executable + (maven ? ' spring-boot:run' : ' bootRun'));
        }
        for (const mainClass of classes) {
          const label = classes.length === 1 ? 'Spring Boot' : 'Spring Boot · ' + mainClass;
          add(dir, 'spring-boot', entry, file, label, undefined, { buildRoot, mainClass, legacyId });
          springSources.add(path.posix.join(dir, 'src/main/java', mainClass.replaceAll('.', '/') + '.java'));
        }
        for (const jar of await executableJars(cwd, maven)) {
          add(maven ? buildRoot : dir, 'java-jar', path.posix.join(dir, jar), file, path.posix.basename(jar));
        }
      } catch { /* A missing or unreadable build file is not an entry point. */ }
    }
    if (depth < 2 || (depth < 5 && gradleRoot) || (depth < 10 && /(^|\/)src(\/main(\/java(\/.*)?)?)?$/.test(dir))) {
      for (const name of directories) {
        if (queue.length >= 64) break;
        queue.push({ dir: path.posix.join(dir, name), depth: depth + 1, gradle: gradleRoot, manager: childManager });
      }
    }
  }
  return configs.filter(item => item.kind !== 'java' || !springSources.has(item.entry)).slice(0, MAX_CONFIGS);
}

module.exports = { reservedElectronArgument, DEBUG_ONLY, settingsKey, discoverConfigs, normalizeConfig, normalizePoints, resolveLaunch, MAX_CONFIGS };
