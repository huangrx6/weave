const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { javaEnvironment } = require('./java-jar.cjs');
const { prepareSpringBuild } = require('./spring-build.cjs');

// Use the same classpath and JVM options for Run and Debug. Only the application
// gets the selected secret, never a build tool, compiler, argfile, or JDI helper.
async function prepareSpringLaunch({ root, config, database, spawn, log, signal }) {
  const result = await prepareSpringBuild({ root, config, spawn, log, signal });
  signal.throwIfAborted();
  const env = Object.fromEntries(config.env.map(line => {
    const i = line.indexOf('=');
    return [line.slice(0, i), line.slice(i + 1)];
  }));
  Object.assign(env, await javaEnvironment(config, database));
  signal.throwIfAborted();
  const args = [...config.vmArgs];
  if (config.profiles) args.push('-Dspring.profiles.active=' + config.profiles);
  if (config.port) args.push('-Dserver.port=' + config.port);
  const classpath = result.classpath.join(path.delimiter);
  if (!classpath || /[\0\r\n]/.test(classpath)) throw new Error('构建工具未返回有效的运行时类路径');
  let tmp;
  function dispose() {
    if (!tmp) return;
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 2 }); }
    catch { log('无法清理 Java 临时类路径文件。\n'); }
    tmp = undefined;
  }
  try {
    // Large dependency graphs can exceed the platform's command-line limit.
    if (Buffer.byteLength(classpath) > 16000) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-spring-cp-'));
      const file = path.join(tmp, 'classpath.args');
      fs.writeFileSync(file, '-classpath ' + JSON.stringify(classpath) + '\n', { mode: 0o600 });
      args.push('@' + file);
    } else args.push('-classpath', classpath);
    args.push(config.mainClass, ...config.args);
    log('\n启动 ' + config.mainClass + (config.profiles ? ' · ' + config.profiles : '') + '\n');
    return { exe: config.runtime || 'java', args, env, sourceRoots: result.sourceRoots, dispose };
  } catch (error) { dispose(); throw error; }
}

module.exports = { prepareSpringLaunch };
