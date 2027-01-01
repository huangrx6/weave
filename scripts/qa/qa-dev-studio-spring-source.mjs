// macOS · JDK 17+ and the local Maven dependencies used by dev-studio-spring.
// --runtime checks the main process alone, without the desktop build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-spring-source');
await mkdir(out, { recursive: true });
const sandbox = await realpath(await mkdtemp(path.join(out, 'run-')));
const cwd = path.join(sandbox, 'orders-space');
const profile = path.join(sandbox, 'profile');
const root = path.join(cwd, 'orders-server');
const appSource = path.join(root, 'web/src/main/java/qa/refund/RefundApplication.java');
const service = 'orders-server/service/src/main/java/qa/refund/RefundService.java';
const runtimeOnly = process.argv.includes('--runtime');
const key = 'ORDERS_DEMO_KEY';
const token = randomUUID();
const name = '订单服务 · 测试';
const options = {
  name, profiles: 'test', mavenProfiles: 'qa-source', env: ['ORDERS_REGION=west'],
  ...(process.env.WEAVE_QA_JDK ? { runtime: path.join(process.env.WEAVE_QA_JDK, 'bin/java') } : {}),
  vmArgs: ['-Xmx256m', '-Dapp.label=Orders QA'], args: ['--spring.servlet.multipart.location=/tmp'],
  buildTool: 'mvnw', mavenSettings: 'orders-server/settings.xml', mavenRepository: '~/.m2/repository', mavenOffline: true,
  jasyptSecretName: key,
};
let app, page, runtime, pending;
const errors = [];
for (const key of ['JASYPT_ENCRYPTOR_PASSWORD', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) delete process.env[key];
async function setup() {
  await mkdir(profile);
  await mkdir(cwd);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  await cp(new URL('./fixtures/dev-studio-spring/project', import.meta.url), root, { recursive: true });
  // The wrapper proves that VM options, application values and the credential
  // don't reach the build. Maven cannot fetch anything in this fixture.
  await writeFile(path.join(root, 'mvnw'), [
    '#!/bin/sh', 'set -eu', 'test -z "${JASYPT_ENCRYPTOR_PASSWORD-}"',
    'test -z "${ORDERS_REGION-}"', 'export MAVEN_SKIP_RC=1', 'exec mvn -gs empty.xml "$@"', '',
  ].join('\n'), { mode: 0o755 });
  await writeFile(path.join(root, 'empty.xml'), '<settings/>');
  await writeFile(path.join(root, 'settings.xml'),
    '<settings><profiles><profile><id>qa-source</id><repositories><repository><id>public</id><url>file:///local-cache</url></repository></repositories></profile></profiles></settings>');
  const source = await readFile(appSource, 'utf8');
  await writeFile(appSource, source.replace('var context =', `
        String value = System.getenv("JASYPT_ENCRYPTOR_PASSWORD");
        if (value == null || value.isBlank()) throw new AssertionError("credential");
        if (!"Orders QA".equals(System.getProperty("app.label"))) throw new AssertionError("VM option");
        if (!"west".equals(System.getenv("ORDERS_REGION"))) throw new AssertionError("environment");
        if (!new java.io.File("web/target/classes").isDirectory()) throw new AssertionError("directory");
        if (args.length != 1 || !"--spring.servlet.multipart.location=/tmp".equals(args[0])) throw new AssertionError("args");
        System.out.println("masked " + value);
        var context =`).replace('"--server.port=0", ', '').replace('System.out.println("WEAVE_READY', `
        if (!java.util.Arrays.asList(context.getEnvironment().getActiveProfiles()).contains("test")) throw new AssertionError("profile");
        System.out.println("WEAVE_READY`));
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  options.port = server.address().port;
  await new Promise(resolve => server.close(resolve));
}
async function request(action, extra = {}) {
  const data = { cwd, action, ...extra };
  const value = runtime ? await runtime.request(data) : await page.evaluate(input => window.piApi.devStudio(input), data);
  assert.ok(!JSON.stringify(value).includes(token), 'secret appeared in the snapshot');
  return value;
}
async function waitRun(count, matches) {
  const until = Date.now() + 75000;
  let current;
  while (Date.now() < until) {
    const { runs } = await request('state');
    if (runs.length === count) {
      current = runs[0];
      if (matches(current)) return current;
      if (current.state === 'failed' || current.state === 'done') break;
    }
    await delay(100);
  }
  assert.fail('Spring Boot startup or debugger failed: ' + (current?.log.slice(-1600) || 'no output'));
}
const button = (root, label) => root.getByRole('button', { name: label, exact: true });
async function configure() {
  if (runtimeOnly) {
    await import('../../tests/electron/helpers/isolated-studio-data.cjs');
    const { createRuntime } = await import('../../electron/main/domains/dev-studio/runtime.cjs');
    const database = { getSetting: (_, initial) => initial, setSetting() {},
      readSecretValueAsync: async name => name === key ? token : undefined };
    runtime = createRuntime({ cwd, database, changed() {}, assertOpen() {} });
  } else {
    ({ app, page } = await launchProjectDesktop(cwd, profile, 1480, 1020, { extraArgs: ['--weave-qa-hidden'] }));
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(30000);
    await page.locator('.spatial-shell').waitFor();
  }
  const spring = (await request('state')).configs.find(c => c.kind === 'spring-boot');
  assert.equal(spring?.mainClass, 'qa.refund.RefundApplication');
  assert.equal(spring.entry, 'orders-server/web/pom.xml');
  assert.equal(spring.buildRoot, 'orders-server');
  assert.equal(spring.dir, 'orders-server');
  assert.ok(spring.legacyId);
  if (runtimeOnly) {
    const config = { ...spring, id: 'source', ...options };
    await request('save', { config });
    return config;
  }
  await page.evaluate(async ({ cwd, key, token, legacy }) => {
    await window.piApi.setSecret({ name: key, value: token });
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'project', cwd, tab: 'code' }));
    localStorage.setItem('dev-studio.target:' + cwd, legacy);
  }, { cwd, key, token, legacy: spring.legacyId });
  await page.reload();
  const toolbar = page.locator('.dev-studio .ds-toolbar');
  await button(toolbar, '启动目标，' + spring.name).click();
  await page.getByRole('option', { name: '编辑启动配置…' }).click();
  const dialog = page.locator('dialog[open] .ds-dialog');
  const field = label => dialog.getByLabel(label, { exact: true });
  assert.equal(await field('主类').inputValue(), spring.mainClass);
  assert.equal(await field('工作目录').inputValue(), spring.dir);
  await field('名称').fill(options.name);
  await field('激活的 Profile').fill(options.profiles);
  await field('服务端口 · 可选').fill(String(options.port));
  if (options.runtime) await field('Java 可执行文件').fill(options.runtime);
  await button(dialog, 'Jasypt 密钥，使用系统环境').click();
  await page.getByRole('option', { name: key, exact: true }).click();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const capture = async name => {
    await page.mouse.move(0, 0);
    await dialog.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled', scale: 'css' });
  };
  if (!options.runtime) await capture('config');
  await button(dialog, '参数与环境').click();
  await field('JVM 参数 · 每行一个').fill(options.vmArgs.join('\n'));
  await field('程序参数 · 每行一个').fill(options.args.join('\n'));
  await field('环境变量 · 每行一个').fill(options.env[0]);
  await button(dialog, 'Maven 构建').click();
  await button(dialog, 'Maven 来源，自动检测').click();
  await page.getByRole('option', { name: '项目 Wrapper · mvnw', exact: true }).click();
  // Exercise the real main-frame bridge and path checks without opening a system sheet.
  const selectedXml = path.join(root, 'settings.xml');
  await app.evaluate(({ dialog }, file) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async (_owner, options) => {
      dialog.showOpenDialog = original;
      if (!options.filters[0].extensions.includes('xml')) throw new Error('Expected an XML picker');
      return { canceled: false, filePaths: [file] };
    };
  }, selectedXml);
  await button(dialog, '选择用户设置文件').click();
  await page.waitForFunction(file => [...document.querySelectorAll('.ds-path-input input')].some(input => input.value === file), selectedXml);
  // A workspace-relative path must work as well.
  await field('用户设置文件').fill(options.mavenSettings);
  await field('本地仓库').fill(options.mavenRepository);
  await field('离线构建').check();
  await field('Maven Profile').fill(options.mavenProfiles);
  await capture('maven');
  await button(dialog, '启动预览').click();
  const preview = await dialog.locator('.ds-preview').innerText();
  assert.ok(preview.includes(options.mavenSettings) && preview.includes(options.mavenRepository));
  assert.ok(!preview.includes('=west') && !preview.includes(token));
  await button(dialog, '保存配置').click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = (await request('state')).configs.find(c => c.name === name);
  for (const [k, v] of Object.entries(options)) assert.deepEqual(saved[k], v, k);
  return saved;
}

async function launch(config, debug, points) {
  if (runtimeOnly) await request('start', { config, debug, points });
  else {
    if (points.length) {
      await request('points', { points });
      await button(page.locator('.ds-toolbar'), '更多开发操作').click();
      await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitemcheckbox', { name: '断点和变量' }).click();
      await button(page.locator('.ds-inspector'), '移除断点').waitFor();
      await button(page.locator('.ds-toolbar'), '运行').waitFor();
    }
    await button(page.locator('.ds-toolbar'), debug ? '调试' : '运行').click();
    const dialog = page.locator('dialog[open] .ds-dialog');
    const preview = await dialog.innerText();
    assert.ok(!preview.includes(token) && !preview.includes('=west'));
    assert.ok(preview.includes(config.mainClass) && preview.includes('spring.profiles.active=test'));
    await button(dialog, debug ? '确认调试' : '确认运行').click();
  }
  const run = await waitRun(debug ? 2 : 1, r => r.log.includes('WEAVE_READY ' + options.port) && r.state === 'running');
  assert.ok(run.log.includes('masked [REDACTED]'));
  assert.equal(run.configId, config.id);
  return run;
}

try {
  await setup();
  const config = await configure();
  const first = await launch(config, false, []);
  const url = 'http://127.0.0.1:' + options.port;
  const stats = await (await fetch(url + '/stats')).json();
  assert.equal(stats.boot, '3.0.6');
  await request('stop', { id: first.id });
  console.log('PASS Spring Boot from source, multi-module build, profile, env, secret, program and JVM options.');
  const file = path.join(cwd, service);
  const changed = (await readFile(file, 'utf8')).replace('return "REJECTED";', 'return "UPDATED";');
  await writeFile(file, changed);
  const line = changed.split('\n').findIndex(l => l.includes('if (amount > available)')) + 1;
  const second = await launch(config, true, [{ path: service, line }]);
  pending = fetch(url + '/refund?orderId=ORD-1024&amount=120', { method: 'POST', signal: AbortSignal.timeout(60000) }).then(r => r.text());
  pending.catch(() => {});
  const paused = await waitRun(2, r => r.state === 'paused');
  assert.equal(paused.stack[paused.frameIndex || 0].path, service);
  assert.equal(paused.stack[paused.frameIndex || 0].line, line);
  assert.ok(paused.variables.some(v => v.name === 'amount' && v.value === '120'));
  if (runtimeOnly) await request('control', { id: paused.id, command: 'resume' });
  else await button(page.locator('.ds-toolbar'), '继续调试').click();
  assert.equal(await pending, 'UPDATED');
  await request('stop', { id: second.id });
  for (const module of ['web', 'service']) {
    const files = await readdir(path.join(root, module, 'target'));
    assert.ok(!files.some(file => file.endsWith('.jar')));
  }
  assert.deepEqual(errors, []);
  console.log('PASS changed sibling source, real HTTP breakpoint, continue, new response, no application JAR.');
} finally {
  try {
    if (runtime) await runtime.dispose();
    else if (app && !page.isClosed()) {
      const state = await request('state').catch(() => undefined);
      for (const row of state?.runs || []) {
        if (['running', 'starting', 'paused'].includes(row.state)) await request('stop', { id: row.id });
      }
    }
  } finally {
    try { await app?.close(); }
    finally {
      await pending?.catch(() => {});
      await rm(sandbox, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
