const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { bridge } = require('./debug-bridge.cjs');

async function startPython(context) {
  const { spawn, config, root, entry } = context;
  // Read through Electron fs so packaged apps don't need an unpacked helper.
  const source = fs.readFileSync(path.join(__dirname, 'debug-python.py'), 'utf8');
  const exe = config.runtime || (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(exe, [...(config.runtimeArgs || []), '-u', '-c', source, root, entry, ...config.args], { silent: true });
  await once(child, 'spawn');
  return bridge({
    ...context, child, encode: points => JSON.stringify(points),
    resolve(file) { return context.relative(path.resolve(root, file)); },
  });
}

module.exports = { startPython };
