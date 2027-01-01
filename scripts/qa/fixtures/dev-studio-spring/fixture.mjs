import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const relative = 'service/src/main/java/qa/refund/RefundService.java';
const replay = {
  owner: 'qa.refund.RefundService', method: 'refund', descriptor: '(Ljava/lang/String;I)Ljava/lang/String;',
  main: 'qa.refund.TestReplay', name: 'Spring 测试 · 内存订单与模拟支付',
};

async function compile(cwd, env) {
  // Dependencies may have been cached from either Maven Central or a public
  // mirror. No requests, user settings or external build inputs are needed.
  const settings = path.join(path.dirname(cwd), 'settings.xml');
  await writeFile(settings, [
    '<settings><profiles><profile><id>qa</id><activation><activeByDefault>true</activeByDefault></activation>',
    '<repositories><repository><id>public</id><url>file:///local-cache</url></repository></repositories>',
    '</profile></profiles></settings>',
  ].join(''));
  execFileSync('mvn', ['-B', '-q', '-o', '-s', settings, 'test-compile',
    'org.apache.maven.plugins:maven-dependency-plugin:3.9.0:build-classpath', '-Dmdep.outputFile=target/classpath.txt'],
  { cwd, env, timeout: 60000, stdio: ['ignore', 'inherit', 'inherit'] });
  const classpath = (await readFile(path.join(cwd, 'web/target/classpath.txt'), 'utf8')).trim().split(path.delimiter);
  const entries = ['web/target/test-classes', 'web/target/classes', 'service/target/classes',
    ...classpath.filter(file => file.endsWith('.jar'))];
  const resources = path.join(cwd, 'src/test/resources');
  await mkdir(resources, { recursive: true });
  await writeFile(path.join(resources, 'weave-replay.json'), JSON.stringify({ ...replay, classpath: entries }, null, 2));
  return entries.map(entry => path.resolve(cwd, entry)).join(path.delimiter);
}

function listen(vm) {
  return new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error('Spring Boot startup timed out')), 25000);
    const done = (error, value) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    vm.once('error', done);
    vm.once('exit', code => done(new Error('Spring Boot stopped at startup (' + code + '): ' + log.slice(-1800))));
    vm.stderr.on('data', data => { log = (log + data).slice(-10000); });
    vm.stdout.on('data', data => {
      log = (log + data).slice(-10000);
      const port = Number(log.match(/Listening for transport dt_socket at address: (\d+)\r?\n/)?.[1]);
      const http = Number(log.match(/WEAVE_READY (\d+)\r?\n/)?.[1]);
      if (port && http) done(null, { port, baseUrl: 'http://127.0.0.1:' + http });
    });
  });
}

export async function startSpringFixture() {
  const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'weave-v8-spring-')));
  const cwd = path.join(sandbox, 'spring-refund');
  let vm;
  async function close() {
    if (vm?.pid && vm.exitCode === null && !vm.signalCode) {
      await new Promise(resolve => {
        const timer = setTimeout(() => vm.kill('SIGKILL'), 4000);
        vm.once('exit', () => { clearTimeout(timer); resolve(); });
        vm.kill();
      });
    }
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    const { JAVA_HOME, PATH, HOME, SystemRoot, TEMP, TMP } = process.env;
    const env = { JAVA_HOME, PATH, HOME, SystemRoot, TEMP, TMP };
    await cp(fileURLToPath(new URL('./project', import.meta.url)), cwd, { recursive: true });
    const classpath = await compile(cwd, env);
    const source = await readFile(path.join(cwd, relative), 'utf8');
    const line = 1 + source.split('\n').findIndex(line => line.trim() === 'if (amount > available) {');
    const overloadLine = 1 + source.split('\n').findIndex(line => line.trim() === 'return "REVIEW_REQUIRED";');
    if (!line || !overloadLine) throw new Error('Spring fixture is missing the breakpoint line');
    vm = spawn('java', ['-Xmx192m', '-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=127.0.0.1:0',
      '-cp', classpath, 'qa.refund.RefundApplication'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const { port, baseUrl } = await listen(vm);
    async function request(route, method) {
      const response = await fetch(baseUrl + route, { method, signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error('Spring endpoint returned ' + response.status);
      return response;
    }
    return {
      cwd, port, baseUrl, file: relative, line, overloadLine, source, classpath, mainClass: replay.main, close,
      async refund(amount = 80, orderId = 'ORD-1024') {
        const query = new URLSearchParams({ amount, orderId });
        return (await request('/refund?' + query, 'POST')).text();
      },
      async review() { return (await request('/refund-long?orderId=ORD-1024&amount=80', 'POST')).text(); },
      async stats() { return (await request('/stats', 'GET')).json(); },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
