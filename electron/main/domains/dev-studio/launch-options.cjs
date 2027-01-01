// Stored launch settings are renderer-visible. Only ordinary, non-secret
// application variables belong here. Keep launcher and debugger controls private.
// A launcher-specific key can be ordinary application data in another
// runtime (for example ENV=test in an existing Spring service).
const RESERVED_ENV = /^(?:__PROTO__|PATH|LD_PRELOAD|DYLD_INSERT_LIBRARIES)$/i;
const JAVA_ENV = /^(?:_?JAVA_OPTIONS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH|JAVA_HOME)$/i;
const LAUNCHER_ENV = {
  command: /^(?:BASH_ENV|ENV|ZDOTDIR)$/i,
  node: /^(?:NODE_OPTIONS|NODE_INSPECT_RESUME_ON_START)$/i,
  electron: /^(?:NODE_OPTIONS|NODE_INSPECT_RESUME_ON_START|ELECTRON_.*)$/i,
  java: JAVA_ENV, 'java-jar': JAVA_ENV, 'spring-boot': JAVA_ENV,
};
const PRIVATE_KEY = /password|passwd|secret|token|(?:api|private|access|auth)[._-]?key|credential|cookie|authorization/i;
const PRIVATE_VALUE = /:\/\/[^/\s]*:[^/\s]*@|(?:password|passwd|secret|token|(?:api|private|access|auth)[._-]?key|credential|cookie|authorization)\s*[:=]/i;

function normalizeEnvironment(kind, value, port) {
  if (!Array.isArray(value) || value.length > 128) throw new Error('最多可填写 128 个环境变量');
  if (value.length && ['browser', 'java-attach', 'group'].includes(kind)) {
    throw new Error('请在独立的服务配置中设置环境变量');
  }
  const names = new Set();
  return value.map(line => {
    if (typeof line !== 'string' || line.length > 4096 || /[\x00-\x1f\x7f]/.test(line) || !/^[A-Za-z_]\w*=/.test(line)) {
      throw new Error('环境变量应为 KEY=value，每行一个');
    }
    const name = line.slice(0, line.indexOf('=')).toUpperCase();
    if (names.has(name)) throw new Error('请移除重复的环境变量');
    if (RESERVED_ENV.test(name) || LAUNCHER_ENV[kind]?.test(name)) throw new Error('请勿覆盖运行时或调试器的保留环境变量');
    if (PRIVATE_KEY.test(name) || PRIVATE_VALUE.test(line)) throw new Error('请移除环境变量中的凭据，使用密钥管理或系统环境');
    if (port && (name === 'PORT' || name === 'SERVER_PORT')) throw new Error('请勿重复指定服务端口');
    names.add(name);
    return line;
  });
}

// Each item must be a complete option. A stand-alone operand or alternate
// entry mode can swallow the following script path (or the debugger bootstrap).
const NODE_FLAG = /^--(?:enable-source-maps|expose-gc|no-warnings|trace-warnings|trace-uncaught|trace-deprecation|no-deprecation|throw-deprecation|preserve-symlinks(?:-main)?|experimental-(?:strip-types|transform-types|vm-modules)|use-system-ca|use-env-proxy|openssl-legacy-provider)$/;
const NODE_VALUE = /^--(?:max-old-space-size|max-semi-space-size|max-http-header-size|stack-trace-limit|stack-size|conditions|dns-result-order|unhandled-rejections|require|import|(?:experimental-)?loader)=.+$/;
const PYTHON_FLAG = /^-(?:B|bb?|E|I|OO?|P|q|s|S|u|vv?|W\S+|X[a-zA-Z_][\w-]*(?:=\S+)?)$/;

function normalizeRuntimeArgs(kind, value) {
  if (!Array.isArray(value) || value.length > 128) throw new Error('最多可填写 128 个运行时选项');
  if (kind !== 'node' && kind !== 'python') throw new Error('仅 Node.js 和 Python 支持运行时选项');
  return value.map(arg => {
    if (typeof arg !== 'string' || arg.length > 4096 || /[\x00-\x1f\x7f]/.test(arg) || PRIVATE_VALUE.test(arg)) {
      throw new Error('请移除运行时选项中的凭据或控制字符');
    }
    const option = arg.trim();
    if (kind === 'node' && !NODE_FLAG.test(option) && !NODE_VALUE.test(option)) {
      throw new Error('不支持该 Node.js 选项，请每行填写一个选项，例如 --max-old-space-size=4096');
    }
    if (kind === 'python' && !PYTHON_FLAG.test(option)) throw new Error('不支持该 Python 选项，请每行填写一个选项，例如 -B 或 -Xdev');
    return option;
  });
}

module.exports = { normalizeEnvironment, normalizeRuntimeArgs };
