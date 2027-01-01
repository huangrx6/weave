const fs = require('node:fs/promises');
const path = require('node:path');
const { inflateRawSync } = require('node:zlib');
const { readNamedSecrets } = require('../secrets/index.cjs');

function normalizeJavaOptions(value) {
  const vmArgs = value.vmArgs === undefined ? [] : value.vmArgs;
  if (!Array.isArray(vmArgs) || vmArgs.length > 128) throw new Error('最多可填写 128 个 JVM 参数');
  const options = {
    vmArgs: vmArgs.map(arg => {
      if (typeof arg !== 'string' || arg.length > 4096 || /[\0\r\n]/.test(arg) || !arg.trim().startsWith('-')) {
        throw new Error('JVM 参数应以 - 开头，每行一个');
      }
      const option = arg.trim();
      if (/^(-jar|-m|--module|--source|-cp|--class-path|-classpath)(?:[=\s]|$)/i.test(option)) {
        throw new Error('JVM 参数不能更换 Java 入口或类路径');
      }
      return option;
    }),
  };
  if ([...options.vmArgs, ...value.args].some(arg => /jasypt[._-]encryptor[._-]password/i.test(arg))) {
    throw new Error('请通过密钥管理或本机环境变量提供 Jasypt 口令');
  }
  if (value.jasyptSecretName !== undefined) {
    if (typeof value.jasyptSecretName !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(value.jasyptSecretName)) {
      throw new Error('Jasypt 密钥名称无效');
    }
    options.jasyptSecretName = value.jasyptSecretName;
  }
  return options;
}

async function javaEnvironment(config, database) {
  const name = config.jasyptSecretName;
  if (!name) return;
  // Resolve only the explicitly selected reference, never a key inferred from the project.
  const values = await readNamedSecrets([name], database).catch(() => {
    throw new Error('无法读取 Jasypt 密钥，请检查「密钥管理」和本机安全存储。');
  });
  if (/[\0\r\n]/.test(values[name])) throw new Error('Jasypt 密钥不能包含换行或空字符。');
  return { JASYPT_ENCRYPTOR_PASSWORD: values[name] };
}

// Maven and Gradle normally place the manifest first, after an optional META-INF/
// directory. Probe only the archive prefix, never extract entries or invoke Java.
// Nonstandard JARs remain selectable manually.
const PROBE_LIMIT = 64 * 1024;
const MANIFEST = 'META-INF/MANIFEST.MF';
async function hasMainClass(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(PROBE_LIMIT), 0, PROBE_LIMIT, 0);
    const prefix = buffer.subarray(0, bytesRead);
    const header = prefix.indexOf(MANIFEST) - 30;
    if (header < 0 || prefix.readUInt32LE(header) !== 0x04034b50 || prefix.readUInt16LE(header + 26) !== MANIFEST.length) return false;
    const method = prefix.readUInt16LE(header + 8);
    const start = header + 30 + MANIFEST.length + prefix.readUInt16LE(header + 28);
    let content;
    if (method === 0) content = prefix.subarray(start, start + prefix.readUInt32LE(header + 18));
    else if (method === 8) content = inflateRawSync(prefix.subarray(start), { maxOutputLength: PROBE_LIMIT });
    else return false;
    return /^Main-Class: +\S/im.test(content.toString('utf8').split(/\r?\n\r?\n/, 1)[0]);
  } finally { await handle.close(); }
}

async function executableJars(cwd, maven) {
  const output = maven ? 'target' : 'build/libs';
  const jars = [];
  let dir = cwd;
  try {
    for (const folder of output.split('/')) {
      dir = path.join(dir, folder);
      if (!(await fs.lstat(dir)).isDirectory()) return [];
    }
    let scanned = 0, probes = 0;
    for await (const entry of await fs.opendir(dir)) {
      if (++scanned > 64 || probes >= 8) break;
      if (!entry.isFile() || !/\.jar$/i.test(entry.name) || /-(?:sources|javadoc|tests|plain)\.jar$/i.test(entry.name)) continue;
      probes++;
      if (await hasMainClass(path.join(dir, entry.name)).catch(() => false)) jars.push(output + '/' + entry.name);
    }
  } catch { /* Missing build output is normal before packaging. */ }
  return jars.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

module.exports = { executableJars, normalizeJavaOptions, javaEnvironment };
