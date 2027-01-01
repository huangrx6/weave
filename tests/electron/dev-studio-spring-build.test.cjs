require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { prepareSpringBuild } = require('../../electron/main/domains/dev-studio/spring-build.cjs');
const { prepareSpringLaunch } = require('../../electron/main/domains/dev-studio/spring-launch.cjs');
const { normalizeConfig } = require('../../electron/main/domains/dev-studio/configs.cjs');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave build ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'backend');
  function file(relative) {
    const value = path.join(project, relative);
    fs.mkdirSync(path.dirname(value), { recursive: true });
    fs.writeFileSync(value, '', { mode: 0o700 });
    return value;
  }
  const context = {
    root, signal: new AbortController().signal, log() {},
    config: { kind: 'spring-boot', entry: 'backend/admin/pom.xml', buildRoot: 'backend', dir: '.',
      vmArgs: ['-Xmx1g'], args: ['--debug'], profiles: 'local', env: ['APP_NAME=demo'], jasyptSecretName: 'TEST_KEY' },
  };
  function finish(code = 0) {
    const child = new EventEmitter();
    process.nextTick(() => child.emit('close', code));
    return child;
  }
  return { project, context, file, finish };
}

test('Spring Boot 只编译 Maven 指定模块及依赖，构建与应用的参数和目录分开', async t => {
  const { project, context, file, finish } = fixture(t);
  file('pom.xml');
  file('admin/pom.xml');
  const wrapper = file(process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw');
  for (const sub of ['admin', 'lib']) {
    file(sub + '/src/main/java/demo/Main.java');
    file(sub + '/target/classes/demo/Main.class');
  }
  const classes = path.join(project, 'lib/target/classes');
  const runtime = file('external/runtime.jar');
  const runtimeJava = file('jdk/bin/java');
  Object.assign(context.config, { mavenProfiles: 'dev,qa', runtime: runtimeJava });
  let output;
  context.spawn = (exe, args, options) => {
    assert.ok([exe, ...args].includes(wrapper));
    assert.equal(options.cwd, project);
    assert.equal(options.ephemeral, true);
    assert.equal(options.env.JAVA_HOME, path.join(project, 'jdk'));
    assert.equal(options.env.JASYPT_ENCRYPTOR_PASSWORD, undefined);
    assert.equal(options.env.APP_NAME, undefined);
    assert.deepEqual(args.slice(args.indexOf('-pl'), args.indexOf('compile') + 1),
      ['-pl', 'admin', '-am', '-P', 'dev,qa', 'compile']);
    assert.ok(args.includes('-DincludeScope=runtime'));
    for (const arg of ['package', 'install', 'spring-boot:run', '--debug', 'local', 'TEST_KEY', '-Xmx1g']) {
      assert.ok(!args.includes(arg));
    }
    output = args.find(arg => arg.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
    fs.writeFileSync(output, [classes, runtime, classes].join(path.delimiter));
    return finish();
  };
  const result = await prepareSpringBuild(context);
  assert.deepEqual(result.classpath, [path.join(project, 'admin/target/classes'), classes, runtime]);
  assert.deepEqual(result.sourceRoots, ['admin', 'lib'].map(name => path.join(project, name, 'src/main/java')));
  assert.ok(!fs.existsSync(path.dirname(output)));
});

test('每次启动按服务选择 Maven 安装目录、设置、本地仓库和离线模式，应用不接收构建选项', async t => {
  const { context, file, finish, project } = fixture(t);
  file('pom.xml');
  file('admin/pom.xml');
  file('admin/target/classes/demo/App.class');
  const wrapper = file(process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw');
  const tool = file(process.platform === 'win32' ? 'apache maven/bin/mvn.cmd' : 'apache maven/bin/mvn');
  const settings = file('../config/team settings.xml');
  fs.writeFileSync(settings, '<settings><servers><server><password>fixture-only</password></server></servers></settings>');
  const base = { id: 'admin', name: 'Admin', kind: 'spring-boot', entry: 'backend/admin/pom.xml',
    mainClass: 'demo.App', buildRoot: 'backend', dir: 'backend/admin', args: [] };
  const repository = 'cache path/new repository';
  const config = normalizeConfig({ ...base, buildTool: path.join(project, 'apache maven'),
    mavenSettings: 'config/team settings.xml', mavenRepository: repository, mavenOffline: true, mavenProfiles: 'local' });
  assert.deepEqual(normalizeConfig(JSON.parse(JSON.stringify(config))), config);
  const builds = [];
  context.spawn = (exe, args, options) => {
    assert.equal(options.cwd, project);
    const output = args.find(arg => arg.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
    fs.writeFileSync(output, '');
    builds.push([exe, ...args]);
    return finish();
  };
  const launch = await prepareSpringLaunch({ ...context, config });
  t.after(launch.dispose);
  assert.equal(builds[0].includes(tool), true);
  assert.equal(builds[0].includes(wrapper), false);
  assert.equal(builds[0][builds[0].indexOf('-s') + 1], settings);
  assert.ok(builds[0].includes('-Dmaven.repo.local=' + path.join(context.root, repository)));
  assert.ok(builds[0].includes('-o'));
  assert.ok(!fs.existsSync(path.join(context.root, repository)), '工作台不创建仓库目录');
  assert.doesNotMatch(JSON.stringify([config, builds, launch]), /fixture-only/);
  assert.deepEqual(launch.args, ['-classpath', path.join(project, 'admin/target/classes'), 'demo.App']);
  const reset = normalizeConfig({ ...config, mavenSettings: '', mavenRepository: '', mavenOffline: false,
    mavenProfiles: '', buildTool: 'mvnw' });
  await prepareSpringBuild({ ...context, config: reset });
  assert.ok(builds[1].includes(wrapper));
  assert.ok(!builds[1].some(arg => ['-o', '-s', '-P'].includes(arg) || arg.startsWith('-Dmaven.repo.local=')));
  await prepareSpringBuild({ ...context, config: { ...reset, buildTool: 'mvn' } });
  assert.ok(!builds[2].includes(wrapper), '系统 Maven 不应调用项目 Wrapper');
});

test('Maven 路径与开关在配置阶段校验，运行时检查真实文件和越界的软链接', async t => {
  const { context, file, project } = fixture(t);
  file('pom.xml');
  file('admin/pom.xml');
  const settings = file('custom.xml');
  const base = { ...context.config, id: 'admin', name: 'Admin', mainClass: 'demo.App' };
  for (const patch of [
    { mavenSettings: 'bad.txt' }, { mavenSettings: '../settings.xml' }, { mavenSettings: 'bad\nsettings.xml' },
    { mavenRepository: 'https://example.org/repo' }, { mavenRepository: '.pi/private' }, { mavenOffline: 'false' },
    { entry: 'backend/build.gradle', mavenSettings: settings }, { entry: 'backend/build.gradle.kts', mavenOffline: true },
  ]) assert.throws(() => normalizeConfig({ ...base, ...patch }), /Maven/);
  context.spawn = () => assert.fail('非法选择不得启动构建');
  for (const [patch, error] of [
    [{ buildTool: 'mvnw' }, /Wrapper/], [{ buildTool: project }, /构建工具/],
    [{ mavenSettings: 'backend/missing.xml' }, /设置文件/], [{ mavenRepository: settings }, /本地仓库/],
  ]) {
    await assert.rejects(prepareSpringBuild({ ...context, config: normalizeConfig({ ...base, ...patch }) }), error);
  }
  if (process.platform === 'win32') return;
  fs.symlinkSync(path.dirname(context.root), path.join(context.root, 'external'));
  await assert.rejects(prepareSpringBuild({ ...context, config: { ...base, mavenRepository: 'external/new-repo' } }), /本地仓库/);
});

test('Spring Boot 通过 Gradle 临时脚本获取选定模块的运行类路径，保留资源路径', async t => {
  const { project, context, file, finish } = fixture(t);
  file('settings.gradle.kts');
  file('web/build.gradle.kts');
  const wrapper = file(process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  const source = path.dirname(file('web/src/main/java/App.java'));
  const classes = path.dirname(file('web/build/classes/java/main/App.class'));
  const resources = path.dirname(file('web/build/resources/main/application.yml'));
  context.config.entry = 'backend/web/build.gradle.kts';
  let script;
  context.spawn = (exe, args, options) => {
    assert.ok([exe, ...args].includes(wrapper));
    assert.equal(options.cwd, project);
    script = args[args.indexOf('--init-script') + 1];
    assert.match(fs.readFileSync(script, 'utf8'), /source\.runtimeClasspath\.asPath/);
    assert.ok(args.includes('-Dweave.spring.module=' + path.join(project, 'web')));
    assert.equal(args.at(-1), ':weaveSpringClasspath');
    const output = args.find(arg => arg.startsWith('-Dweave.spring.output=')).slice('-Dweave.spring.output='.length);
    fs.writeFileSync(output, [classes, resources].join(path.delimiter));
    return finish();
  };
  assert.deepEqual(await prepareSpringBuild(context), { classpath: [classes, resources], sourceRoots: [source] });
  assert.ok(!fs.existsSync(path.dirname(script)));
});

test('Spring Boot 构建失败、缺失类路径和中途取消均不复用旧产物，清理临时目录', async t => {
  const { context, file, finish } = fixture(t);
  file('pom.xml');
  file('target/classes/Old.class');
  const override = file('tools/build.exe');
  Object.assign(context.config, { entry: 'backend/pom.xml', buildTool: override });
  const controller = new AbortController();
  context.signal = controller.signal;
  for (const [mode, pattern] of [['failed', /编译/], ['missing', /类路径/], ['cancelled', /abort/i]]) {
    let output;
    context.spawn = (exe, args) => {
      assert.equal(exe, override);
      assert.ok(args.includes('-N'));
      assert.ok(!args.includes('-pl'));
      output = args.find(arg => arg.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
      if (mode !== 'missing') fs.writeFileSync(output, '');
      if (mode === 'cancelled') controller.abort();
      return finish(mode === 'failed' ? 1 : 0);
    };
    await assert.rejects(prepareSpringBuild(context), pattern);
    assert.ok(!fs.existsSync(path.dirname(output)));
  }
});

test('Spring Boot 拒绝构建根外的模块和越界的 Maven Wrapper', async t => {
  const { project, context, file } = fixture(t);
  file('pom.xml');
  file('admin/pom.xml');
  file('../elsewhere/pom.xml');
  context.spawn = () => assert.fail('不能启动构建');
  context.config.entry = 'elsewhere/pom.xml';
  await assert.rejects(prepareSpringBuild(context), /构建根目录/);
  if (process.platform === 'win32') return;
  context.config.entry = 'backend/admin/pom.xml';
  fs.symlinkSync(file('../elsewhere/fake'), path.join(project, 'mvnw'));
  await assert.rejects(prepareSpringBuild(context), /构建根目录/);
});
