const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { discoverBeans } = require('./replay-beans.cjs');
const { redact } = require('./output.cjs');

// Only consult artifacts observed through JDI. Do not run Maven/Gradle,
// read project resources, infer versions from filenames in a cache, or
// accept extra search paths from the renderer.
async function runtimePaths(root,classpath,resolveArtifact) {
  const paths = new Set();
  for (const raw of classpath || []) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw) || /[:*\x00-\x1f]/.test(raw)) continue;
    const jar = raw.endsWith('.jar');
    if (!jar && !/(?:\/target\/(?:test-)?classes|\/build\/classes\/(?:java|kotlin)\/(?:main|test))\/?$/.test(raw)) continue;
    const filename = await fs.promises.realpath(raw).catch(()=>null);
    if (!filename || filename !== raw.replace(/\/$/,'')) throw Error('运行类路径已变化或包含链接，请重新启动调试');
    try {
      paths.add(await resolveArtifact(root,filename));
    } catch {
      // A non-default Maven repository must have the exact on-disk
      // group/artifact/version layout, including the adjacent Maven POM.
      const [artifact,version,name] = filename.split('/').slice(-3);
      const prefix = artifact + '-' + version;
      const pom = path.join(path.dirname(filename),prefix + '.pom');
      if (!jar || !name.startsWith(prefix) || !/^[\w.-]+$/.test(name) ||
          !/\/(?:maven-repository|\.m2\/repository|repository)\//.test(filename) ||
          !(await fs.promises.lstat(pom).catch(()=>null))?.isFile() ||
          !(await fs.promises.lstat(filename)).isFile()) throw Error('运行类路径包含未授权的构建目录或依赖，请配置测试入口');
      paths.add(filename);
    }
    if (paths.size > 256) throw Error('类路径超过 256 项，请使用精简的测试入口');
  }
  return Array.from(paths);
}

function graph(snapshot,files) {
  const full = discoverBeans(snapshot,files);
  // A service which delegates to an external mapper cannot reliably rebuild
  // an ORM query. Isolate it at the nearest application interface instead.
  if (full.interfaces.length && full.beans.length > 1) {
    const cut = discoverBeans({...snapshot,isolateInterfaces:true},files);
    if (cut.beans.length < full.beans.length) return cut;
  }
  return full;
}

async function autoPlan(root,snapshot,inputs,options,helpers) {
  const {owner,method,descriptor} = snapshot;
  if (!owner || !method || !descriptor || !options.classpath?.length) {
    throw Error('未取得运行类路径，请附加到本机 Spring Boot JVM 后重新采集，或配置测试入口');
  }
  const paths = await runtimePaths(root,options.classpath,helpers.resolveArtifact);
  const jars = paths.filter(file=>file.endsWith('.jar')).map(file=>path.basename(file));
  const spring = jars.find(name=>/^spring-boot-\d.*\.jar$/.test(name));
  if (!spring || !jars.some(name=>/^spring-context-\d/.test(name))) {
    throw Error('未发现展开的 Spring Boot 运行类路径，请用 IDE 或构建工具的 classes 模式启动，或配置测试入口');
  }
  if (!jars.some(name=>/^jackson-databind-[23]\./.test(name))) throw Error('自动回放需要 Jackson Databind 2 或 3，请配置测试入口');
  const artifacts = await Promise.all(paths.map(helpers.artifact));
  const files = new Map();
  const {digest} = await helpers.scanClasses(paths,undefined,options.signal,files);
  const {beans,interfaces,edges} = graph(snapshot,files);
  const stubs = [];
  for (const entry of options.stubs || []) {
    const need = options.needs?.get(entry?.key);
    if (!need || typeof entry.value !== 'string' || entry.value.length > 2048 || redact(entry.value) !== entry.value ||
        stubs.length >= 16 || stubs.some(item=>item.key === entry.key)) throw Error('请核对本次采集的依赖返回值');
    stubs.push({...need,value:entry.value});
  }
  const token = randomUUID();
  const preview = {token,auto:true,main:'WeaveSpringReplay',owner,method,descriptor,
    name:'Spring Boot ' + spring.slice(12,-4) + ' · 自动生成',config:'临时配置',entries:paths.length,
    modules:paths.filter(file=>!file.endsWith('.jar')).map(file=>redact(path.relative(root,file))),
    beans,interfaces,edges,stubs,origin:snapshot.fromEntry?'入口值':'暂停值'};
  return {token,preview,inputs,paths,jdk:await helpers.javaHome(),expires:Date.now()+60000,artifacts,digest};
}

function readNeed(need) {
  if (!need || typeof need.key !== 'string' || !/^[\w-]{43}$/.test(need.key) ||
      typeof need.label !== 'string' || need.label.length > 180 || redact(need.label) !== need.label ||
      typeof need.type !== 'string' || !/^\w{1,32}$/.test(need.type)) throw Error('无效的依赖响应请求');
  return {key:need.key,label:need.label,type:need.type};
}

module.exports = {autoPlan,readNeed};
