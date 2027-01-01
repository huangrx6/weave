'use strict';

const { conversationConnection } = require('../connection.cjs');
const { spawn } = require('node:child_process');
const { cliEnvironment, resolveEngineBinary } = require('../discovery.cjs');
const { redactString } = require('../../../logs/index.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const { DETACHED_SPAWN, createTailBuffer, killProcessTree } = require('./process-utils.cjs');

const MAX_PTY_OUTPUT_CHARS = 196_608;

/**
 * Text-mode conversation turns for terminal-oriented CLIs without a stream
 * adapter. Interactive TTY sessions are managed by team-thread-terminal.
 */

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function buildTerminalCliArgs(spec, { bot, prompt, overlay }) {
  const model = String(bot?.engineModel || '').trim();
  const customArgs = Array.isArray(bot?.customEngine?.args) ? bot.customEngine.args : [];
  const extraOverlayArgs = Array.isArray(overlay?.extraArgs) ? overlay.extraArgs : [];

  if (spec.id === 'kiro-cli') {
    const args = ['chat', '--no-interactive'];
    if (model) args.push('--model', model);
    const effort = bot?.engineReasoning;
    if (effort && effort !== 'default' && spec.reasoningLevels.includes(effort)) args.push('--effort', effort);
    if (bot?.enginePermissionMode === 'full_auto') args.push('--trust-all-tools');
    // A cwd-wide --resume could pick another room member's last conversation.
    return [...args, ...extraOverlayArgs, ...customArgs, '--', prompt];
  }

  if (spec.id === 'aider') {
    const args = [...(bot?.enginePermissionMode === 'full_auto' ? ['--yes'] : []), '--message', prompt];
    if (model) args.push('--model', model);
    args.push(...customArgs);
    return args;
  }

  if (customArgs.length) {
    const mapped = customArgs.map((arg) => arg.replace(/\{\{prompt\}\}/g, () => prompt));
    if (!customArgs.some((arg) => arg.includes('{{prompt}}'))) mapped.push(prompt);
    return [...extraOverlayArgs, ...mapped];
  }

  return [...extraOverlayArgs, prompt];
}

async function executePtyAdapter({
  task,
  bot,
  worktreeInfo,
  prompt,
  overlay,
  signal,
  onTranscriptUpdate,
}) {
  if (task?.fileAccess === 'read-only') throw new Error('终端模式无法保证只读。');
  const { spec, probe, env } = await resolveEngineBinary(bot.engineId, bot.customEngine);
  if (!probe.available || !probe.binaryPath) {
    throw new Error(`未检测到 CLI「${spec.name}」，请先安装（${spec.installHint}）`);
  }

  const args = buildTerminalCliArgs(spec, { bot, prompt, overlay });
  const childEnv = {
    ...env,
    TERM: 'xterm-256color',
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const connection = await conversationConnection(spec, bot, childEnv, probe);
  const startedAt = Date.now();
  const userText = (typeof task?.displayText === 'string' ? task.displayText : String(prompt || '')).slice(0, 8_000);
  const outputBuf = createTailBuffer(MAX_PTY_OUTPUT_CHARS, '');
  const errorBuf = createTailBuffer(4_096, '');

  const buildTranscript = () => {
    const output = stripAnsi(connection.redactor?.redact(outputBuf.toString()) ?? outputBuf.toString()).trim().slice(-16_000);
    return [
      { role: 'user', content: [{ type: 'text', text: userText }], timestamp: startedAt },
      ...(output ? [{ role: 'assistant', content: [{ type: 'text', text: output }], timestamp: Date.now() }] : []),
    ];
  };

  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(probe.binaryPath, args, {
      cwd: worktreeInfo.cwd,
      env: cliEnvironment(probe, connection.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_SPAWN,
      windowsHide: true,
    });

    let settled = false;
    let killTimer = null;
    const updates = createStreamUpdates(250, () => onTranscriptUpdate?.(buildTranscript()));
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      updates.flush();
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const onAbort = () => {
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, 3_000);
      killTimer.unref?.();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const push = (text) => {
      outputBuf.push(text);
      if (onTranscriptUpdate) updates.schedule();
    };
    child.stdout.setEncoding('utf8').on('data', push);
    child.stderr.setEncoding('utf8').on('data', text => errorBuf.push(text));

    child.on('error', (err) => {
      finish(reject, new Error(`启动 ${spec.name} 失败：${err.message}`));
    });

    child.on('close', (code) => {
      const transcript = buildTranscript();
      const cleanOutput = stripAnsi(connection.redactor?.redact(outputBuf.toString()) ?? outputBuf.toString()).trim();
      if (signal?.aborted) {
        finish(resolve, {
          conversationId: '',
          engineSessionId: '',
          status: 'stopped',
          summary: '任务已手动停止',
          tokens: 0,
          costUsd: 0,
          transcript,
        });
        return;
      }
      if (code !== 0) {
        const detail = stripAnsi(connection.redactor?.redact(errorBuf.toString()) ?? errorBuf.toString()).trim() || cleanOutput;
        finish(reject, new Error(`${spec.name} 退出码 ${code}：${redactString(detail).slice(-500) || '执行失败'}`));
        return;
      }
      if (!cleanOutput) {
        finish(reject, new Error(`${spec.name} 未返回有效回答，请检查本轮输出。`));
        return;
      }
      finish(resolve, {
        conversationId: '',
        engineSessionId: '',
        status: 'completed',
        summary: cleanOutput.slice(-600),
        tokens: 0,
        costUsd: 0,
        transcript,
      });
    });
  });
}

module.exports = {
  buildTerminalCliArgs,
  executePtyAdapter,
  stripAnsi,
};
