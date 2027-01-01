'use strict';

const { randomUUID } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');
const { createSecretRedactor } = require('../secrets/index.cjs');
const { redactString } = require('../logs/index.cjs');

// Session-scoped, bounded live output only. The launch stays in the Durable
// tool journal. Never try to reconnect to, or kill, a PID after a restart.
const MAX_OUTPUT = 64 * 1024;
const processes = new Map();

function displayCommand(command) {
  // User-supplied arguments can contain tokens or whole inline scripts.
  const [program, arg, script] = command.trim().split(/\s+/, 3);
  if (!/^[\w.-]+$/.test(program)) return '后台命令';
  if (/^(npm|pnpm|yarn|bun)$/.test(program)) {
    const name = arg === 'run' ? script : arg;
    if (/^[a-zA-Z][\w:.-]{0,40}$/.test(name || '')) return [program, arg === 'run' && 'run', name].filter(Boolean).join(' ');
  }
  if (program === 'node' && arg === '--test') return 'node --test';
  return program.slice(0, 64);
}

function owned(threadId, id) {
  const job = processes.get(id);
  if (!job || job.info.threadId !== threadId) throw new Error('此会话中没有该后台进程。');
  return job;
}

function list(threadId) {
  return [...processes.values()].filter(job => job.info.threadId === threadId).reverse().map(job => ({ ...job.info }));
}

function read(threadId, id) {
  const job = owned(threadId, id);
  return { ...job.info, output: redactString(job.output), truncated: job.truncated };
}

function stop(threadId, id) {
  const { info, controller } = owned(threadId, id);
  if (info.status === 'running') {
    info.status = 'stopping';
    controller.abort();
  }
  return { ...info };
}

function active(scope) {
  return Boolean(scope) && [...processes.values()].some(job => job.controller && (job.info.threadId === scope || job.roomId === scope));
}

function trimHistory() {
  const counts = new Map();
  let total = 0;
  const history = [...processes.values()].filter(job => !job.controller).reverse()
    .sort((a, b) => b.info.endedAt - a.info.endedAt);
  for (const { info } of history) {
    const count = (counts.get(info.threadId) || 0) + 1;
    counts.set(info.threadId, count);
    if (count > 8 || ++total > 64) processes.delete(info.id);
  }
}

function start({ threadId, roomId, command, mask = createSecretRedactor(), execute }) {
  const running = [...processes.values()].filter(job => job.controller);
  if (running.length >= 32 || running.filter(job => job.info.threadId === threadId).length >= 8) {
    throw new Error('后台进程数量已达上限，请先停止不再需要的进程。');
  }
  const controller = new AbortController();
  const info = {
    id: randomUUID(), threadId, title: displayCommand(redactString(mask.redact(command))),
    status: 'running', startedAt: Date.now(),
  };
  const job = { info, controller, roomId, output: '', truncated: false };
  processes.set(info.id, job);

  let skipLine = false;
  function output(chunk, final = false) {
    // Credentials can span stream chunks. Scrub before trimming the ring,
    // as cutting a secret first would leave a readable suffix in the tail.
    const text = stripVTControlCharacters(chunk);
    // A server often prints a short startup line and then goes quiet. If
    // credentials are single-line, a newline safely flushes the partial tail.
    const split = mask.singleLine ? text.lastIndexOf('\n') + 1 : 0;
    let safe = (split ? mask.push(text.slice(0, split), true) : '') + mask.push(text.slice(split), final);
    if (skipLine) {
      const end = safe.indexOf('\n');
      if (end < 0) return;
      skipLine = false;
      safe = safe.slice(end + 1);
    }
    job.output += safe;
    if (job.output.length > MAX_OUTPUT) {
      const newline = job.output.indexOf('\n', job.output.length - MAX_OUTPUT);
      skipLine = newline < 0;
      job.output = newline < 0 ? '' : job.output.slice(newline + 1);
      job.truncated = true;
    }
  }
  job.done = (async () => {
    try {
      const result = await execute(controller.signal, chunk => output(chunk));
      if (result.ok) {
        info.exitCode = result.value.exitCode;
        info.status = info.exitCode === 0 ? 'completed' : 'failed';
        if (info.exitCode !== 0) info.reason = '退出码 ' + info.exitCode;
      } else if (result.error.code === 'aborted' && controller.signal.aborted) {
        info.status = 'stopped';
      } else {
        info.status = 'failed';
        info.reason = result.error.code === 'timeout' ? '执行超时' : '后台命令执行失败';
      }
    } catch {
      info.status = controller.signal.aborted ? 'stopped' : 'failed';
      if (info.status === 'failed') info.reason = '后台命令执行失败';
    } finally {
      output('', true);
      info.endedAt = Date.now();
      job.controller = undefined;
      trimHistory();
    }
  })();
  return { ...info };
}

async function dispose(threadId) {
  const jobs = [...processes.values()].filter(job => !threadId || job.info.threadId === threadId);
  for (const job of jobs) job.controller?.abort();
  await Promise.all(jobs.map(job => job.done));
  for (const job of jobs) processes.delete(job.info.id);
}

module.exports = { backgroundProcesses: { start, list, read, stop, active, dispose } };
