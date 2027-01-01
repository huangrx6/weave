import type { LaunchConfig, Point, StudioRun } from '../../types/dev-studio';

export const kinds = {
  node: 'Node.js / TypeScript', browser: '浏览器', electron: 'Electron',
  python: 'Python', 'spring-boot': 'Spring Boot', java: 'Java 单文件', 'java-jar': 'Java JAR',
  'java-attach': '附加本机 JVM', command: '项目脚本 / Shell 命令', group: '组合启动',
};

export function isLive(run?: StudioRun) {
  return run?.state === 'running' || run?.state === 'starting' || run?.state === 'paused';
}

function fileKind(path: string) {
  return /\.pyw?$/i.test(path) ? 'python' : /\.java$/.test(path) ? 'java' : /\.jar$/i.test(path) ? 'java-jar'
    : /\.[cm]?[jt]s$/i.test(path) ? 'node' : 'command';
}

export function fileConfig(path: string): LaunchConfig {
  const kind = fileKind(path);
  return {id: crypto.randomUUID(), name: kind === 'command' ? '' : path.split('/').pop()!,
    kind, entry: kind === 'command' ? '' : path, args: [], dir: '.'};
}

export function isDebugOnly(config: LaunchConfig) {
  return config.kind === 'java-attach' || config.kind === 'browser' || config.kind === 'electron';
}

// Validate the raw authority first: URL normalizes abbreviated IPv4 hosts,
// escaped hostnames and backslashes before exposing its parsed properties.
export function isLocalBrowserUrl(value: string) {
  if (!value || value.length > 4096 || /[\s\\?#\u0000-\u001f\u007f]/.test(value)) return false;
  const match = value.match(/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(?:\/.*)?$/i);
  if (!match || (match[1] && (Number(match[1]) < 1 || Number(match[1]) > 65535))) return false;
  try {
    const url = new URL(value);
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

export function browserConfig(url: string, dir = '.'): LaunchConfig {
  return {
    id: crypto.randomUUID(), kind: 'browser', entry: url, args: [], dir: dir || '.',
    name: isLocalBrowserUrl(url) ? '浏览器 · ' + new URL(url).host : '浏览器',
  };
}

function projectPath(value: string) {
  return !!value.trim() && !/^(?:[\\/]|[a-z]:)|\0/i.test(value)
    && !value.split(/[\\/]/).some(part => part === '..' || part === '.pi');
}

// Keep the renderer explanation in sync with the native launch validator.
const electronReserved = /^[-/]+(?:inspect|debug|remote-debugging|remote-allow-origins|user-data-dir|js-flags|no-sandbox|disable-sandbox|disable-web-security|allow-file-access|proxy-|host-resolver|app(?:=|$)|load-extension|type(?:=|$)|require|eval|import|node-options|run-as-node)|^-(?:e|r|p)(?:=|$)/i;
const javaEntryOption = /^(-jar|-m|--module|--source|-cp|--class-path|-classpath)(?:[=\s]|$)/i;
const jasyptWarning = '请移除参数中的 Jasypt 密码，选择已保存的密钥或使用环境变量 JASYPT_ENCRYPTOR_PASSWORD。';

function containsJasyptPassword(config: LaunchConfig) {
  if (config.kind === 'command') return /jasypt[._-]encryptor[._-]password\s*[:=]/i.test(config.entry);
  return (config.kind === 'java-jar' || config.kind === 'spring-boot') && [...(config.vmArgs ?? []), ...config.args, ...(config.env ?? [])]
    .some(arg => /jasypt[._-]encryptor[._-]password/i.test(arg));
}

function pathParts(path: string) {
  return path.split(/[\\/]/).filter(part => part && part !== '.');
}

export function springModuleDir(entry: string) {
  return pathParts(entry).slice(0, -1).join('/') || '.';
}

export function isMavenModule(entry: string) {
  return /(?:^|[\\/])pom\.xml$/.test(entry);
}

// Never pick an arbitrary service in a multi-module project. Only copy the
// detected module identity, without any launch or credential overrides.
export function springDefaults(config: LaunchConfig, all: LaunchConfig[], active: string) {
  const candidates = all.filter(item => item.kind === 'spring-boot' && item.source);
  const fromFile = config.kind === 'java' || config.kind === 'java-jar' ? config.entry : active;
  const matching = candidates.filter(item => {
    const dir = springModuleDir(item.entry);
    if (config.kind === 'command' && config.entry) return config.dir === dir;
    const modulePath = dir === '.' ? '' : dir + '/';
    return fromFile && (fromFile.startsWith(modulePath + 'src/main/') || fromFile.startsWith(modulePath + 'target/')
      || fromFile.startsWith(modulePath + 'build/libs/') || fromFile === item.entry);
  });
  const target = matching.length === 1 ? matching[0] : candidates.length === 1 ? candidates[0] : undefined;
  if (target) {
    const { name, entry, dir, buildRoot, mainClass } = target;
    return { name, entry, dir, buildRoot, mainClass };
  }
  return { name: kinds['spring-boot'], entry: '', dir: '.', buildRoot: undefined, mainClass: undefined };
}

function executablePath(value: string) {
  if (value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) || value.split(/[\\/]/).includes('.pi')) return false;
  return /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value)
    || (/^[A-Za-z0-9_.+][A-Za-z0-9_.+-]*$/.test(value) && value !== '.' && value !== '..');
}

// Match launch-options.cjs so invalid options are flagged before preview or save.
const RESERVED_ENV = /^(?:__PROTO__|PATH|LD_PRELOAD|DYLD_INSERT_LIBRARIES)$/i;
const JAVA_ENV = /^(?:_?JAVA_OPTIONS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH|JAVA_HOME)$/i;
const LAUNCHER_ENV: Partial<Record<LaunchConfig['kind'], RegExp>> = {
  command: /^(?:BASH_ENV|ENV|ZDOTDIR)$/i,
  node: /^(?:NODE_OPTIONS|NODE_INSPECT_RESUME_ON_START)$/i,
  electron: /^(?:NODE_OPTIONS|NODE_INSPECT_RESUME_ON_START|ELECTRON_.*)$/i,
  java: JAVA_ENV, 'java-jar': JAVA_ENV, 'spring-boot': JAVA_ENV,
};
const PRIVATE_KEY = /password|passwd|secret|token|(?:api|private|access|auth)[._-]?key|credential|cookie|authorization/i;
const PRIVATE_VALUE = /:\/\/[^/\s]*:[^/\s]*@|(?:password|passwd|secret|token|(?:api|private|access|auth)[._-]?key|credential|cookie|authorization)\s*[:=]/i;
const NODE_FLAG = /^--(?:enable-source-maps|expose-gc|no-warnings|trace-warnings|trace-uncaught|trace-deprecation|no-deprecation|throw-deprecation|preserve-symlinks(?:-main)?|experimental-(?:strip-types|transform-types|vm-modules)|use-system-ca|use-env-proxy|openssl-legacy-provider)$/;
const NODE_VALUE = /^--(?:max-old-space-size|max-semi-space-size|max-http-header-size|stack-trace-limit|stack-size|conditions|dns-result-order|unhandled-rejections|require|import|(?:experimental-)?loader)=.+$/;
const PYTHON_FLAG = /^-(?:B|bb?|E|I|OO?|P|q|s|S|u|vv?|W\S+|X[a-zA-Z_][\w-]*(?:=\S+)?)$/;
const hasProfile = /^(?:(?:-D|--)spring[._-]profiles[._-]active|SPRING_PROFILES_ACTIVE)(?:[=\s]|$)/i;
const hasPort = /^(?:(?:-D|--)server[._-]port|SERVER_PORT|PORT)(?:[=\s]|$)/i;

function springError(config: LaunchConfig) {
  const { entry, buildRoot, buildTool, runtime, mainClass, profiles, mavenProfiles, env = [], vmArgs = [] } = config;
  const maven = isMavenModule(entry);
  if (!projectPath(entry) || /[\r\n]/.test(entry) || (!maven && !/(?:^|[\\/])build\.gradle(?:\.kts)?$/.test(entry))) {
    return '请填写模块的 pom.xml、build.gradle 或 build.gradle.kts 相对路径';
  }
  const root = pathParts(buildRoot || springModuleDir(entry));
  const module = pathParts(entry).slice(0, -1);
  if (buildRoot && (!projectPath(buildRoot) || /[\r\n]/.test(buildRoot) || root.some((part, i) => module[i] !== part))) {
    return '构建根目录必须位于项目内，并包含所选模块';
  }
  if (maven && /(^[-!+]|[:,])/.test(module.slice(root.length).join('/'))) return 'Maven 模块路径不能包含逗号、冒号或以 -、!、+ 开头';
  if (!mainClass || mainClass.length > 512 || !/^[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u.test(mainClass)) {
    return '请填写包含包名的 Java 主类，例如 org.example.Application';
  }
  if (buildTool === '') return '请填写构建工具路径，或选择自动检测';
  if ((runtime && !executablePath(runtime)) || (buildTool && !executablePath(buildTool.replace(/^~\//, '/')))) {
    return '请使用可执行文件名或完整路径';
  }
  const { mavenSettings, mavenRepository, mavenOffline } = config;
  if (!maven && (mavenProfiles || mavenSettings || mavenRepository || mavenOffline)) return 'Gradle 项目不使用 Maven 选项';
  for (const value of [mavenSettings, mavenRepository]) {
    if (value && (!value.trim() || value.length > 4096 || /[\x00-\x1f\x7f<>]|^~(?!\/)|^[a-z][\w+.-]*:\/\//i.test(value)
      || value.split(/[\\/]/).some(part => part === '..' || part === '.pi'))) return 'Maven 设置和仓库请使用本机路径或项目相对路径';
  }
  if (mavenSettings && !/\.xml$/i.test(mavenSettings.trim())) return '请选择 Maven 设置 XML 文件';
  for (const list of [profiles, mavenProfiles]) {
    if (list && (list.length > 4096 || list.split(',').some(name => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name.trim())))) {
      return '多个 Profile 用英文逗号分隔，例如 test,local';
    }
  }
  const options = [...vmArgs, ...config.args, ...env].map(value => value.trim());
  if (profiles && options.some(arg => hasProfile.test(arg))) return '请只在「激活的 Profile」或参数中设置一次 Spring Profile';
  if (config.port && options.some(arg => hasPort.test(arg))) return '服务端口已填写，请移除重复的端口参数或变量';
  if (options.some(arg => /[\r\n\0]/.test(arg) || /:\/\/[^/\s]*:[^/\s]*@/.test(arg) ||
    /(?:password|passwd|secret|token|api[._-]?key|private[._-]?key|credential|cookie|authorization)\s*[:=]/i.test(arg) ||
    (/^(?:-D|--)/.test(arg) && PRIVATE_KEY.test(arg.split('=', 1)[0])))) {
    return '请移除参数或环境变量中的凭据，使用密钥管理或系统环境';
  }
  return '';
}

export function samePoint(a: Point, b: Point) {
  return a.path === b.path && a.line === b.line;
}

export function canDebug(config: LaunchConfig, all: LaunchConfig[] = []): boolean {
  if (config.kind === 'group') return resolveTargets(config, all).some(item => canDebug(item));
  return config.kind !== 'command' && config.kind !== 'java-jar';
}

export function resolveTargets(config: LaunchConfig, all: LaunchConfig[]) {
  if (config.kind !== 'group') return [config];
  return (config.members || []).flatMap(id => all.filter(item => item.id === id && item.kind !== 'group' && !isDebugOnly(item)));
}

function optionsError({ kind, env = [], runtimeArgs = [], port }: LaunchConfig) {
  if (env.length && ['group', 'browser', 'java-attach'].includes(kind)) return '请在独立的服务配置中设置环境变量';
  if (env.length > 128 || env.some(line => line.length > 4096)) return '环境变量最多 128 项，每项最多 4096 个字符';
  const names = new Set<string>();
  for (const line of env) {
    if (!/^[A-Za-z_]\w*=/.test(line) || /[\x00-\x1f\x7f]/.test(line)) return '环境变量每行填写一个 KEY=value';
    const name = line.slice(0, line.indexOf('=')).toUpperCase();
    if (RESERVED_ENV.test(name) || LAUNCHER_ENV[kind]?.test(name)) return '请移除保留的环境变量 ' + name;
    if (PRIVATE_KEY.test(name) || PRIVATE_VALUE.test(line)) return '请将敏感值移至密钥管理或系统环境';
    if (port && (name === 'PORT' || name === 'SERVER_PORT')) return '服务端口已填写，请移除重复的端口变量';
    if (names.has(name)) return '环境变量名称不能重复';
    names.add(name);
  }
  if (runtimeArgs.length > 128) return '运行时选项最多 128 项';
  for (const arg of runtimeArgs) {
    if (arg.length > 4096 || /[\x00-\x1f\x7f]/.test(arg) || PRIVATE_VALUE.test(arg)) return '请检查运行时选项的长度和敏感信息';
    const flag = arg.trim();
    if (kind === 'node' && !NODE_FLAG.test(flag) && !NODE_VALUE.test(flag)) return '请每行填写一个支持的 Node.js 选项，带值时使用等号';
    if (kind === 'python' && !PYTHON_FLAG.test(flag)) return '请每行填写一个 Python 解释器选项，例如 -B 或 -Xdev';
    if (kind !== 'node' && kind !== 'python') return '仅 Node.js 和 Python 支持运行时选项';
  }
  return '';
}

export function configError(config: LaunchConfig, all: LaunchConfig[]) {
  if (!config.name.trim()) return '请填写配置名称';
  if (containsJasyptPassword(config)) return jasyptWarning;
  const optionError = optionsError(config);
  if (optionError) return optionError;
  if (config.kind === 'group') {
    if (!config.members?.length) return '请按启动顺序勾选已保存或已检测到的服务';
    if (config.members.length > 16) return '组合最多可选择 16 个服务';
    if (config.members.includes(config.id) || new Set(config.members).size !== config.members.length) return '组合不能重复或包含自身';
    const targets = resolveTargets(config, all);
    if (targets.length !== config.members.length) return '组合中有已删除或无法单独运行的服务，请移除失效项';
    const ports = new Set<number>();
    for (const target of targets) {
      if (target.port && ports.has(target.port)) return '组合中多个服务使用端口 ' + target.port + '，请为它们设置不同端口';
      if (target.port) ports.add(target.port);
    }
    return '';
  }
  if (config.kind === 'browser') {
    if (!config.entry) return '请填写已启动的本机页面地址';
    if (!isLocalBrowserUrl(config.entry)) return '请输入本机 HTTP 或 HTTPS 地址。仅支持 localhost、127.0.0.1 和 [::1]，请移除凭据、空白、查询参数和片段。';
    if (!projectPath(config.dir || '.')) return '源码根目录应为项目内的相对路径';
    if (config.runtime || config.args.length || config.port !== undefined) return '浏览器调试仅使用页面地址和源码根目录';
    return '';
  }
  if (config.kind === 'electron') {
    if (!projectPath(config.entry)) return '请填写应用入口，可使用 . 或项目内的相对路径';
    if (!projectPath(config.dir || '.')) return '工作目录应为项目内的相对路径';
    if (config.port !== undefined) return '调试端口由工作台分配';
    if (config.args.some(arg => electronReserved.test(arg.trim()))) return '请移除控制调试端口、用户数据目录或运行环境的保留参数';
    return '';
  }
  if (config.port !== undefined && (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)) return '端口应为 1 到 65535 的整数';
  if (config.kind === 'java-attach') return config.port ? '' : '请填写本机 JDWP 端口';
  if (config.kind === 'java' || config.kind === 'java-jar' || config.kind === 'spring-boot') {
    if (config.kind === 'java' && (!projectPath(config.entry) || fileKind(config.entry) !== 'java')) return '请选择 Java 入口文件';
    if (config.kind === 'java-jar' && (!projectPath(config.entry) || fileKind(config.entry) !== 'java-jar')) return '请填写项目内可执行 JAR 文件的相对路径';
    if (!projectPath(config.dir || '.')) return '工作目录应为项目内的相对路径';
    if (config.jasyptSecretName !== undefined && !/^[A-Z][A-Z0-9_]{0,63}$/.test(config.jasyptSecretName)) return '请重新选择 Jasypt 密钥';
    const vmArgs = config.vmArgs ?? [];
    if (vmArgs.length > 128 || config.args.length > 128 || [...vmArgs, ...config.args].some(arg => arg.length > 4096)) {
      return 'JVM 参数与程序参数各限 128 项，每项最多 4096 个字符';
    }
    if (vmArgs.some(arg => !arg.trim().startsWith('-') || /[\r\n\0]/.test(arg))) return '每行填写一个以 - 开头的 JVM 参数，请移除空行';
    if (vmArgs.some(arg => javaEntryOption.test(arg.trim()))) return '请移除指定启动入口或类路径的 JVM 参数';
    if (config.kind !== 'java-jar' && vmArgs.some(arg => /^-(?:agentlib:jdwp|Xrunjdwp)/i.test(arg.trim()))) return '调试端口由工作台分配，请移除 JDWP 参数';
    return config.kind === 'spring-boot' ? springError(config) : '';
  }
  if (!projectPath(config.dir || '.')) return '工作目录应为项目内的相对路径';
  if (config.kind !== 'command' && !projectPath(config.entry)) return '请填写项目内的入口文件路径';
  if (!config.entry.trim()) return config.kind === 'command' ? '请填写命令' : '请填写入口文件';
  if (canDebug(config) && fileKind(config.entry) !== config.kind) return '请检查入口文件的语言和扩展名';
  return '';
}

// Entries are stored relative to the workspace, but the preview starts in dir.
function jarPathFromDir(entry: string, dir: string) {
  const file = pathParts(entry);
  const base = pathParts(dir);
  let common = 0;
  while (common < base.length && base[common] === file[common]) common++;
  return '../'.repeat(base.length - common) + file.slice(common).join('/');
}

function formatCommand(words: string[]) {
  return words.map(word => /^[a-zA-Z0-9_./-]+$/.test(word) ? word : JSON.stringify(word)).join(' ');
}

export function preview(config: LaunchConfig) {
  const invalidOptions = optionsError(config);
  if (invalidOptions) return invalidOptions;
  if (containsJasyptPassword(config)) return jasyptWarning;
  if (config.kind === 'browser') return config.entry + '\n源码根目录　' + (config.dir || '.');
  if (config.kind === 'java-attach') return (config.runtime || 'java') + ' · JDWP 127.0.0.1:' + config.port;
  if (config.kind === 'spring-boot') {
    const invalid = configError(config, []);
    if (invalid) return invalid;
    const maven = isMavenModule(config.entry);
    const tool = config.buildTool || (maven ? 'Maven' : 'Gradle');
    const root = config.buildRoot || springModuleDir(config.entry);
    const build = [tool, maven ? 'compile' : 'classes'];
    const vm = (config.vmArgs ?? []).map(arg => arg.trim());
    if (config.mavenProfiles) build.push('-P' + config.mavenProfiles.replace(/\s/g, ''));
    if (config.mavenSettings) build.push('-s', config.mavenSettings);
    if (config.mavenRepository) build.push('-Dmaven.repo.local=' + config.mavenRepository);
    if (config.mavenOffline) build.push('-o');
    if (config.profiles) vm.push('-Dspring.profiles.active=' + config.profiles.replace(/\s/g, ''));
    if (config.port) vm.push('-Dserver.port=' + config.port);
    const launch = [config.runtime || 'java', ...vm, '-cp', '<运行时类路径>', config.mainClass!, ...config.args];
    return '构建  ' + root + '  ›  ' + formatCommand(build) + '  ·  ' + config.entry
      + '\n运行  ' + (config.dir || '.') + '  ›  ' + formatCommand(launch);
  }
  const jar = config.kind === 'java-jar';
  const runtime = config.runtime || (config.kind === 'electron' ? '项目内 Electron'
    : config.kind === 'python' ? 'python3' : jar ? 'java' : config.kind);
  const entry = jar ? [...(config.vmArgs ?? []).map(arg => arg.trim()), '-jar', jarPathFromDir(config.entry, config.dir)] :
    [...(config.vmArgs ?? config.runtimeArgs ?? []).map(arg => arg.trim()), config.entry];
  const scriptPort = config.packagePort && config.port ? (config.entry.startsWith('npm ') ? ' --' : '') + ' --port ' + config.port : '';
  const command = config.kind === 'command' ? config.entry + scriptPort : formatCommand([runtime, ...entry, ...config.args]);
  return (config.dir || '.') + '  ›  ' + command + (config.port ? '   [PORT / SERVER_PORT = ' + config.port + ']' : '');
}

export function draftText(point: Point | undefined, variables: Array<{name: string; value: string}>, selected: number[]) {
  const context = point ? point.path + ':' + point.line : '';
  return ['请帮我分析' + (context ? ' ' + context : '当前项目') + ' 的执行逻辑，并给出可验证的测试用例。',
    ...variables.flatMap((v, i) => selected.includes(i) ? [v.name + ' = ' + v.value] : [])].join('\n');
}
