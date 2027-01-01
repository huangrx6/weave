require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, promises: fs } = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { prepareReplay, executeReplay } = require('../../electron/main/domains/dev-studio/trial-replay.cjs');

const mac = { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec') };
const method = { owner: 'shop.Pricing', method: 'price', descriptor: '(I)I' };
const manifest = { ...method, main: 'shop.Replay', classpath: ['web/target/test-classes','lib/build/classes/java/main'] };

async function project(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'weave-replay-test-')));
  const originalHome = process.env.JAVA_HOME;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.JAVA_HOME;
    else process.env.JAVA_HOME = originalHome;
    await fs.rm(temp,{ recursive: true, force: true });
  });
  // Nothing here is executable. Every rejected plan must fail before JVM launch.
  process.env.JAVA_HOME = path.join(temp,'jdk');
  await fs.mkdir(path.join(temp,'jdk/lib'),{ recursive: true });
  await fs.writeFile(path.join(temp,'jdk/lib/modules'),'');
  const root = path.join(temp,'project');
  const config = path.join(root,'src/test/resources/weave-replay.json');
  const entry = path.join(root,manifest.classpath[0],'shop/Replay.class');
  const business = path.join(root,manifest.classpath[1],'shop/Pricing.class');
  const dependency = path.join(root,manifest.classpath[1],'shop/helpers/Rules.class');
  for (const file of [config,entry,business,dependency]) {
    await fs.mkdir(path.dirname(file),{ recursive: true });
    await fs.writeFile(file,file === config ? JSON.stringify(manifest) : 'class-a');
  }
  const plan = () => prepareReplay(root,method,[[1],[2]]);
  return { root,config,entry,business,dependency,plan };
}

test('隔离回放在确认前拒绝无效 JSON、方法签名、入口及 classpath',mac,async t => {
  const { config,plan } = await project(t);
  for (const [value,error] of [
    ['{',/JSON/], ['null',/配置/], ['[]',/配置/],
    [{ ...manifest, descriptor: '(J)I' },/签名/],
    [{ ...manifest, main: '-javaagent:run' },/入口/],
    [{ ...manifest, classpath: [] },/classpath/],
    [{ ...manifest, classpath: ['web/target/*'] },/路径/],
    [{ ...manifest, classpath: [manifest.classpath[0]] },/编译/],
  ]) {
    await fs.writeFile(config,typeof value === 'string' ? value : JSON.stringify(value));
    await assert.rejects(plan,error);
  }
});

test('同一份测试配置按方法签名选择唯一的回放目标',mac,async t => {
  const { config,plan } = await project(t);
  const spec = { classpath: manifest.classpath, targets: [
    { ...method, descriptor: '(J)J', main: 'other.Replay' },
    { ...method, main: manifest.main },
  ] };
  await fs.writeFile(config,JSON.stringify(spec));
  const { preview } = await plan();
  assert.equal(preview.main,manifest.main);
  assert.deepEqual(preview.modules,manifest.classpath);
  spec.targets.push(spec.targets[1]);
  await fs.writeFile(config,JSON.stringify(spec));
  await assert.rejects(plan,/唯一/);
});

test('隔离回放拒绝越出项目的构建目录与嵌套符号链接',mac,async t => {
  const { root,config,dependency,plan } = await project(t);
  const outside = path.join(root,'../other/target/classes');
  await fs.mkdir(outside,{ recursive: true });
  await fs.symlink(outside,path.join(root,'linked'));
  for (const item of ['../other/target/classes','linked']) {
    await fs.writeFile(config,JSON.stringify({ ...manifest, classpath: [...manifest.classpath,item] }));
    await assert.rejects(plan,/仅允许项目构建目录/);
  }
  await fs.writeFile(config,JSON.stringify(manifest));
  await fs.symlink(outside,path.join(path.dirname(dependency),'extra'));
  await assert.rejects(plan,/符号链接/);
});

test('隔离回放拒绝确认后原地覆盖的入口、业务与嵌套依赖 class，即使长度与时间戳相同',mac,async t => {
  const { entry,business,dependency,plan } = await project(t);
  for (const file of [entry,business,dependency]) {
    const fixed = new Date('2025-01-01T00:00:00Z');
    await fs.utimes(file,fixed,fixed);
    const prepared = await plan();
    assert.equal(prepared.preview.main,manifest.main);
    assert.equal(prepared.preview.entries,2);
    assert.equal(prepared.preview.digest,undefined);
    await fs.writeFile(file,'class-b');
    await fs.utimes(file,fixed,fixed);
    await assert.rejects(executeReplay(prepared,new AbortController().signal),/构建已变化/);
  }
});

test('隔离回放拒绝确认后增删的嵌套 class 及配置更改',mac,async t => {
  const { config,dependency,plan } = await project(t);
  const extra = path.join(path.dirname(dependency),'Other.class');
  for (const mutate of [
    () => fs.writeFile(extra,'new'),
    () => fs.unlink(extra),
    () => fs.writeFile(config,JSON.stringify({ ...manifest, name: 'new' })),
  ]) {
    const prepared = await plan();
    await mutate();
    await assert.rejects(executeReplay(prepared,new AbortController().signal),/已变化/);
  }
});

test('隔离回放在确认与复制两个阶段都限制 class 总大小',mac,async t => {
  const { dependency,plan } = await project(t);
  const prepared = await plan();
  await fs.truncate(dependency,64*1024*1024);
  await assert.rejects(plan,/64 MB/);
  await assert.rejects(executeReplay(prepared,new AbortController().signal),/64 MB/);
});

test('macOS 真实 JVM 隔离启动期联网和项目写入，A 与 B 各有独立临时目录',mac,async t => {
  const home = process.env.JAVA_HOME || spawnSync('/usr/libexec/java_home',[],{ encoding: 'utf8' }).stdout?.trim();
  if (!home) return t.skip('未找到 JDK');
  const javac = path.join(home,'bin/javac');
  const version = spawnSync(javac,['-version'],{ encoding: 'utf8' });
  if (version.status !== 0 || !(Number(version.stdout.match(/javac (\d+)/)?.[1]) >= 11)) return t.skip('需要 JDK 11+');

  let connections = 0;
  const server = createServer((_,res) => res.end('ok'));
  server.on('connection',() => connections++);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'weave-jvm-replay-')));
  t.after(() => fs.rm(root,{ recursive: true, force: true }));
  const source = path.join(root,'Replay.java');
  const config = path.join(root,'src/test/resources/weave-replay.json');
  const spec = { ...manifest, owner: manifest.main, classpath: ['target/test-classes'] };
  await fs.mkdir(path.dirname(config),{ recursive: true });
  await fs.writeFile(config,JSON.stringify(spec));
  await fs.writeFile(source,String.raw`package shop;
import java.net.*;
import java.nio.file.*;
import java.io.IOException;
public class Replay {
  static {
    try {
      URLConnection endpoint = URI.create("http://127.0.0.1:${server.address().port}/").toURL().openConnection(Proxy.NO_PROXY);
      endpoint.setConnectTimeout(1500);
      endpoint.setReadTimeout(1500);
      endpoint.getInputStream().close();
      throw new AssertionError("connected");
    } catch (IOException denied) {}
  }
  static int price(int amount) throws IOException {
    try {
      Files.writeString(Path.of(${JSON.stringify(config)}), "changed");
      throw new AssertionError("wrote to project");
    } catch (IOException denied) {}
    return amount + 10;
  }
  public static void main(String[] args) throws IOException {
    Path tmp = Path.of(System.getProperty("java.io.tmpdir"));
    Files.writeString(tmp.resolve("once"), "ok", StandardOpenOption.CREATE_NEW);
    int value = price(new String(System.in.readAllBytes()).contains("[2]") ? 2 : 1);
    System.out.printf("WEAVE_RESULT {\"value\":\"%d\",\"thrown\":false,\"calls\":[\"%s\"]}%n",value,tmp.getFileName());
  }
}`);
  execFileSync(javac,['-proc:none','-d',path.join(root,spec.classpath[0]),source],{ timeout: 15000 });
  const plan = await prepareReplay(root,spec,[[1],[2]]);
  const { replay: { base,current } } = await executeReplay(plan,new AbortController().signal);
  assert.deepEqual([base.value,current.value],['11','12']);
  assert.notEqual(base.calls[0],current.calls[0]);
  assert.equal(connections,0);
  assert.equal(await fs.readFile(config,'utf8'),JSON.stringify(spec));
});
