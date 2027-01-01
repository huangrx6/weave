require('./helpers/isolated-studio-data.cjs');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { once, EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { worktreesDirectory } = require('../../electron/main/core/studio-paths.cjs');
const { createRuntime } = require('../../electron/main/domains/dev-studio/runtime.cjs');
const { settingsKey, normalizeConfig, resolveLaunch } = require('../../electron/main/domains/dev-studio/configs.cjs');
const { createOutput } = require('../../electron/main/domains/dev-studio/output.cjs');
const studio = require('../../electron/main/domains/dev-studio/index.cjs');

after(closeStudioDatabase);

const config = { id: 'app', name: '应用', kind: 'node', args: [], entry: 'main.cjs', dir: '.', runtime: process.execPath };
const detectedId = (...parts) => 'detected:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const alive = pid => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

async function wait(read, accept) {
  const limit = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > limit) assert.fail('超时 ' + JSON.stringify(value).slice(0, 1024));
    await delay(35);
  }
}

function fixture(t, database = getStudioDatabase()) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-dev-runtime-')));
  const events = [];
  const options = { cwd, database, assertOpen() {}, changed: (...event) => events.push(event) };
  const instance = createRuntime(options);
  const state = () => instance.request({ action: 'state' });
  t.after(async () => {
    await instance.dispose();
    fs.rmSync(cwd, { force: true, recursive: true });
  });
  function write(file, text) {
    const name = path.join(cwd, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, text);
  }
  return { cwd, database, events, options, write, state, request: instance.request, dispose: instance.dispose,
    run: predicate => wait(async () => (await state()).runs[0], predicate) };
}

test('服务配置仅保存非敏感环境变量，拒绝接管入口、调试端口或启动器的选项', async t => {
  const { cwd, database, request } = fixture(t);
  const env = ['APP_MODE=web', 'APP_LABEL=a=b c', 'EMPTY='];
  const options = { ...config, env, runtimeArgs: ['--max-old-space-size=2048', '--import=tsx'] };
  await request({ action: 'save', config: options });
  for (const [kind, entry] of [['command', 'pnpm run dev'], ['electron', '.'], ['java', 'Main.java'],
    ['java-jar', 'app.jar'], ['python', 'main.py']]) {
    assert.deepEqual(normalizeConfig({ ...config, kind, entry, env }).env, env);
  }
  for (const line of ['MISSING_VALUE', 'APP_MODE=1\nX=other', 'APP_MODE=\0', 'NODE_OPTIONS=--inspect',
    '__proto__=test', 'API_KEY=example',
    'APP_TOKEN=example', 'DB_URL=https://user:example@localhost', 'QUERY=?access_key=example']) {
    await assert.rejects(request({ action: 'save', config: { ...config, env: [line] } }), error =>
      /环境变量/.test(error.message) && !error.message.includes('example'));
  }
  for (const [kind, entry, line] of [['command', 'pnpm run dev', 'BASH_ENV=path'], ['command', 'echo test', 'ENV=path'],
    ['electron', '.', 'ELECTRON_RUN_AS_NODE=1'], ['electron', '.', 'node_options=--inspect'],
    ['java', 'Main.java', 'JAVA_TOOL_OPTIONS=-jar'], ['java-jar', 'app.jar', 'CLASSPATH=lib'],
    ['python', 'main.py', 'PATH=bin']]) {
    assert.throws(() => normalizeConfig({ ...config, kind, entry, env: [line] }), /保留环境变量/);
  }
  for (const patch of [{ env: ['A=1', 'a=2'] }, { port: 8080, env: ['PORT=8080'] },
    { port: 8080, env: ['server_port=9000'] }, { kind: 'group', members: ['web'], env },
    { kind: 'browser', entry: 'http://localhost:3000', runtime: undefined, env }, { kind: 'java-attach', port: 5005, env },
    { kind: 'java', entry: 'Main.java', vmArgs: ['-agentlib:jdwp=reserved'] },
    { runtimeArgs: 'not-an-array' }, { runtimeArgs: ['--inspect=0'] }, { runtimeArgs: ['--eval=1'] },
    { runtimeArgs: ['--import'] }, { runtimeArgs: ['--require=https://user:example@localhost'] },
    { kind: 'python', entry: 'main.py', runtimeArgs: ['-c'] }, { kind: 'python', entry: 'main.py', runtimeArgs: ['-mfoo'] }]) {
    await assert.rejects(request({ action: 'save', config: { ...config, ...patch } }));
  }
  assert.deepEqual(database.getSetting(settingsKey(cwd)).configs, [options]);
});

test('按启动器区分保留变量，重新打开和保存断点时保留已有 Spring 配置和组合引用', async t => {
  const service = {
    id: 'api', name: '后端', kind: 'spring-boot', entry: 'pom.xml', dir: '.', buildRoot: '.', mainClass: 'app.Api',
    args: [], vmArgs: [], env: ['ENV=test', 'NODE_OPTIONS=--enable-source-maps', 'ELECTRON_LABEL=sample'],
  };
  const group = { id: 'stack', name: '联调', kind: 'group', members: [service.id], args: [], entry: '', dir: '.' };
  let saved = { configs: [service, group], points: [] };
  const { write, state, request } = fixture(t, {
    getSetting: () => saved,
    setSetting: (_, next) => { saved = next; },
  });
  assert.deepEqual((await state()).configs, [service, group]);
  write('Api.java', 'class Api {}');
  const points = [{ path: 'Api.java', line: 1 }];
  await request({ action: 'points', points });
  assert.deepEqual(saved, { configs: [service, group], points });
  await request({ action: 'save', config: group });
  assert.deepEqual(saved.configs, [group, service]);
});

test('只读探测入口、按需刷新、配置与断点按项目持久化，重开不执行命令', async t => {
  const { write, cwd, database, request, state, options, dispose } = fixture(t);
  write('package.json', JSON.stringify({ scripts: { dev: 'node main.cjs', leak: 'echo API_KEY=example', 'run;echo': 'exit' } }));
  write('Makefile', 'build:\n\techo hello');
  write('main.cjs', "require('node:fs').writeFileSync('executed','yes');");
  write('service/main.py', 'print(1)');
  write('service/pom.xml', '<artifactId>spring-boot-starter</artifactId>');
  write('service/src/main/java/demo/HttpService.java', [
    'package demo;', '@SpringBootApplication class HttpService { public static void main(String[] args) {} }',
  ].join('\n'));
  write('node_modules/library/app.py', 'print(1)');
  let snapshot = await state();
  assert.deepEqual(snapshot.runs, []);
  assert.equal(snapshot.resources.languageActive, false);
  assert.equal(snapshot.configs.find(item => item.entry === 'npm run dev').script, 'node main.cjs');
  assert.ok(snapshot.configs.some(item => item.entry === 'make build'));
  assert.ok(snapshot.configs.some(item => item.dir === 'service' && item.kind === 'spring-boot' && item.mainClass === 'demo.HttpService'));
  assert.ok(snapshot.configs.some(item => item.entry === 'service/main.py'));
  assert.doesNotMatch(JSON.stringify(snapshot), /example|run;echo|node_modules/);
  write('Main.java', 'class Main {}');
  assert.equal((await state()).configs.some(item => item.kind === 'java'), false);
  assert.ok((await request({ action: 'state', refresh: true })).configs.some(item => item.kind === 'java'));
  await request({ action: 'save', config: { ...config, source: 'spoofed', secret: 'bad' } });
  const point = { path: 'main.cjs', line: 1 };
  await request({ action: 'points', points: [point, point] });
  assert.deepEqual(database.getSetting(settingsKey(cwd)), { configs: [config], points: [point] });
  assert.deepEqual((await fixture(t).state()).configs, []);
  await dispose();
  const reopened = createRuntime(options);
  t.after(reopened.dispose);
  snapshot = await reopened.request({ action: 'state' });
  assert.deepEqual(snapshot.configs[0], config);
  assert.deepEqual(snapshot.points, [point]);
  assert.ok(!fs.existsSync(path.join(cwd, 'executed')));
  await reopened.request({ action: 'remove', id: config.id });
  assert.deepEqual(database.getSetting(settingsKey(cwd)).configs, []);
});

test('Maven 聚合项目不误报父级入口，JAR 配置校验运行参数和密钥引用', async t => {
  const { write, state, request } = fixture(t);
  write('service/pom.xml', '<project><packaging>pom</packaging><modules><module>admin</module></modules><artifactId>spring-boot-dependencies</artifactId></project>');
  write('service/admin/pom.xml', '<project><artifactId>spring-boot-maven-plugin</artifactId></project>');
  write('service/admin/target/invalid.jar', 'not a JAR');
  const detected = (await state()).configs;
  assert.deepEqual(detected, [], '插件本身不是可启动的服务');
  const jar = { ...config, kind: 'java-jar', dir: 'service', entry: 'service/admin/target/app.jar' };
  for (const option of ['-jar', '--module=other', '-m', '-cp', 'Main', '@more', '-Dfoo=bar\n-Xmx2g', '-Djasypt.encryptor.password=example', '-Ddb.password=example']) {
    await assert.rejects(request({ action: 'save', config: { ...jar, vmArgs: [option] } }));
  }
  for (const patch of [{ jasyptSecretName: 'not a name' }, { entry: 'app.java' }, { entry: '../outside.jar' },
    { vmArgs: 'invalid' }, { vmArgs: Array(129).fill('-ea') }, { args: ['--jasypt.encryptor.password=example'] }]) {
    await assert.rejects(request({ action: 'save', config: { ...jar, ...patch } }));
  }
  await assert.rejects(request({ action: 'start', config: jar, debug: true }), /不支持调试/);
});

test('Maven 聚合根、源代码入口与本机配置互相独立，切换旧的单模块启动目标不会运行 Shell', async t => {
  const { write, cwd, state, request, database } = fixture(t);
  write('backend/pom.xml', '<project><packaging>pom</packaging><modules><module>admin</module><module>common</module></modules></project>');
  write('backend/common/pom.xml', '<project><artifactId>spring-boot-dependencies</artifactId></project>');
  write('backend/common/src/main/java/lib/Utils.java', '// SpringApplication.run()\npublic class Utils { public static void main(String[] args) {} }');
  write('backend/admin/pom.xml', '<project><artifactId>spring-boot-maven-plugin</artifactId><!-- <mainClass>fake.App</mainClass> --></project>');
  write('backend/admin/src/main/java/org/sample/ServerApplication.java',
    'package org.sample; public class ServerApplication { public static void main(final String... args) { SpringApplication.run(ServerApplication.class, args); }}');
  write('backend/admin/src/test/java/org/sample/Test.java', '@SpringBootApplication class Test {public static void main(String[] args) {}}');
  const snapshot = await state();
  const [target] = snapshot.configs;
  assert.equal(snapshot.configs.length, 1);
  assert.equal(target.kind, 'spring-boot');
  assert.equal(target.buildRoot, 'backend');
  assert.equal(target.dir, 'backend');
  assert.equal(target.mainClass, 'org.sample.ServerApplication');
  assert.equal(target.entry, 'backend/admin/pom.xml');
  assert.equal(target.name, 'backend/admin · Spring Boot');
  assert.equal(target.legacyId, detectedId('backend/admin', 'command', 'mvn spring-boot:run'));
  assert.equal((await request({ action: 'state', refresh: true })).configs[0].id, target.id);
  assert.deepEqual(snapshot.runs, []);
  assert.ok(!fs.existsSync(path.join(cwd, 'backend/admin/target')));
  const manual = { ...target, id: 'my-service', dir: 'backend/admin', runtime: 'java', buildTool: 'mvn',
    env: ['APP_MODE=dev', 'JAVA_FEATURE=a=b c'], profiles: 'test, local', mavenProfiles: 'dev', port: 8081,
    args: ['--spring.servlet.multipart.location=/tmp'], vmArgs: ['-Dapp.label=Order Service'], jasyptSecretName: 'APP_KEY' };
  await request({ action: 'save', config: manual });
  const saved = database.getSetting(settingsKey(cwd)).configs[0];
  assert.equal(saved.profiles, 'test,local');
  assert.equal(saved.legacyId, undefined);
  assert.equal(saved.source, undefined);
  assert.deepEqual(saved.env, manual.env);
  assert.equal(saved.jasyptSecretName, 'APP_KEY');
  assert.deepEqual(resolveLaunch(cwd, saved), { cwd: path.join(cwd, 'backend/admin'), file: path.join(cwd, manual.entry) });
});

test('旧组合仅在预览中解析唯一的 Spring 入口，启动沿用已预览的 ID，不改写保存值', async t => {
  const legacy = detectedId('.', 'command', 'gradle bootRun');
  const group = { id: 'all', name: '组合', kind: 'group', members: [config.id, legacy] };
  let saved = { configs: [group, config], points: [] };
  const { write, state, request } = fixture(t, {
    getSetting: () => saved, setSetting: (_, value) => { saved = value; },
  });
  const build = name => 'plugins { id "org.springframework.boot" }\nspringBoot { mainClass = "' + name + '" }';
  write('build.gradle', build('app.Service'));
  const [preview, , target] = (await state()).configs;
  assert.equal(target.legacyId, legacy);
  assert.deepEqual(preview.members, [config.id, target.id]);
  assert.deepEqual(saved.configs[0].members, [config.id, legacy]);
  // The first member has no script, so the reserved Spring target never builds.
  const started = await request({ action: 'start', config: preview });
  assert.deepEqual(started.runs.map(run => run.configId), preview.members);
  assert.deepEqual(started.configs[0].members, preview.members);
  await request({ action: 'save', config });
  assert.deepEqual(saved.configs.find(item => item.id === group.id).members, [config.id, legacy]);
  write('build.gradle', build('app.Replacement'));
  const changed = await request({ action: 'state', refresh: true });
  assert.notEqual(changed.configs.find(item => item.kind === 'group').members[1], target.id);
  await assert.rejects(request({ action: 'start', config: preview }), /无效目标/);
  await assert.rejects(request({ action: 'start', config: group }), /无效目标/);
});

test('旧组合目标冲突、重复或失效时禁止自动替换或启动', async t => {
  const legacy = detectedId('.', 'command', 'gradle bootRun');
  const current = detectedId('.', 'spring-boot', 'build.gradle', 'app.Service');
  const group = { id: 'all', name: '组合', kind: 'group', members: [legacy] };
  const duplicate = { ...group, id: 'twice', members: [legacy, current] };
  const { write, state, request } = fixture(t, {
    getSetting: () => ({ configs: [group, duplicate] }), setSetting: () => assert.fail('不得修改已保存的组合'),
  });
  write('build.gradle', 'plugins { id "org.springframework.boot" }\nspringBoot { mainClass = "app.Service" }');
  const one = await state();
  assert.deepEqual(one.configs[0].members, [current]);
  assert.deepEqual(one.configs[1].members, duplicate.members);
  await assert.rejects(request({ action: 'start', config: one.configs[1] }), /无效目标/);
  write('build.gradle.kts', 'plugins { id("org.springframework.boot") }\nspringBoot { mainClass.set("app.Other") }');
  const both = await request({ action: 'state', refresh: true });
  assert.equal(both.configs.length, 4);
  assert.ok(both.configs.every(item => !item.legacyId));
  assert.deepEqual(both.configs[0].members, [legacy]);
  await assert.rejects(request({ action: 'start', config: both.configs[0] }), /无效目标/);
  write('build.gradle', '');
  write('build.gradle.kts', '');
  const removed = await request({ action: 'state', refresh: true });
  assert.deepEqual(removed.configs[0].members, [legacy]);
  await assert.rejects(request({ action: 'start', config: removed.configs[0] }), /无效目标/);
  assert.deepEqual(removed.runs, []);
});

test('嵌套 Maven 子模块使用聚合目录，忽略指向项目外或经过软链接的模块声明', async t => {
  const { write, cwd, state } = fixture(t);
  write('workspace/reactor/pom.xml', '<packaging>pom</packaging><modules><module>apps/web</module><module>../other</module><module>apps/link</module></modules>');
  write('workspace/reactor/apps/web/pom.xml', '<artifactId>spring-boot-maven-plugin</artifactId><start-class>app.WebApplication</start-class>');
  if (process.platform !== 'win32') fs.symlinkSync('web', path.join(cwd, 'workspace/reactor/apps/link'));
  const { configs } = await state();
  assert.deepEqual(configs.map(item => [item.kind, item.entry, item.buildRoot, item.mainClass]), [
    ['spring-boot', 'workspace/reactor/apps/web/pom.xml', 'workspace/reactor', 'app.WebApplication'],
  ]);
});

test('识别 Gradle 多主类和没有 Spring 插件的源文件，忽略注释、单文件重复入口和源目录软链接', async t => {
  const { write, cwd, state } = fixture(t);
  write('settings.gradle.kts', 'include(":apps:web")');
  write('apps/web/build.gradle.kts', 'plugins { id("org.springframework.boot") }\nspringBoot { mainClass.set("web.Primary") }');
  write('apps/web/src/main/java/web/Secondary.java', 'package web;\n@SpringBootApplication public class Secondary {public static void main(String[] args) {}}');
  write('apps/web/src/main/java/web/Dummy.java', 'package web; /* @SpringBootApplication */ class Dummy { public static void main(String[] args) { String s = "SpringApplication.run("; }}');
  write('apps/common/build.gradle', 'plugins { id "org.springframework.boot" }');
  write('apps/common/src/main/java/common/Library.java', 'package common;\n@SpringBootApplication class Library {}');
  write('build.gradle.kts', 'plugins { java }');
  write('src/main/java/tool/ToolApplication.java', 'package tool;\n@SpringBootApplication class ToolApplication {public static void main(String[] args) {}}');
  if (process.platform !== 'win32') {
    write('apps/link/build.gradle', '');
    fs.symlinkSync(path.join(cwd, 'src'), path.join(cwd, 'apps/link/src'));
  }
  const { configs } = await state();
  assert.equal(configs.some(item => item.kind === 'java'), false);
  const web = configs.filter(item => item.dir === '.' && item.entry === 'apps/web/build.gradle.kts');
  assert.deepEqual(web.map(item => item.mainClass), ['web.Primary', 'web.Secondary']);
  assert.ok(web.every(item => item.buildRoot === '.' && !item.legacyId));
  assert.notEqual(web[0].id, web[1].id);
  assert.equal(configs.length, 3);
  assert.equal(configs.find(item => item.entry === 'build.gradle.kts').mainClass, 'tool.ToolApplication');
  assert.equal(resolveLaunch(cwd, web[1]).file, path.join(cwd, 'apps/web/build.gradle.kts'));
});

test('Spring Boot 限制构建路径、调试选项、敏感配置和重复设置', async t => {
  const { write, cwd } = fixture(t);
  const base = { id: 'spring', kind: 'spring-boot', entry: 'server/child/pom.xml', name: '服务', args: [], dir: '.', mainClass: 'org.example.Server' };
  assert.deepEqual(normalizeConfig(base), { ...base, buildRoot: 'server/child', vmArgs: [], env: [] });
  for (const patch of [
    { mainClass: '-cp' }, { mainClass: 'A..B' }, { mainClass: 'org.example.Server --help' }, { mainClass: '' },
    { entry: '../pom.xml' }, { entry: 'src/App.java' }, { buildRoot: 'server/other' }, { buildRoot: '..' },
    { entry: 'bad,module/pom.xml', buildRoot: '.' }, { runtime: 'java -foo' }, { buildTool: './mvnw' },
    { profiles: 'test,,dev' }, { mavenProfiles: '-X' }, { entry: 'build.gradle', mavenProfiles: 'dev' },
    { profiles: 'test', vmArgs: ['-Dspring.profiles.active=dev'] }, { port: 8080, args: ['--server.port=8070'] },
    { profiles: 'test', env: ['SPRING_PROFILES_ACTIVE=dev'] }, { port: 8080, env: ['SERVER_PORT=8090'] },
    { vmArgs: ['-agentlib:jdwp=transport=dt_socket'] }, { vmArgs: ['-Xrunjdwp:server=y'] }, { vmArgs: ['-jar'] },
    { vmArgs: ['-Djasypt.encryptor.password=demo'] }, { args: ['--jasypt.encryptor.password=demo'] },
    { env: ['DB_PASSWORD=demo'] }, { env: ['JASYPT_ENCRYPTOR_PASSWORD=demo'] }, { env: ['PATH=/bin'] },
    { env: ['JAVA_TOOL_OPTIONS=-jar'] }, { env: ['A=a', 'a=b'] }, { env: ['A=1\nB=2'] }, { env: ['BAD'] },
    { env: ['BASE_URL=https://user:pass@service.test'] }, { env: ['A=secret=demo'] },
    { env: { KEY: 'value' } }, { env: Array(129).fill('X=1') }, { env: ['X=' + 'a'.repeat(4096)] },
  ]) assert.throws(() => normalizeConfig({ ...base, ...patch }), undefined, JSON.stringify(patch).slice(0, 100));
  write(base.entry, '<project/>');
  const config = normalizeConfig({ ...base, buildRoot: 'server' });
  assert.throws(() => resolveLaunch(cwd, config), /聚合/);
  write('server/pom.xml', '<project/>');
  assert.equal(resolveLaunch(cwd, config).file, path.join(cwd, base.entry));
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(cwd, 'server/child'), path.join(cwd, 'server/link'));
    assert.throws(() => resolveLaunch(cwd, { ...config, entry: 'server/link/pom.xml' }), /模块路径/);
  }
});

test('源码启动优先于同模块 JAR，JAR 的 JVM 参数、应用参数、目录与口令相互独立', async t => {
  if (spawnSync('javac', ['-version']).status !== 0 || spawnSync('jar', ['--version']).status !== 0) {
    return t.skip('需要完整 JDK 11+');
  }
  const secret = randomUUID();
  let saved, reads = 0;
  const db = {
    getSetting(_key, fallback) { return saved ?? fallback; },
    setSetting(_key, data) { saved = data; },
    async readSecretValueAsync(name) { reads++; return name === 'APP_KEY' ? secret : undefined; },
  };
  const { write, cwd, state, request, run } = fixture(t, db);
  write('backend/pom.xml', '<project><packaging>pom</packaging><modules><module>admin</module></modules><artifactId>spring-boot-dependencies</artifactId></project>');
  write('backend/admin/pom.xml', '<project><artifactId>spring-boot-maven-plugin</artifactId><mainClass>App</mainClass></project>');
  write('backend/admin/target/App.java', [
    'class App {',
    '  public static void main(String[] args) throws Exception {',
    '    System.out.println(new java.io.File(".").getCanonicalFile().getName());',
    '    System.out.println(System.getProperty("app.label"));',
    '    System.out.println(String.join("|",args));',
    '    System.out.println(System.getenv("APP_MODE"));',
    '    String value = System.getenv("JASYPT_ENCRYPTOR_PASSWORD");',
    '    if (value == null || System.getProperty("jasypt.encryptor.password") != null) System.exit(2);',
    '    System.out.println(value.length() == 36 ? "vault" : "env");',
    '    System.out.print("value=" + value.substring(0, 8)); System.out.flush();',
    '    Thread.sleep(80);',
    '    System.out.println(value.substring(8));',
    '    System.err.println("err=" + value);',
    '  }',
    '}',
  ].join('\n'));
  const target = path.join(cwd, 'backend/admin/target');
  for (const cmd of [['javac', '-proc:none', 'App.java'], ['jar', '--create', '--file', 'app demo.jar', '--main-class', 'App', 'App.class'],
    ['jar', '--create', '--file', 'library.jar', 'App.class']]) {
    const result = spawnSync(cmd[0], cmd.slice(1), { cwd: target, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const snapshot = await state();
  const [maven, detected] = snapshot.configs;
  assert.equal(detected.kind, 'java-jar');
  assert.equal(detected.entry, 'backend/admin/target/app demo.jar');
  assert.equal(detected.dir, 'backend');
  assert.equal(detected.jasyptSecretName, undefined);
  assert.equal(maven.kind, 'spring-boot');
  assert.equal(maven.dir, 'backend');
  assert.equal(maven.entry, 'backend/admin/pom.xml');
  assert.equal(snapshot.configs.filter(item => item.kind === 'java-jar').length, 1);
  const jar = { ...detected, id: 'jar', vmArgs: [' -Dapp.label=test service '], args: ['--spring.profiles.active=test', 'a b'],
    env: ['APP_MODE=jar-service'], jasyptSecretName: 'APP_KEY' };
  await request({ action: 'save', config: jar });
  assert.equal(reads, 0);
  assert.equal(saved.configs[0].jasyptSecretName, 'APP_KEY');
  const original = process.env.JASYPT_ENCRYPTOR_PASSWORD;
  process.env.JASYPT_ENCRYPTOR_PASSWORD = randomUUID() + '-env';
  t.after(() => {
    if (original === undefined) delete process.env.JASYPT_ENCRYPTOR_PASSWORD;
    else process.env.JASYPT_ENCRYPTOR_PASSWORD = original;
  });
  await request({ action: 'start', config: jar });
  const finished = await run(item => {
    assert.equal(item.log.includes(secret.slice(0, 8)), false);
    return item.state === 'done' || item.state === 'failed';
  });
  assert.equal(reads, 1);
  assert.equal(finished.exitCode, 0);
  assert.match(finished.log, /backend\ntest service\n--spring.profiles.active=test\|a b/);
  assert.match(finished.log, /jar-service/);
  assert.match(finished.log, /vault\nvalue=\[REDACTED\]/);
  assert.match(finished.log, /err=\[REDACTED\]/);
  assert.equal(JSON.stringify([saved, await state()]).includes(secret), false);
  await request({ action: 'start', config: { ...jar, jasyptSecretName: 'MISSING' } });
  const failure = await run(item => item.state === 'failed');
  assert.equal(failure.pid, undefined);
  assert.match(failure.error, /密钥/);
  await request({ action: 'start', config: { ...jar, jasyptSecretName: undefined } });
  const inherited = await run(item => item.state === 'done' || item.state === 'failed');
  assert.equal(inherited.exitCode, 0);
  assert.match(inherited.log, /env\nvalue=\[REDACTED\]/);
  assert.equal(inherited.log.includes(process.env.JASYPT_ENCRYPTOR_PASSWORD), false);
  assert.equal(reads, 2);
});

test('只传输当前控制台的更新，清空和切换仍可区分', async t => {
  const { request, write, run } = fixture(t);
  write('main.cjs', "console.log('example')");
  await request({action: 'start', config});
  const first = await run(item => item.state === 'done');
  assert.match(first.log, /example/);
  const state = async params => (await request({action:'state', ...params})).runs[0];
  assert.equal((await state({outputId:''})).log, '');
  assert.equal((await state({outputId:first.id})).log, first.log);
  assert.equal((await state({outputId:first.id,knownLogVersion:first.logVersion})).log, '');
  await request({action:'clear',id:first.id});
  const empty = await state({outputId:first.id,knownLogVersion:first.logVersion});
  assert.equal(empty.log, '');
  assert.ok(empty.logVersion > first.logVersion);
});

test('拒绝无效请求、凭据、跨项目路径和失效工作树', async t => {
  const { request, cwd, state } = fixture(t);
  const outside = fixture(t);
  outside.write('main.cjs', 'console.log("outside")');
  fs.symlinkSync(outside.cwd, path.join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(request({ action: 'execute' }), /未知/);
  for (const patch of [{ dir: '../' }, { entry: '/tmp/main.cjs' }, { port: 0 }, { port: 65536 }, { args: ['--password', 'example'] },
    { kind: 'command', entry: 'TOKEN=example echo 1' }, { kind: 'group', members: [config.id] }]) {
    await assert.rejects(request({ action: 'save', config: { ...config, ...patch } }));
  }
  await assert.rejects(request({ action: 'points', points: [{ path: 'linked/main.cjs', line: 1 }] }), /outside/);
  await request({ action: 'start', config: { ...config, entry: 'linked/main.cjs' } });
  const run = (await state()).runs[0];
  assert.equal(run.state, 'failed');
  assert.equal(run.pid, undefined);
  await assert.rejects(outside.request({ action: 'stop', id: run.id }), /本工作区/);
  fs.renameSync(cwd, path.join(outside.cwd, 'old'));
  fs.mkdirSync(cwd);
  await assert.rejects(request({ action: 'start', config }), /工作树/);
});

test('子进程收发 UTF-8，参数不会进入 Shell，重复点击不会启动第二个进程', async t => {
  const { request, write, run, state, events } = fixture(t);
  write('main.cjs', "console.log(JSON.stringify(process.argv.slice(2))); process.stdin.once('data', b=>{console.log(b.toString());process.exit(0)})");
  const args = ['a b', '$(echo test)', '中文'];
  const snapshot = await request({ action: 'start', config: { ...config, args } });
  const { id } = snapshot.runs[0];
  await assert.rejects(request({ action: 'start', config }), /已在运行/);
  const started = await run(item => item.log.length > 0);
  assert.equal(started.log.trim(), JSON.stringify(args));
  assert.equal((await state()).runs.length, 1);
  await wait(() => events, value => value.some(([, summary]) => summary.running === 1));
  await request({ action: 'clear', id });
  await request({ action: 'input', id, text: '继续\n' });
  const ended = await run(item => item.state === 'done');
  assert.equal(ended.exitCode, 0);
  assert.equal(ended.log.trim(), '继续');
  await wait(() => events, value => value.some(([, summary]) => summary.running === 0));
  await request({ action: 'start', config: { ...config, kind: 'command', entry: 'echo restarted' } });
  const shell = await run(item => item.state === 'done');
  assert.match(shell.log, /restarted/);
  assert.notEqual(shell.id, id);
});

test('Shell 与 Node 独立设置环境变量，选项、含空格和等号的值不混入应用参数', async t => {
  const { request, write, run } = fixture(t);
  const original = process.env.WEAVE_APP_MODE;
  const entry = process.platform === 'win32' ? 'echo %WEAVE_APP_MODE%' : 'echo "$WEAVE_APP_MODE"';
  await request({ action: 'start', config: { ...config, kind: 'command', entry, env: ['WEAVE_APP_MODE=frontend'] } });
  assert.match((await run(item => item.state === 'done')).log, /frontend/);
  write('main.cjs', 'console.log(JSON.stringify([process.env.WEAVE_APP_MODE,process.execArgv,process.argv.slice(2)]))');
  const runtimeArgs = ['--max-old-space-size=2048', '--enable-source-maps'];
  const args = ['--label', 'test server'];
  await request({ action: 'start', config: { ...config, env: ['WEAVE_APP_MODE=backend=a b'], runtimeArgs, args } });
  assert.deepEqual(JSON.parse((await run(item => item.state === 'done')).log), ['backend=a b', runtimeArgs, args]);
  assert.equal(process.env.WEAVE_APP_MODE, original);
});

test('Python 解释器与单文件 Java 启动时分别接收运行选项、应用变量与程序参数', async t => {
  const { request, write, run } = fixture(t);
  async function launch(target, expected) {
    await request({ action: 'start', config: { id: target.kind, name: target.kind, dir: '.', args: ['order detail'],
      env: ['APP_MODE=local dev'], ...target } });
    const ended = await run(item => item.state === 'done' || item.state === 'failed');
    assert.equal(ended.state, 'done', ended.log);
    assert.ok(ended.log.includes(expected), ended.log);
  }
  await t.test('Python', async sub => {
    const runtime = process.platform === 'win32' ? 'python' : 'python3';
    if (spawnSync(runtime, ['--version']).status !== 0) return sub.skip('需要 Python 3');
    write('server.py', 'import sys,os\nprint(sys.flags.optimize,os.environ["APP_MODE"],sys.argv[1])\n');
    await launch({ kind: 'python', entry: 'server.py', runtimeArgs: ['-O'] }, '1 local dev order detail');
  });
  await t.test('Java', async sub => {
    const version = spawnSync('javac', ['-version'], { encoding: 'utf8' });
    if (version.status !== 0 || Number((version.stdout + version.stderr).match(/javac (\d+)/)?.[1]) < 11) return sub.skip('需要完整 JDK 11+');
    write('Main.java', 'class Main { public static void main(String[] args) { ' +
      'System.out.println(System.getProperty("app.label") + " " + System.getenv("APP_MODE") + " " + args[0]); } }');
    await launch({ kind: 'java', entry: 'Main.java', vmArgs: ['-Dapp.label=java option'] }, 'java option local dev order detail');
  });
});

test('缺少运行时和入口文件给出不同处理建议', async t => {
  const { cwd, write, request, run } = fixture(t);
  await request({ action: 'start', config });
  assert.match((await run(item => item.state === 'failed')).error, /入口文件/);
  write('main.cjs', 'console.log(1)');
  await request({ action: 'start', config: { ...config, runtime: path.join(cwd, 'missing-node') } });
  const missing = await run(item => item.state === 'failed');
  assert.equal(missing.kind, 'node');
  assert.match(missing.error, /missing-node.*可执行文件/);
});

test('输出限制行数和 UTF-8 字节数，并对跨数据块的凭据脱敏', () => {
  const log = createOutput();
  log.append('Authorization: Bear');
  log.append('er abcdefgh987654321\n');
  assert.doesNotMatch(log.read(), /abcdefgh/);
  log.append('ok\n'.repeat(5100));
  assert.equal(log.read().split('\n').length - 1, 5000);
  log.append(('汉'.repeat(1024) + '\n').repeat(800));
  assert.ok(Buffer.byteLength(log.read()) <= 2 * 1024 * 1024);
  log.clear();
  assert.equal(log.read(), '');
});

test('组合顺序等待端口，其他目录的冲突不会终止已有服务，整组停止可释放端口', async t => {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  const { write, request, state } = fixture(t);
  write('main.cjs', "setTimeout(()=>require('node:net').createServer().listen(+process.env.PORT,'127.0.0.1',()=>console.log('ready',process.env.APP_MODE,process.env.SERVER_PORT)),300)");
  write('web.cjs', "console.log(process.env.APP_MODE); setInterval(()=>{},1000)");
  await request({ action: 'save', config: { ...config, port, env: ['APP_MODE=api'] } });
  const web = { ...config, entry: 'web.cjs', id: 'web', env: ['APP_MODE=frontend'] };
  const group = { id: 'all', name: '组合', kind: 'group', dir: '.', members: ['app', 'web'] };
  await request({ action: 'save', config: { ...web, port } });
  await assert.rejects(request({ action: 'save', config: group }), /端口重复/);
  await assert.rejects(request({ action: 'start', config: group }), /端口重复/);
  assert.equal((await state()).runs.length, 0);
  await request({ action: 'save', config: web });
  const initial = await request({ action: 'start', config: group });
  assert.equal(initial.runs.length, 2);
  assert.equal(initial.runs[1].pid, undefined);
  assert.ok(initial.runs[0].groupId);
  assert.notEqual(initial.runs[0].groupId, group.id);
  assert.ok(initial.runs.every(run => run.groupConfigId === group.id));
  const running = await wait(state, value => value.runs.every(r => r.state === 'running' && r.log));
  assert.equal(running.runs[0].log.trim(), 'ready api ' + port);
  assert.equal(running.runs[1].log.trim(), 'frontend');
  const other = fixture(t);
  other.write('main.cjs', 'console.log("wrong")');
  await other.request({ action: 'start', config: { ...config, port } });
  const conflict = await other.run(item => item.state === 'failed');
  assert.match(conflict.error, /占用/);
  assert.equal(conflict.pid, undefined);
  assert.ok(alive(running.runs[0].pid));
  const ended = await request({ action: 'stop', id: running.runs[0].groupId });
  assert.ok(ended.runs.every(r => r.state === 'stopped' && !alive(r.pid)));
});

test('真实调试命中断点，语言服务可独立释放，恢复后移除变量', async t => {
  const { cwd, write, request, run } = fixture(t);
  write('main.cjs', 'const amount = Number(process.env.APP_AMOUNT);\nconsole.log(amount, process.execArgv.includes("--max-old-space-size=2048"));\n');
  const point = { path: 'main.cjs', line: 2 };
  await request({ action: 'start', config: { ...config, env: ['APP_AMOUNT=80'], runtimeArgs: ['--max-old-space-size=2048'] },
    debug: true, points: [point] });
  const paused = await run(item => item.state === 'paused');
  assert.equal(paused.stack[0].line, 2);
  assert.deepEqual(paused.verified, [point]);
  assert.equal(paused.variables.find(v => v.name === 'amount').value, '80');
  const worker = require('../../electron/main/domains/workspace/workspace-language-worker.cjs');
  await worker.query({ cwd, path: 'main.cjs', kind: 'tokens', line: 2, column: 1, drafts: [] });
  assert.ok(worker.languageStatus().languageActive);
  const released = await request({ action: 'release' });
  assert.equal(released.resources.languageActive, false);
  assert.equal(released.runs[0].state, 'paused');
  await request({ action: 'control', command: 'resume', id: paused.id });
  const ended = await run(item => item.state === 'done');
  assert.equal(ended.variables, undefined);
  assert.match(ended.log, /80 true/);
});

test('停止后回收派生的子进程，停止等待中的组合不会继续启动', async t => {
  const { write, request, run, cwd } = fixture(t);
  write('main.cjs', [
    "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)']);",
    "child.on('spawn', () => console.log(child.pid));",
  ].join('\n'));
  write('next.cjs', "require('node:fs').writeFileSync('wrong','ran')");
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  await request({ action: 'save', config: { ...config, port } });
  await request({ action: 'save', config: { ...config, entry: 'next.cjs', id: 'next' } });
  await request({ action: 'start', config: { kind: 'group', id: 'group', name: 'group', members: ['app', 'next'] } });
  const child = await run(item => Number(item.log.trim()) > 0);
  const pid = Number(child.log.trim());
  assert.equal(child.state, 'starting');
  assert.ok(alive(pid));
  const stopped = await request({ action: 'stop', id: child.groupId });
  await wait(() => alive(pid), value => !value);
  assert.ok(stopped.runs.every(item => item.state === 'stopped'));
  assert.equal(fs.existsSync(path.join(cwd, 'wrong')), false);
});

test('未知项目和子框架不能通过 IPC 启动程序', async t => {
  const vm = require('node:vm');
  const { createRequire } = require('node:module');
  const entry = path.resolve(__dirname, '../../electron/main/domains/dev-studio/ipc.cjs');
  const load = createRequire(entry);
  const handlers = {};
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send() {} });
  const main = { webContents: sender, isDestroyed: () => false };
  const ipcMain = { handle: (channel, fn) => { handlers[channel] = fn; } };
  const context = {
    module: { exports: {} },
    require: name => name === 'electron' ? { ipcMain }
      : name === '../../core/state.cjs' ? { getWindow: () => main } : load(name),
  };
  vm.runInNewContext(fs.readFileSync(entry, 'utf8'), context, { filename: entry });
  context.module.exports.registerDevStudioIpc();
  const handle = handlers['pi:dev-studio'];
  const terminal = handlers['pi:dev-studio-terminal-create'];
  const pick = handlers['pi:dev-studio-pick-path'];
  const { database, cwd } = fixture(t);
  const request = { action: 'state', cwd };
  assert.throws(() => handle({ sender, senderFrame: sender.mainFrame }, request), /已打开/);
  const frame = { sender, senderFrame: sender.mainFrame };
  const shell = { cwd, id: 'studio:' + require('node:crypto').randomUUID() };
  assert.throws(() => terminal(frame, shell), /已打开/);
  await assert.rejects(pick(frame, { cwd, kind: 'settings' }), /已打开/);
  assert.throws(() => pick({ sender, senderFrame: {} }, { cwd, kind: 'settings' }), /主窗口/);
  database.upsertWorkspace({ cwd, hidden: false });
  assert.throws(() => terminal({ sender, senderFrame: {} }, shell), /主窗口/);
  assert.throws(() => terminal({ sender: {}, senderFrame: sender.mainFrame }, shell), /主窗口/);
  assert.throws(() => terminal(frame, { ...shell, id: 'tool:1' }), /标识无效/);
  assert.throws(() => terminal(frame, { ...shell, remoteHostId: 'host' }), /标识无效/);
  assert.throws(() => handle({ sender: {}, senderFrame: sender.mainFrame }, request), /主窗口/);
  assert.throws(() => handle({ sender, senderFrame: {} }, request), /主窗口/);
  const snapshot = await handle({ sender, senderFrame: sender.mainFrame }, request);
  assert.deepEqual(snapshot.runs, []);
  sender.emit('destroyed');
});

test('注册工作树和所有者隔离，关闭窗口后回收进程，不接受其它实例 ID', async t => {
  const { database, cwd, write } = fixture(t);
  const sender = new EventEmitter();
  const events = [];
  sender.send = (...args) => events.push(args);
  sender.isDestroyed = () => false;
  t.after(() => sender.emit('destroyed'));
  const state = { cwd, action: 'state' };
  assert.throws(() => studio.devStudioRequest(sender, state), /已打开/);
  database.upsertWorkspace({ cwd, hidden: false });
  const tree = path.join(worktreesDirectory(), 'project', 'branch');
  fs.mkdirSync(tree, { recursive: true });
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }));
  database.insertManagedWorktree({ id: 'tree', workspace: cwd, path: tree, repositoryRoot: cwd, parentConversationId: 'parent', name: 'tree', baseCommit: '123' });
  const { assertNotProtected } = require('../../electron/main/domains/workspace/index.cjs');
  const filename = path.join(tree, 'app.js');
  fs.writeFileSync(filename, 'console.log(1)');
  fs.writeFileSync(path.join(tree, '.env'), '');
  assert.throws(() => assertNotProtected(filename), /不在预览范围/);
  assert.doesNotThrow(() => assertNotProtected(filename, { projectRoot: tree }));
  assert.throws(() => assertNotProtected(path.join(tree, '.env'), { projectRoot: tree }), /凭据/);
  const other = await studio.devStudioRequest(sender, { cwd: tree, action: 'save', config });
  assert.deepEqual(other.configs, [config]);
  assert.deepEqual((await studio.devStudioRequest(sender, state)).configs, []);
  write('main.cjs', 'setInterval(()=>{},1000)');
  const started = await studio.devStudioRequest(sender, { cwd, action: 'start', config });
  const { pid, id } = started.runs[0];
  await wait(() => events, value => value.length);
  assert.ok(events.every(([channel]) => channel === 'pi:dev-studio-changed'));
  assert.equal(studio.activeDevStudioTargets().length, 1);
  assert.throws(() => studio.assertDevStudioIdle(cwd), /应用/);
  await assert.rejects(studio.devStudioRequest(sender, { cwd: tree, action: 'stop', id }), /本工作区/);
  // The disk/owner may have disappeared before the user's stop request.
  fs.writeFileSync(path.join(tree, 'main.cjs'), 'setInterval(()=>{},1000)');
  const inTree = await studio.devStudioRequest(sender, { cwd: tree, action: 'start', config });
  const registered = database.getWorkspace(cwd);
  database.removeWorkspace(cwd);
  assert.throws(() => studio.devStudioRequest(sender, { cwd: tree, action: 'state' }), /已打开/);
  const stopped = await studio.devStudioRequest(sender, { cwd: tree, action: 'stop', id: inTree.runs[0].id });
  assert.equal(stopped.runs[0].state, 'stopped');
  assert.ok(alive(pid));
  database.upsertWorkspace(registered);
  sender.emit('destroyed');
  await wait(() => alive(pid), value => !value);
  assert.deepEqual(studio.activeDevStudioTargets(), []);
  studio.forgetDevStudioWorkspace(tree, database);
  assert.equal(database.getSetting(settingsKey(tree)), undefined);
});

test('路径选择保留项目相对位置，仅本机 Maven 与运行时选择可位于项目外', t => {
  const { pickerOptions, launchPath } = require('../../electron/main/domains/dev-studio/launch-path.cjs');
  const { cwd } = fixture(t);
  const root = path.join(cwd, 'app');
  const settings = path.join(cwd, 'team.xml');
  const pom = path.join(root, 'pom.xml');
  fs.mkdirSync(root);
  fs.writeFileSync(settings, '<settings/>');
  fs.writeFileSync(pom, '<project/>');
  assert.equal(launchPath(root, 'module', pom), 'pom.xml');
  assert.equal(launchPath(root, 'workdir', root), '.');
  assert.equal(launchPath(root, 'settings', settings), settings);
  assert.equal(launchPath(root, 'repository', cwd), cwd);
  assert.throws(() => launchPath(root, 'workdir', cwd), /当前项目/);
  assert.throws(() => launchPath(root, 'module', settings), /pom.xml/);
  assert.throws(() => launchPath(root, 'entry', settings), /当前项目/);
  assert.throws(() => pickerOptions(root, 'constructor'), /路径类型/);
  assert.deepEqual(pickerOptions(root, 'settings').filters[0].extensions, ['xml']);
  assert.ok(pickerOptions(root, 'mavenHome').properties.includes('openDirectory'));
});
