// Run after pnpm run build with a JDK on PATH. No Maven artifacts or network are needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

for (const key of ['JASYPT_ENCRYPTOR_PASSWORD', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']) delete process.env[key];
const out = path.resolve('.qa/dev-studio-jar');
await mkdir(out, { recursive: true });
const sandbox = await realpath(await mkdtemp(path.join(out, 'desktop-')));
const cwd = path.join(sandbox, 'orders-space');
const profile = path.join(sandbox, 'profile');
const entry = 'orders-server/admin/target/orders-admin.jar';
const name = '订单服务 · 测试';
const secretName = 'ORDERS_DEMO_KEY';
const token = 'weave-qa-' + randomUUID();
const vmArgs = ['-Dapp.title=Order Service', '-Djasypt.encryptor.provider-name=BC'];
const args = ['--spring.profiles.active=test', '--spring.servlet.multipart.location=/tmp'];
const assertHidden = data => assert.equal(JSON.stringify(data).includes(token), false, '模拟密钥出现在渲染进程返回的数据中');

async function prepareProject() {
  const write = (file, text) => writeFile(path.join(cwd, file), text);
  await mkdir(profile);
  await mkdir(path.dirname(path.join(cwd, entry)), { recursive: true });
  await mkdir(path.join(cwd, 'orders-server/common'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  await write('index.js', 'console.log("other service");');
  await write('orders-server/pom.xml', `<project><packaging>pom</packaging>
    <modules><module>admin</module><module>common</module></modules>
    <dependencyManagement><dependencies><dependency><artifactId>spring-boot-dependencies</artifactId>
    </dependency></dependencies></dependencyManagement></project>`);
  await write('orders-server/common/pom.xml', '<project><artifactId>common</artifactId></project>');
  await write('orders-server/admin/pom.xml', `<project><artifactId>admin</artifactId>
    <build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>`);
  await writeFile(path.join(sandbox, 'OrdersApp.java'), `
public class OrdersApp {
  public static void main(String[] args) {
    if (!new java.io.File("admin/target/orders-admin.jar").isFile()) throw new AssertionError("working directory");
    if (!"Order Service".equals(System.getProperty("app.title")) ||
        !"BC".equals(System.getProperty("jasypt.encryptor.provider-name"))) throw new AssertionError("VM options");
    if (!java.util.Arrays.equals(args, new String[]{"--spring.profiles.active=test", "--spring.servlet.multipart.location=/tmp"}))
      throw new AssertionError("program arguments");
    String value = System.getenv("JASYPT_ENCRYPTOR_PASSWORD");
    if (!"${token}".equals(value) || System.getProperty("jasypt.encryptor.password") != null)
      throw new AssertionError("secret binding");
    System.out.println("masked " + value);
    System.out.println("ORDERS_OK");
  }
}`);
  execFileSync('javac', ['OrdersApp.java'], { cwd: sandbox });
  execFileSync('jar', ['cfe', path.join(cwd, entry), 'OrdersApp', 'OrdersApp.class'], { cwd: sandbox });
}

let app, page;
try {
  await prepareProject();
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 1100, { extraArgs: ['--weave-qa-hidden'] }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 45000 });
  await page.evaluate(async ({ cwd, name, value }) => {
    await window.piApi.setSecret({ name, value });
    localStorage.setItem('dev-studio.target:' + cwd, 'detected:old-aggregator');
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'project', cwd, tab: 'code' }));
  }, { cwd, name: secretName, value: token });
  await page.reload();
  const toolbar = page.locator('.dev-studio .ds-toolbar');
  const dialog = page.locator('dialog[open] .ds-dialog');
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const field = name => dialog.getByLabel(name, { exact: true });
  const state = async () => {
    const result = await page.evaluate(cwd => window.piApi.devStudio({ cwd, action: 'state' }), cwd);
    assertHidden(result);
    return result;
  };
  const checkPreview = async () => {
    assertHidden(await dialog.innerText());
    assert.equal(await dialog.locator('.ds-preview pre').textContent(),
      'orders-server  ›  java "-Dapp.title=Order Service" "-Djasypt.encryptor.provider-name=BC" -jar admin/target/orders-admin.jar "--spring.profiles.active=test" "--spring.servlet.multipart.location=/tmp"');
    const notice = await dialog.locator('.ds-preview p').innerText();
    assert.ok(notice.includes(secretName) && notice.includes('JASYPT_ENCRYPTOR_PASSWORD'));
  };
  await toolbar.waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const { configs } = await state();
  assert.ok(configs.some(c => c.kind === 'java-jar' && c.entry === entry && c.source === 'pom.xml'));
  assert.ok(!configs.some(c => c.dir === 'orders-server' && c.entry.includes('spring-boot:run')));
  await toolbar.getByText('选择启动目标', { exact: true }).waitFor();
  assert.ok(await button(toolbar, '运行').isDisabled());
  assert.ok(await button(toolbar, '调试').isDisabled());
  await button(toolbar, '更多开发操作').click();
  await page.getByRole('menuitem', { name: '启动配置', exact: true }).click();
  await dialog.getByRole('button', { name: /^选择已有配置，/ }).click();
  await page.getByRole('option').filter({ hasText: 'orders-admin.jar' }).click();
  assert.equal(await field('JAR 文件 · 相对项目根目录').inputValue(), entry);
  assert.equal(await field('工作目录').inputValue(), 'orders-server');
  assert.equal(await button(dialog, '仅调试这次').count(), 0);
  await field('名称').fill(name);
  await button(dialog, 'Jasypt 密钥，使用系统环境').click();
  await page.getByRole('option', { name: secretName, exact: true }).click();
  await button(dialog, '参数与环境').click();
  await field('JVM 参数 · 每行一个').fill(vmArgs.join('\n'));
  await field('程序参数 · 每行一个').fill(args.join('\n'));
  await button(dialog, '启动预览').click();
  await checkPreview();
  await page.mouse.move(0, 0);
  await dialog.screenshot({
    path: path.join(out, 'config.png'), animations: 'disabled', scale: 'css',
    style: '.ds-preview > span:first-child { font-size: 0 } .ds-preview > span:first-child::before { content: "本机 · …/orders-space"; font: var(--font-label) }',
  });
  await button(dialog, '保存配置').click();
  await dialog.waitFor({ state: 'hidden' });
  await button(toolbar, '启动目标，' + name).waitFor();
  const saved = (await state()).configs.find(c => c.name === name);
  assert.equal(saved.kind, 'java-jar');
  assert.equal(saved.entry, entry);
  assert.equal(saved.jasyptSecretName, secretName);
  assert.deepEqual(saved.vmArgs, vmArgs);
  assert.deepEqual(saved.args, args);
  for (const count of [1, 2]) {
    await button(toolbar, '运行').click();
    const confirm = button(dialog, '确认运行');
    await confirm.waitFor();
    await checkPreview();
    assert.equal((await state()).runs.length, count - 1);
    await confirm.click();
    let run;
    for (let attempt = 0; attempt < 100; attempt++) {
      const { runs } = await state();
      if (runs.length === count) run = runs[0];
      if (run && ['failed', 'done'].includes(run.state)) break;
      await delay(100);
    }
    assert.ok(run, '确认后没有新增进程');
    assert.equal(run.configId, saved.id);
    assert.equal(run.state, 'done', run.error);
    assert.equal(run.exitCode, 0);
    assert.match(run.log, /masked \[REDACTED\]/);
    assert.match(run.log, /ORDERS_OK/);
    const log = page.getByLabel('控制台输出', { exact: true }).filter({ hasText: 'ORDERS_OK' });
    await log.waitFor();
    assertHidden(await log.innerText());
    console.log('Verified JAR launch ' + count);
  }
  assertHidden(errors);
  assert.deepEqual(errors, []);
  console.log('JAR discovery, configuration, environment binding, two launch confirmations and output redaction passed.');
} finally {
  try {
    if (app) {
      // A live target would open an interactive quit prompt in the hidden window.
      await page.evaluate(async cwd => {
        const { runs } = await window.piApi.devStudio({ cwd, action: 'state' });
        for (const run of runs) {
          if (['starting', 'running', 'paused'].includes(run.state)) {
            await window.piApi.devStudio({ cwd, action: 'stop', id: run.id });
          }
        }
      }, cwd).catch(() => {});
      await app.close();
    }
  }
  finally { await rm(sandbox, { recursive: true, force: true }); }
}
