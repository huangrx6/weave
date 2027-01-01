require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRun } = require('../../electron/main/domains/dev-studio/process.cjs');

const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const hasJdk = javac.status === 0 && Number((javac.stdout + javac.stderr).match(/javac (\d+)/)?.[1]) >= 11;

async function until(predicate) {
  const deadline = Date.now() + 20_000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail('等待本机 JVM 断点超时');
    await delay(25);
  }
}

test('JDI 附加时按目标 JVM 的工作目录解析运行类路径，保持顺序且不进入状态或日志', { skip: !hasJdk }, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-private-classpath-')));
  const cwd = path.join(root, 'server');
  const classes = path.join(root, 'service/target/classes');
  const dependency = path.join(root, 'private-libs 测试');
  const file = 'service/src/main/java/example/Compute.java';
  let vm, run;
  t.after(async () => {
    await run?.stop();
    if (vm?.pid && vm.exitCode === null && !vm.signalCode) {
      const done = once(vm, 'close');
      vm.kill();
      await done;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const dir of [cwd, dependency, classes, path.dirname(path.join(root, file))]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(root, file), [
    'package example;',
    'public class Compute {',
    '  public static void main(String[] args) {',
    '    int amount = 80;',
    '    System.out.println(amount);',
    '  }',
    '}',
  ].join('\n'));
  const build = spawnSync('javac', ['-g', '-proc:none', '-d', classes, file], { cwd: root });
  assert.equal(build.status, 0, String(build.stderr));

  let output = '';
  vm = spawn('java', ['-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:0',
    '-cp', [dependency, '../service/target/classes'].join(path.delimiter), 'example.Compute'], { cwd });
  vm.stdout.on('data', text => { output += text; });
  await until(() => /address: \d+/.test(output));
  const port = Number(output.match(/address: (\d+)/)[1]);
  const points = [{ path: file, line: 5 }];
  const config = { kind: 'java-attach', id: 'qa', name: 'Java', dir: '.', port, args: [] };
  const subscriptions = [];
  run = createRun({ root, config, debug: true, assertRoot() {}, getPoints: () => points,
    changed() { subscriptions.push(JSON.stringify(run.snapshot())); } });
  assert.deepEqual(run.getJavaClasspath(), []);
  assert.ok(await run.start());
  await until(() => run.data.state === 'paused');
  assert.equal(run.data.capture.locals.find(item => item.name === 'amount').value, 80);
  const paths = run.getJavaClasspath();
  assert.deepEqual(paths, [dependency, classes]);
  paths.length = 0;
  assert.deepEqual(run.getJavaClasspath(), [dependency, classes]);
  await run.control('resume');
  await until(() => vm.exitCode === 0);
  await run.stop();
  assert.deepEqual(run.getJavaClasspath(), []);
  assert.doesNotMatch(JSON.stringify([run.data, run.snapshot(), subscriptions]),
    /weave-private-classpath-|private-libs|javaClasspath/);
});
