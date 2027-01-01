'use strict';

const { execFile, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createTailBuffer, DETACHED_SPAWN, killProcessTree } = require('./engines/adapters/process-utils.cjs');

// Verification often runs a shell, package manager and test runner. Keep the
// candidate locked until the stopped command has actually relinquished it.
async function terminate(child) {
  if (!child.pid) return;
  if (!DETACHED_SPAWN) {
    await new Promise(resolve => {
      execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => {
        if (error) child.kill();
        resolve();
      });
    });
    return;
  }
  // A shell can close its pipes before its workers exit. SIGKILL also returns
  // before the kernel has reaped the group, so probe after both signals.
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    killProcessTree(child, signal);
    for (let i = 0; i <= 20; i++) {
      if (i) await delay(40);
      try { process.kill(-child.pid, 0); } catch (error) {
        if (error.code === 'ESRCH') return;
      }
    }
  }
}

async function runCheckCommand(shell, args, { cwd, env, timeout, signal, outputLimit }) {
  signal.throwIfAborted();
  const stdout = createTailBuffer(outputLimit * 2);
  const stderr = createTailBuffer(outputLimit * 2);
  const child = spawn(shell, args, {
    env, cwd, detached: DETACHED_SPAWN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8').on('data', stdout.push);
  child.stderr.setEncoding('utf8').on('data', stderr.push);
  let stopping, error;
  const stop = () => { stopping ??= terminate(child); };
  const timer = timeout > 0 ? setTimeout(stop, timeout) : undefined;
  signal.addEventListener('abort', stop, { once: true });
  try {
    const code = await new Promise(resolve => {
      child.once('error', cause => { error = cause; });
      child.once('close', resolve);
    });
    await stopping;
    signal.throwIfAborted();
    if (error) throw error;
    if (stopping || code !== 0) {
      const message = stopping ? '验证命令执行超时。' : '验证命令执行失败。';
      throw Object.assign(new Error(message), { code: code || 1, stdout: stdout.toString(),
        stderr: stopping ? stderr.toString() + '\n' + message : stderr.toString() });
    }
    return { stdout: stdout.toString(), stderr: stderr.toString() };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

module.exports = { runCheckCommand };
