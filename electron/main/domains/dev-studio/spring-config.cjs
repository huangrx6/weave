const fs = require('node:fs');
const path = require('node:path');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');

const BUILD_FILE = /^(?:pom\.xml|build\.gradle(?:\.kts)?)$/;
const JAVA_TYPE = /^[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u;
const PRIVATE_KEY = /password|passwd|secret|token|api[._-]?key|private[._-]?key|credential|cookie|authorization/i;

function executable(value, allowHome = false) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('请检查可执行文件路径');
  const file = value.trim();
  if (file.split(/[\\/]/).includes('.pi') || file === '.' || file === '..' ||
      !(path.isAbsolute(file) || (allowHome && file.startsWith('~/')) || /^[A-Za-z0-9_.+][A-Za-z0-9_.+-]*$/.test(file))) {
    throw new Error('请填写可执行文件的完整路径或命令名');
  }
  return file;
}

function mavenPath(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f<>]/.test(value)) {
    throw new Error('请检查' + label + '路径');
  }
  const file = value.trim();
  if (file.split(/[\\/]/).some(part => part === '..' || part === '.pi') ||
      /^~(?!\/)|^[a-z][\w+.-]*:\/\//i.test(file) || (!path.isAbsolute(file) && path.win32.isAbsolute(file))) {
    throw new Error(label + '请使用本机绝对路径、~/ 或项目相对路径');
  }
  return file;
}

function profiles(value) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('请检查 Profile');
  const names = value.split(',').map(name => name.trim());
  if (names.some(name => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name))) {
    throw new Error('Profile 仅支持字母、数字、下划线、连字符和点，多个值用逗号分隔');
  }
  return names.join(',');
}

function normalizeSpring(config, value, relative) {
  const entry = path.posix.normalize(config.entry.replaceAll('\\', '/'));
  const dir = path.posix.dirname(entry);
  const buildRoot = path.posix.normalize(relative(value.buildRoot || dir).replaceAll('\\', '/')).replace(/\/$/, '');
  const module = path.posix.relative(buildRoot, dir);
  if (module === '..' || module.startsWith('../') || /[\r\n]/.test(entry + buildRoot)) {
    throw new Error('模块必须位于构建根目录中');
  }
  if (path.posix.basename(entry) === 'pom.xml' && /[,:]|^[-!+]/.test(module)) throw new Error('Maven 模块路径包含保留字符');
  const mainClass = typeof value.mainClass === 'string' && value.mainClass.trim();
  if (!mainClass || mainClass.length > 512 || !JAVA_TYPE.test(mainClass)) throw new Error('请填写完整的 Spring Boot 主类名');
  config.entry = entry;
  config.buildRoot = buildRoot;
  config.mainClass = mainClass;
  if (config.runtime) config.runtime = executable(config.runtime);
  if (value.buildTool) config.buildTool = executable(value.buildTool, true);
  if (value.profiles) config.profiles = profiles(value.profiles);
  if (value.mavenOffline !== undefined && typeof value.mavenOffline !== 'boolean') throw new Error('请检查 Maven 离线选项');
  if (value.mavenProfiles || value.mavenSettings || value.mavenRepository || value.mavenOffline) {
    if (path.posix.basename(entry) !== 'pom.xml') throw new Error('Gradle 工程不支持 Maven 选项');
    if (value.mavenProfiles) config.mavenProfiles = profiles(value.mavenProfiles);
    if (value.mavenSettings) {
      config.mavenSettings = mavenPath(value.mavenSettings, 'Maven 设置文件');
      if (!/\.xml$/i.test(config.mavenSettings)) throw new Error('请选择 Maven 设置 XML 文件');
    }
    if (value.mavenRepository) config.mavenRepository = mavenPath(value.mavenRepository, 'Maven 本地仓库');
    if (value.mavenOffline) config.mavenOffline = true;
  }
  if (config.vmArgs.some(arg => /^-(?:agentlib:jdwp|Xrunjdwp)/i.test(arg))) throw new Error('调试端口由工作台管理，请移除 JDWP 参数');
  const args = [...config.vmArgs, ...config.args].map(arg => arg.trim());
  if (config.port && args.some(arg => /^(?:-D|--)server[._-]port(?:[=\s]|$)/i.test(arg))) {
    throw new Error('请勿重复指定服务端口');
  }
  if (config.profiles && (config.env.some(line => /^SPRING_PROFILES_ACTIVE=/i.test(line)) ||
      args.some(arg => /^(?:-D|--)spring[._-]profiles[._-]active(?:[=\s]|$)/i.test(arg)))) {
    throw new Error('请勿重复指定 Spring Profile');
  }
  for (const line of args) {
    if (/[\0\r\n]/.test(line) || /:\/\/[^/\s]*:[^/\s]*@/.test(line) ||
        (/^(?:-D|--)/.test(line) && PRIVATE_KEY.test(line.split('=', 1)[0])) ||
        /(?:password|passwd|secret|token|api[._-]?key|private[._-]?key|credential|cookie|authorization)\s*[:=]/i.test(line)) {
      throw new Error('请移除参数中的凭据或控制字符');
    }
  }
}

function validateSpringPaths(root, config, file, cwd) {
  const base = workspaceFile(root, config.buildRoot);
  const manifest = path.basename(config.entry);
  for (const target of [base, file, cwd]) assertNotProtected(target, { projectRoot: root });
  // Validate the resolved module, not only the lexical path shown in the dialog.
  if (file !== path.resolve(root, config.entry) || base !== path.resolve(root, config.buildRoot) ||
      !fs.statSync(base).isDirectory() || !file.startsWith(base + path.sep)) {
    throw new Error('请检查构建目录和模块路径，不能通过符号链接跳转');
  }
  if (path.dirname(file) !== base) {
    const files = manifest === 'pom.xml' ? ['pom.xml'] : ['settings.gradle', 'settings.gradle.kts'];
    if (!files.some(name => fs.lstatSync(path.join(base, name), { throwIfNoEntry: false })?.isFile())) {
      throw new Error('聚合构建目录缺少根 pom.xml 或 Gradle settings 文件');
    }
  }
}

// Inspect source declarations without importing classes or running a project build.
// Bounds are shared across a workspace so a large reactor cannot trigger a deep index.
function springScanner(root, springSources) {
  let entries = 4000, directories = 320, sources = 256;
  return async function scan(cwd, build, maven) {
    if (!maven) build = build.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
    const classes = new Set();
    if (/spring-boot|org\.springframework\.boot/.test(build)) {
      const declared = maven
        ? /<(mainClass|start-class|spring-boot\.run\.main-class)>\s*([^<\s]+)\s*<\/\1>/g
        : /\b(mainClass(?:Name)?)\s*(?:\.set\s*\(|=)\s*["']([^'"]+)["']/g;
      for (const [, , name] of build.matchAll(declared)) {
        if (JAVA_TYPE.test(name)) classes.add(name);
        if (classes.size >= 16) break;
      }
    }
    const folders = [];
    let dir = cwd;
    for (const part of ['src', 'main', 'java']) {
      dir = path.join(dir, part);
      if (!(await fs.promises.lstat(dir).catch(() => null))?.isDirectory()) return [...classes];
    }
    folders.push(dir);
    let remaining = 64;
    for (const folder of folders) {
      if (directories-- <= 0 || entries <= 0 || sources <= 0 || remaining <= 0 || classes.size >= 16) break;
      const files = [];
      try {
        for await (const item of await fs.promises.opendir(folder)) {
          if (--entries < 0) break;
          if (item.name.startsWith('.')) continue;
          if (item.isDirectory() && folders.length < 96) folders.push(path.join(folder, item.name));
          if (item.isFile() && item.name.endsWith('.java')) files.push(item.name);
        }
      } catch { continue; }
      // A main class is usually near the top of the package tree.
      const rank = name => /(?:Application|App|Server|Main|Boot)\.java$/i.test(name) ? 0 : 1;
      for (const name of files.sort((a, b) => rank(a) - rank(b))) {
        if (sources-- <= 0 || remaining-- <= 0 || classes.size >= 16) break;
        const file = path.join(folder, name);
        const main = await springMain(file).catch(() => undefined);
        if (main) {
          classes.add(main);
          springSources.add(path.relative(root, file).split(path.sep).join('/'));
        }
      }
    }
    return [...classes].sort();
  };
}

async function springMain(file) {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0);
    const source = buffer.toString('utf8', 0, bytesRead)
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g, ' ');
    if (!/@(?:org\.springframework\.boot\.autoconfigure\.)?SpringBootApplication\b|\bSpringApplication\s*\.\s*run\s*\(|\bnew\s+SpringApplication(?:Builder)?\s*\(/.test(source)) return;
    if (!/\b(?:public\s+static|static\s+public)\s+void\s+main\s*\(\s*(?:final\s+)?(?:java\.lang\.)?String\s*(?:(?:\[\s*\]|\.\.\.)\s*[\w$]+|[\w$]+\s*\[\s*\])\s*\)/.test(source)) return;
    const name = path.basename(file, '.java');
    const pkg = source.match(/\bpackage\s+([\p{L}\p{N}_$.]+)\s*;/u)?.[1];
    const main = pkg ? pkg + '.' + name : name;
    if (JAVA_TYPE.test(main)) return main;
  } finally { await handle.close(); }
}

module.exports = { BUILD_FILE, normalizeSpring, validateSpringPaths, springScanner };
