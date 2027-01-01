const { Worker, isMainThread, parentPort } = require('node:worker_threads');

// TypeScript is loaded on demand. Reuse its parser during a slider gesture,
// then give the heap back rather than keeping a language server per project.
if (!isMainThread) {
  const { trialJS } = require('./trial-js.cjs');
  parentPort.on('message', ({ id, batch }) => {
    parentPort.postMessage({ id, results: batch.map(trialJS) });
  });
}

let worker, idle, sequence = 0;
const pending = new Map();

function release() {
  const current = worker;
  worker = undefined;
  clearTimeout(idle);
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.reject(new Error('试算超时或超过资源限制，请缩小输入'));
  }
  pending.clear();
  if (current) void current.terminate();
}

function trialScript(batch) {
  clearTimeout(idle);
  if (!worker) {
    const current = new Worker(__filename, {
      execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    });
    worker = current;
    current.on('message', ({ id, results }) => {
      const item = pending.get(id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(id);
      item.resolve(results);
      if (!pending.size) idle = setTimeout(release, 12000).unref();
    });
    const closed = () => { if (worker === current) release(); };
    current.once('exit', closed);
    current.once('error', closed);
    current.unref();
  }
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject, timer: setTimeout(release, 5000) });
    worker.postMessage({ id, batch });
  });
}

module.exports = { trialScript, release };
