require('./helpers/isolated-studio-data.cjs');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverBeans } = require('../../electron/main/domains/dev-studio/replay-beans.cjs');

const jdk = spawnSync('javac', ['-version'], { encoding:'utf8' });
const skip = jdk.status !== 0 || !(Number((jdk.stdout + jdk.stderr).match(/javac (\d+)/)?.[1]) >= 11);
const files = new Map();
const target = { owner:'shop.Validator', method:'allow', descriptor:'(I)Z' };
let root;

before(() => {
  if (skip) return;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-beans-'));
  const sources = [];
  function java(name, source) {
    const file = path.join(root, name + '.java');
    fs.writeFileSync(file, source);
    sources.push(file);
  }
  // Compile ordinary bytecode, including parameter annotations, with no external dependencies.
  for (const [pkg, names] of [
    ['org.springframework.stereotype', ['Service','Component','Controller','Repository']],
    ['org.springframework.beans.factory.annotation', ['Autowired','Value','Qualifier']],
    ['jakarta.annotation', ['Resource']], ['javax.inject', ['Inject']],
  ]) {
    for (const name of names) java(name, 'package ' + pkg + '; @java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.RUNTIME) public @interface ' + name + ' { String value() default ""; }');
  }
  java('Validator', 'package shop;\n' + [
    'import org.springframework.stereotype.*;',
    'import org.springframework.beans.factory.annotation.*;',
    'interface Config {} interface ConfigChild extends Config {} interface Mapper {}',
    'interface Gateway {} interface Transport {}',
    '@Service class ConfigService implements ConfigChild { @jakarta.annotation.Resource Mapper repo; }',
    '@Repository class Store { @javax.inject.Inject Gateway pay; }',
    'class Parent { @Autowired Store store; }',
    '@Component public class Validator extends Parent {',
    '  static { if (true) throw new AssertionError("Discovery ran project code"); }',
    '  final Config service; Validator(Config service) { this.service = service; }',
    '  public boolean allow(int n) { return n > 4; }',
    '  public static boolean allow(long n) { return false; }',
    '}',
    '@Controller class ServiceWithChoice { ServiceWithChoice(){} @Autowired ServiceWithChoice(Gateway g) {} int read(){return 0;} }',
    'class Multiple { @Autowired Transport supplier; int read() { return 1; } }',
    '@Service class Truck implements Transport {} @Component class Car implements Transport {}',
    'class NeedsValue { @Value("config") String url; int read() {return 1;} }',
    'class Named { Named(@Qualifier("truck") Transport t) {} int read() {return 1;} }',
    'class Loop { @Autowired Loop loop; int read(){return 1;} }',
    'class Plain { int read() {return 1;} }',
  ].join('\n'));
  execFileSync('javac', ['-proc:none', '-g:none', '-classpath', root, '-d', root, ...sources], { cwd:root });
  for (const name of fs.readdirSync(path.join(root, 'shop'))) {
    files.set('shop/' + name, fs.readFileSync(path.join(root, 'shop', name)));
  }
});

after(() => { if (root) fs.rmSync(root, {recursive:true, force:true}); });

test('静态识别无参数名的构造器与继承字段，沿唯一实现递归，保留没有实现的接口', {skip}, () => {
  const graph = discoverBeans(target, files);
  assert.deepEqual(graph.beans, ['shop.Validator','shop.ConfigService','shop.Store']);
  assert.deepEqual(graph.interfaces, ['shop.Mapper','shop.Gateway']);
  assert.equal(graph.edges.length, 4);
  assert.match(graph.edges.join(' '), /ConfigService → Mapper/);
  const isolated = discoverBeans({ ...target, isolateInterfaces:true }, files);
  assert.deepEqual(isolated.beans, ['shop.Validator','shop.Store']);
  assert.deepEqual(isolated.interfaces, ['shop.Config','shop.Gateway']);
  assert.match(isolated.edges[0], /Config.*接口替身.*ConfigService/);
});

test('严格按方法和注入点匹配，拒绝歧义、配置值与循环依赖', {skip}, () => {
  const graph = owner => discoverBeans({ owner:'shop.' + owner, method:'read', descriptor:'()I' }, files);
  assert.deepEqual(graph('ServiceWithChoice').interfaces, ['shop.Gateway']);
  assert.deepEqual(graph('Plain'), { beans:['shop.Plain'], interfaces:[], edges:[] });
  assert.throws(() => graph('Multiple'), /多个实现/);
  assert.throws(() => graph('Named'), /限定符/);
  assert.throws(() => graph('NeedsValue'), /配置/);
  assert.throws(() => graph('Loop'), /循环/);
  for (const mismatch of [{descriptor:'(J)Z'}, {descriptor:'(I)I'}, {method:'<init>', descriptor:'(Lshop/Config;)V'}])
    assert.throws(() => discoverBeans({ ...target, ...mismatch }, files), /实例方法签名/);
  assert.throws(() => discoverBeans(target, new Map([['Bad.class', files.get('shop/Validator.class')]])), /解析/);
});

test('缺少有效的 class 数据时禁止生成静默替代的回放', () => {
  for (const bytes of ['', 'cafebabe00000041000301ffff', 'cafebabe000000410003ff']) {
    assert.throws(() => discoverBeans(target, new Map([['shop/Validator.class', Buffer.from(bytes,'hex')]])), /解析/);
  }
});

test('自动回放只信任主进程观察到的依赖，保留构建次序并隔离替身', {
  skip: skip || process.platform !== 'darwin' || !fs.existsSync('/usr/bin/sandbox-exec'),
}, async t => {
  const { prepareReplay, executeReplay } = require('../../electron/main/domains/dev-studio/trial-replay.cjs');
  const base = fs.realpathSync(root);
  const project = path.join(base,'workspace');
  const classes = path.join(project,'service/target/classes');
  const jars = path.join(project,'service/target/libs');
  const manifest = path.join(project,'src/test/resources/weave-replay.json');
  const home = process.env.JAVA_HOME;
  t.after(() => {
    if (home === undefined) delete process.env.JAVA_HOME;
    else process.env.JAVA_HOME = home;
  });
  process.env.JAVA_HOME = path.join(base,'jdk');
  fs.mkdirSync(path.join(base,'jdk/lib'),{recursive:true});
  fs.writeFileSync(path.join(base,'jdk/lib/modules'),'');
  fs.mkdirSync(path.join(classes,'shop'),{recursive:true});
  fs.mkdirSync(jars,{recursive:true});
  for (const [file,data] of files) fs.writeFileSync(path.join(classes,file),data);
  const classpath = [classes];
  for (const lib of ['spring-boot-3.0.6','spring-context-6.0.8','jackson-databind-2.14.1']) {
    const file = path.join(jars,lib+'.jar');
    fs.writeFileSync(file,'');
    classpath.push(file);
  }
  const plan = options => prepareReplay(project,target,[[1],[2]],options);
  await assert.rejects(plan({}),/运行类路径/);
  await assert.rejects(plan({classpath:[classes]}),/Spring Boot/);
  await assert.rejects(plan({classpath:classpath.slice(0,-1)}),/Jackson/);
  await assert.rejects(plan({classpath,stubs:[{key:'forged',value:'bad'}]}),/依赖返回值/);
  const rogue = path.join(base,'unrelated.jar');
  fs.writeFileSync(rogue,'');
  await assert.rejects(plan({classpath:[...classpath,rogue]}),/未授权/);
  const prepared = await plan({classpath});
  assert.equal(prepared.preview.auto,true);
  assert.deepEqual(prepared.preview.modules,['service/target/classes']);
  assert.deepEqual(prepared.preview.interfaces,['shop.Config','shop.Gateway']);
  assert.deepEqual(prepared.paths,classpath);
  assert.equal(JSON.stringify(prepared.preview).includes(base),false);
  assert.equal(fs.existsSync(manifest),false);
  fs.writeFileSync(path.join(classes,'shop/ConfigService.class'),'changed');
  await assert.rejects(executeReplay(prepared,new AbortController().signal),/已变化/);
  // Never silently bypass a broken project-level policy.
  fs.mkdirSync(path.dirname(manifest),{recursive:true});
  fs.writeFileSync(manifest,'{');
  await assert.rejects(plan({classpath}),/JSON/);
});
