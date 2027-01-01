const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { assertNotProtected, workspaceFile } = require('../workspace/index.cjs');

const windows = process.platform === 'win32';
const dependencyGoal = 'org.apache.maven.plugins:maven-dependency-plugin:3.9.0:build-classpath';

// Ask Gradle for the configured source set, including generated classes,
// resources and runtime-only dependencies. No project build file is changed.
const gradleInit = `
gradle.projectsEvaluated { build ->
    def dir = new File(System.getProperty('weave.spring.module')).canonicalFile
    def target = build.rootProject.allprojects.find { it.projectDir.canonicalFile == dir }
    if (target == null) return
    def source = target.extensions.getByName('sourceSets').getByName('main')
    build.rootProject.tasks.register('weaveSpringClasspath') { task ->
        task.dependsOn(target.tasks.named(source.classesTaskName), source.runtimeClasspath)
        task.doLast {
            new File(System.getProperty('weave.spring.output')).setText(source.runtimeClasspath.asPath, 'UTF-8')
        }
    }
}
`;

function within(base, file) {
  const rel = path.relative(base, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function projectPath(root, file) {
  const result = workspaceFile(root, file);
  assertNotProtected(result, { projectRoot: root });
  return result;
}

// Resolve relative options against the workspace, not the reactor or the
// application's working directory. A new repository is created by Maven.
function buildPath(root, input, label, repository = false) {
  const file = input.startsWith('~/') ? path.join(os.homedir(), input.slice(2)) : input;
  const target = path.resolve(root, file);
  try {
    assertNotProtected(target, { projectRoot: root });
    let parent = target;
    while (repository && !fs.lstatSync(parent, { throwIfNoEntry: false })) {
      if (path.dirname(parent) === parent) throw new Error();
      parent = path.dirname(parent);
    }
    const existing = fs.realpathSync(parent);
    const resolved = path.join(existing, path.relative(parent, target));
    if ((!path.isAbsolute(file) && !within(root, resolved)) || resolved.split(path.sep).includes('.pi')) throw new Error();
    assertNotProtected(resolved, { projectRoot: root });
    if (repository && !fs.statSync(existing).isDirectory()) throw new Error();
    return resolved;
  } catch {
    throw new Error(label + '路径不可用，请检查位置和访问权限');
  }
}

function mavenOptions(root, config) {
  const args = [];
  if (config.mavenSettings) {
    const settings = buildPath(root, config.mavenSettings, 'Maven 设置文件');
    if (!fs.statSync(settings).isFile()) throw new Error('请选择 Maven 设置 XML 文件');
    // Maven owns settings parsing, including servers and credentials.
    args.push('-s', settings);
  }
  if (config.mavenRepository) {
    args.push('-Dmaven.repo.local=' + buildPath(root, config.mavenRepository, 'Maven 本地仓库', true));
  }
  if (config.mavenOffline) args.push('-o');
  return args;
}

function buildExecutable(root, cwd, override, maven) {
  const name = maven ? 'mvn' : 'gradle';
  const extension = windows ? maven ? '.cmd' : '.bat' : '';
  if (!override || override === name + 'w') {
    const wrapper = path.join(cwd, name + 'w' + extension);
    if (fs.lstatSync(wrapper, { throwIfNoEntry: false })) {
      const file = projectPath(root, wrapper);
      if (!within(cwd, file) || !fs.statSync(file).isFile()) throw new Error('构建脚本不在构建根目录内');
      return file;
    }
    if (override) throw new Error('构建根目录没有 ' + path.basename(wrapper) + '，请检查 Wrapper 或切换构建工具');
  } else if (override !== name) {
    if (!path.isAbsolute(override) && !override.startsWith('~/')) return override;
    let file = buildPath(root, override, '构建工具');
    if (fs.statSync(file).isDirectory()) file = buildPath(root, path.join(file, 'bin', name + extension), '构建工具');
    if (!fs.statSync(file).isFile()) throw new Error('请选择构建工具可执行文件或安装目录');
    return file;
  }
  // Finder does not load SDKMAN's shell init. Preserve PATH precedence.
  if (!windows) {
    const home = maven ? process.env.MAVEN_HOME || process.env.M2_HOME : process.env.GRADLE_HOME;
    const dirs = [...(process.env.PATH || '').split(path.delimiter), home ? path.join(home, 'bin') : '',
      '/opt/homebrew/bin', '/usr/local/bin',
      path.join(process.env.SDKMAN_DIR || path.join(os.homedir(), '.sdkman'), 'candidates', maven ? 'maven' : 'gradle', 'current', 'bin')];
    for (const dir of dirs) {
      if (!path.isAbsolute(dir)) continue;
      const file = path.join(dir, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* Keep searching. */ }
    }
  }
  return name;
}

function command(executable, args) {
  if (windows && (/\.(?:bat|cmd)$/i.test(executable) || /^(?:mvn|gradle)$/i.test(executable))) {
    // Batch wrappers require cmd.exe. Never pass application arguments or
    // cmd expansion / shell operators through that boundary.
    if ([executable, ...args].some(value => /[&|<>^%!()"\r\n]/.test(value))) {
      throw new Error('Windows 构建命令含特殊字符，请检查构建工具和项目路径');
    }
    return [process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/c', 'call', executable, ...args]];
  }
  if (!windows && path.isAbsolute(executable) && /^(?:mvnw|gradlew)$/.test(path.basename(executable))) {
    try { fs.accessSync(executable, fs.constants.X_OK); }
    catch { return ['/bin/sh', [executable, ...args]]; }
  }
  return [executable, args];
}

async function build({ root, config, spawn, log, signal }, tmp) {
  const cwd = projectPath(root, config.buildRoot || '.');
  const descriptor = projectPath(root, config.entry);
  const moduleDir = path.dirname(descriptor);
  const maven = path.basename(descriptor) === 'pom.xml';
  if (!within(cwd, moduleDir) || !fs.statSync(descriptor).isFile() ||
      (!maven && !/^build\.gradle(?:\.kts)?$/.test(path.basename(descriptor)))) {
    throw new Error('请选择构建根目录内的 Maven 或 Gradle 模块');
  }
  const file = path.join(tmp, 'classpath');
  let args;
  if (maven) {
    projectPath(root, path.join(cwd, 'pom.xml'));
    const rel = path.relative(cwd, moduleDir).split(path.sep).join('/');
    if (/^[!+-]|[,:\r\n]/.test(rel)) throw new Error('请检查 Maven 模块路径');
    // -am builds required sibling modules from source. Run serially: the
    // selected leaf runs last and replaces the upstream classpath file.
    args = ['-B', '-ntp', '-T', '1', ...mavenOptions(root, config), ...(rel ? ['-pl', rel, '-am'] : ['-N']),
      ...(config.mavenProfiles ? ['-P', config.mavenProfiles] : []),
      'compile', dependencyGoal, '-DincludeScope=runtime', '-Dmdep.outputFile=' + file];
  } else {
    const init = path.join(tmp, 'weave.gradle');
    fs.writeFileSync(init, gradleInit);
    args = ['--console=plain', '--no-configuration-cache', '--init-script', init,
      '-Dweave.spring.module=' + moduleDir, '-Dweave.spring.output=' + file, ':weaveSpringClasspath'];
  }
  const tool = buildExecutable(root, cwd, config.buildTool, maven);
  const [exe, argv] = command(tool, args);
  const env = { JASYPT_ENCRYPTOR_PASSWORD: undefined };
  if (config.runtime && path.isAbsolute(config.runtime) && /[\\/]bin[\\/]java(?:\.exe)?$/i.test(config.runtime)) {
    const home = path.dirname(path.dirname(fs.realpathSync(config.runtime)));
    if (home !== '/usr') env.JAVA_HOME = home;
  }
  const name = maven ? 'Maven' : 'Gradle';
  log('正在编译 ' + config.entry + ' · ' + name + '\n');
  signal?.throwIfAborted();
  const child = spawn(exe, argv, { cwd, ephemeral: true, env });
  const [code] = await once(child, 'close');
  signal?.throwIfAborted();
  if (code !== 0) throw new Error(name + ' 编译或解析运行依赖失败，请检查上方构建日志。');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 4 * 1024 * 1024) throw new Error(name + ' 没有生成有效的运行类路径');
  const entries = fs.readFileSync(file, 'utf8').trim().split(path.delimiter).filter(Boolean);
  if (maven) entries.unshift(projectPath(root, path.join(moduleDir, 'target/classes')));
  if (!entries.length || entries.some(entry => !path.isAbsolute(entry) || /[\0\r\n]/.test(entry))) {
    throw new Error('请检查构建工具返回的运行类路径');
  }
  const classpath = [...new Set(entries)];
  const roots = new Set();
  for (const entry of classpath) {
    if (!within(root, entry)) continue;
    const base = entry.replace(/[\\/](?:target[\\/]classes|build[\\/]classes[\\/][^\\/]+[\\/]main)$/, '');
    if (base === entry) continue;
    const source = path.join(base, 'src/main/java');
    if (fs.existsSync(source)) roots.add(projectPath(root, source));
  }
  return { classpath, sourceRoots: [...roots] };
}

async function prepareSpringBuild(context) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-spring-'));
  try { return await build(context, tmp); }
  finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 2 }); }
}

module.exports = { prepareSpringBuild };
