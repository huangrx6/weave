const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, createHash } = require('node:crypto');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');
const { redact } = require('./output.cjs');

const sandbox = '/usr/bin/sandbox-exec';
const configFile = 'src/test/resources/weave-replay.json';
const basePolicy = `(version 1)
(deny default)
(allow process-exec (literal (param "JAVA")))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* file-read-data (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/private/var/db/timezone") (subpath "/Library/Java") (subpath (param "JDK")) (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/null"))
(allow file-read* file-read-data file-write* (subpath (param "WORK")))
(allow file-write-data (literal "/dev/null"))
(deny network*)
(allow file-read-data (literal "/") (literal "/dev/fd") (literal "/dev/zero"))`;

async function javaHome() {
  let home = process.env.JAVA_HOME;
  if (!home) {
    // Finder may omit shell PATH. Skip the system java launcher stub.
    const dirs = [...(process.env.PATH || '').split(path.delimiter),
      path.join(os.homedir(),'.sdkman/candidates/java/current/bin'),'/opt/homebrew/bin','/usr/local/bin'];
    for (const dir of dirs) {
      if (!path.isAbsolute(dir)) continue;
      const bin = await fs.promises.realpath(path.join(dir,'java')).catch(()=>null);
      if (!bin) continue;
      const candidate = path.dirname(path.dirname(bin));
      if (fs.existsSync(path.join(candidate,'lib','modules'))) { home = candidate; break; }
    }
    if (!home) {
      try { home = (await promisify(execFile)('/usr/libexec/java_home', [], {timeout:3000})).stdout.trim(); }
      catch { throw Error('找不到用于隔离回放的本机 JDK，请检查 JAVA_HOME'); }
    }
  }
  const jdk = await fs.promises.realpath(home);
  if (jdk === '/' || jdk === os.homedir() || !fs.existsSync(path.join(jdk,'lib','modules'))) throw Error('请选择完整 JDK');
  return jdk;
}

const changed = '测试配置或构建已变化，请重新核对';

async function artifact(file) {
  const stat = await fs.promises.lstat(file);
  if (stat.isSymbolicLink() || await fs.promises.realpath(file) !== file) throw Error(changed);
  return [file,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
}

async function resolveArtifact(root,item) {
  if (typeof item !== 'string' || !item || item.length > 1024 || /[:*\x00-\x1f]/.test(item)) throw Error('请使用明确的测试构建产物路径');
  const file = await fs.promises.realpath(path.resolve(root,item));
  if (/[:*\x00-\x1f]/.test(file)) throw Error('测试产物路径无效');
  const rel = path.relative(root,file);
  const stat = await fs.promises.stat(file);
  const jar = stat.isFile() && file.endsWith('.jar');
  if (jar && ['.m2/repository','.gradle/caches/modules-2/files-2.1'].some(dir =>
    file.startsWith(path.join(os.homedir(),dir) + path.sep))) return file;
  if (rel.startsWith('..') || !/(^|\/)(target|build)\//.test(rel)) throw Error('仅允许项目构建目录和本机 Maven / Gradle 依赖 JAR');
  assertNotProtected(file,{projectRoot:root});
  if (jar || (stat.isDirectory() &&
    /(?:^|\/)(?:target\/(?:test-)?classes|build\/classes\/(?:java|kotlin)\/(?:test|main))$/.test(rel))) return file;
  throw Error('请指定已编译的测试 classes 或依赖 JAR');
}

async function prepareReplay(root,snapshot,inputs,options={}) {
  if (process.platform !== 'darwin' || !fs.existsSync(sandbox)) throw Error('本机缺少已验证的隔离环境，仅支持本地试算');
  root = await fs.promises.realpath(root);
  const manifest = await fs.promises.lstat(path.join(root,configFile)).catch(e=>{
    if (e.code !== 'ENOENT') throw e;
  });
  if (!manifest) return require('./replay-auto.cjs').autoPlan(root,snapshot,inputs,options,{
    resolveArtifact,scanClasses,artifact,javaHome,
  });
  const target = workspaceFile(root,configFile);
  assertNotProtected(target,{projectRoot:root});
  const config = await artifact(target);
  if (target !== path.join(root,configFile) || !fs.statSync(target).isFile() || config[2] > 65536) throw Error('回放配置文件过大或无效');
  let spec;
  try { spec = JSON.parse(await fs.promises.readFile(target,'utf8')); }
  catch { throw Error('请检查测试回放的 JSON 配置'); }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) ||
    (spec.name !== undefined && typeof spec.name !== 'string')) throw Error('无效的测试回放配置');
  const {owner,method,descriptor} = snapshot;
  if (spec.targets !== undefined) {
    if (!Array.isArray(spec.targets) || spec.targets.length > 128) throw Error('请检查回放目标列表');
    const matches = spec.targets.filter(t => t && t.owner === owner && t.method === method && t.descriptor === descriptor);
    if (matches.length !== 1) throw Error('请为此方法签名配置唯一的回放目标');
    spec = { ...spec, ...matches[0] };
  }
  if (!owner || !method || !descriptor || owner !== spec.owner || method !== spec.method || descriptor !== spec.descriptor) {
    throw Error('配置的测试入口与暂停方法签名不匹配');
  }
  const {main,classpath} = spec;
  if (typeof main !== 'string' || !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(main)
    || !Array.isArray(classpath) || !classpath.length || classpath.length > 256) throw Error('无效的测试入口或 classpath');
  const paths = await Promise.all(classpath.map(item => resolveArtifact(root,item)));
  const artifacts = [config,...await Promise.all(paths.map(artifact))];
  const {digest,classes} = await scanClasses(paths);
  if (![main,owner].every(name=>classes.has(name.replaceAll('.','/')+'.class'))) throw Error('请先编译测试入口和暂停方法所在模块');
  const token = randomUUID();
  const preview = {token,main,owner,method,descriptor,name:redact(String(spec.name || main)).slice(0,120),
    modules:paths.filter(file=>!file.endsWith('.jar')).map(file=>redact(path.relative(root,file))),
    config:configFile,entries:paths.length,origin:snapshot.fromEntry?'入口值':'暂停值'};
  return {token,preview,inputs,paths,jdk:await javaHome(),expires:Date.now()+60000,artifacts,digest};
}

// Directory mtimes miss edits to existing (especially nested) classes. Hash the
// same ordered names and bytes at confirmation and staging. Never reopen a file
// to copy it after checking it. Ignore application properties and other resources.
async function scanClasses(sources,destination,signal,classFiles) {
  const hash = createHash('sha256');
  const classes = new Set(), paths = [];
  let files = 15000, bytes = 64*1024*1024;

  async function walk(source,output,relative,depth) {
    signal?.throwIfAborted();
    if (depth > 32) throw Error('构建目录过深');
    if (await fs.promises.realpath(source) !== source) throw Error(changed);
    if (output) await fs.promises.mkdir(output);
    const entries = [];
    for await (const item of await fs.promises.opendir(source)) {
      if (--files < 0 || item.isSymbolicLink()) throw Error('构建目录过大或包含符号链接');
      if (item.isDirectory() || (item.isFile() && item.name.endsWith('.class'))) entries.push(item);
    }
    entries.sort((a,b)=>a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const item of entries) {
      signal?.throwIfAborted();
      const file = path.join(source,item.name), dest = output && path.join(output,item.name);
      const name = path.join(relative,item.name);
      if (item.isDirectory()) {
        await walk(file,dest,name,depth+1);
        continue;
      }
      const input = await fs.promises.open(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      let copy;
      try {
        const stat = await input.stat();
        if (!stat.isFile()) throw Error(changed);
        if ((bytes -= stat.size) < 0) throw Error('回放的 class 文件超过 64 MB');
        if (dest) copy = await fs.promises.open(dest,'wx',0o600);
        if (classFiles && classes.has(name)) throw Error('存在重复的已编译类，无法确认实际实现');
        classes.add(name);
        const parts = classFiles ? [] : undefined;
        hash.update(file + '\0' + stat.size + '\0');
        let remaining = stat.size;
        for await (const chunk of input.createReadStream({autoClose:false,signal})) {
          if ((remaining -= chunk.length) < 0) throw Error(changed);
          hash.update(chunk);
          parts?.push(chunk);
          if (copy) await copy.writeFile(chunk);
        }
        if (remaining) throw Error(changed);
        if (classFiles) classFiles.set(name,Buffer.concat(parts));
      } finally {
        await Promise.all([input.close(),copy?.close()]);
      }
    }
  }

  for (const source of sources) {
    const output = destination && path.join(destination,'cp'+paths.length);
    if (!source.endsWith('.jar')) await walk(source,output,'',0);
    paths.push(source.endsWith('.jar') ? source : output);
  }
  return {paths,classes,digest:hash.digest('hex')};
}

function runCase(plan,paths,work,args,signal) {
  const {jdk,preview:{main,owner,method,descriptor}} = plan;
  const java = path.join(jdk,'bin/java');
  const {auto,beans,interfaces,stubs} = plan.preview;
  const entry = auto ? ['--source','11',path.join(work,'WeaveSpringReplay.java')] : [main];
  const params = ['-D','JAVA='+java,'-D','JDK='+jdk,'-D','WORK='+work];
  let policy = basePolicy;
  paths.forEach((file,i) => {
    params.push('-D','CP'+i+'='+file);
    const op = file.endsWith('.jar') ? 'literal' : 'subpath';
    policy += '\n(allow file-read* file-read-data ('+op+' (param "CP'+i+'")))';
  });
  return new Promise((resolve,reject) => {
    const child = execFile(sandbox,[...params,'-p',policy,java,
      '-Xmx256m','-XX:-UsePerfData','-XX:ActiveProcessorCount=2','-Dfile.encoding=UTF-8','-Djava.awt.headless=true',
      '-Duser.home='+work,'-Djava.io.tmpdir='+work,'-cp',paths.join(path.delimiter),...entry],
    {cwd:work,env:{HOME:work,TMPDIR:work,LANG:'en_US.UTF-8'},timeout:25000,signal,killSignal:'SIGKILL',maxBuffer:1024*1024},
    (error,stdout) => {
      if (error) return reject(Error(error.killed?'隔离回放超时或已取消':'隔离测试入口启动失败，请检查 JDK、测试类和依赖。未切换到普通进程。'));
      const rows = stdout.split(/\r?\n/).filter(s => s.startsWith('WEAVE_RESULT '));
      try {
        if (rows.length !== 1 || rows[0].length > 32768) throw Error();
        const result = JSON.parse(rows[0].slice(13));
        if (auto && typeof result.problem === 'string') return reject(Error(redact(result.problem).slice(0,240)));
        if (typeof result.value !== 'string' || typeof result.thrown !== 'boolean' ||
          !Array.isArray(result.calls) || result.calls.length > 64 || result.calls.some(x=>typeof x!=='string')) throw Error();
        resolve({...(auto && result.need && {need:require('./replay-auto.cjs').readNeed(result.need)}),
          value:redact(result.value).slice(0,512),thrown:result.thrown,
          calls:result.calls.map(x=>redact(x).slice(0,200))});
      } catch { reject(Error('测试入口未返回有效的 WEAVE_RESULT')); }
    });
    child.stdin.on('error',()=>{});
    const extra = auto ? {beans,interfaces,stubs:Object.fromEntries(stubs.map(s=>[s.key,s.value]))} : {};
    child.stdin.end(JSON.stringify({owner,method,descriptor,args,...extra})+'\n');
  });
}

async function executeReplay(plan,signal) {
  signal.throwIfAborted();
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(),'weave-replay-'));
  try {
    const root = await fs.promises.realpath(temp);
    const {paths,digest} = await scanClasses(plan.paths,root,signal);
    const artifacts = await Promise.all(plan.artifacts.map(row => artifact(row[0])));
    if (digest !== plan.digest || JSON.stringify(artifacts) !== JSON.stringify(plan.artifacts)) throw Error(changed);
    const results = [];
    for (const args of plan.inputs) {
      signal.throwIfAborted();
      const work = await fs.promises.mkdtemp(path.join(root,'run-'));
      if (plan.preview.auto) {
        const helper = await fs.promises.readFile(path.join(__dirname,'WeaveSpringReplay.java'));
        await fs.promises.writeFile(path.join(work,'WeaveSpringReplay.java'),helper,{flag:'wx',mode:0o600});
      }
      results.push(await runCase(plan,paths,work,args,signal));
    }
    return {replay:{base:results[0],current:results[1]}};
  } finally { await fs.promises.rm(temp,{recursive:true,force:true,maxRetries:3}); }
}

module.exports = { prepareReplay,executeReplay };
