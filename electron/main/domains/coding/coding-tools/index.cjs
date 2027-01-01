const manifests = require('./manifest.cjs');
const { backgroundOwner } = require('../../../core/conversation-owner.cjs');
const { createToolOutputRedactor } = require('../../secrets/index.cjs');
const { backgroundProcesses } = require('../../terminal/index.cjs');
const { parseShell } = require('../../permissions/index.cjs');

// Keep the native tool name so the regular bash guards, command review,
// credential expansion and per-role tool filters all run before execution.
function managedBash(tool, chordContext, backgroundShellEnv) {
  return {
    ...tool,
    description: tool.description + ' For explicitly requested background work use background=true instead of shell detachment.',
    parameters: {
      ...tool.parameters,
      properties: {
        ...tool.parameters.properties,
        background: {
          type: 'boolean',
          description: 'Run a long-lived foreground command (no & or nohup) as a managed background process in a writable local Weave chat. Returns a process ID, NOT a completion result. The user can inspect output or stop it from Summary.',
        },
      },
    },
    structuredOutputSchema: {
      anyOf: [tool.structuredOutputSchema, {
        type: 'object',
        properties: { processId: { type: 'string' }, status: { type: 'string' } },
        required: ['processId', 'status'],
      }],
    },
    async execute(args, api, context) {
      if (args.background !== true) return tool.execute(args, api, context);
      const { command, timeout } = args;
      if (!command?.trim()) throw new Error('后台命令不能为空。');
      // Catch common accidental detachment. This is a usability check, not a
      // shell sandbox. Durable can only stop processes in the tree it owns.
      const parsed = parseShell(command);
      if (parsed.tokens.includes('&') || parsed.segments.some(([program]) => ['nohup', 'setsid', 'disown'].includes(program))) {
        throw new Error('Weave 已负责后台运行，请移除 &、nohup 等脱离终端的操作。');
      }
      if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483647 / 1000)) {
        throw new Error('后台命令的超时时间无效。');
      }
      const env = api.env;
      context.abortSignal?.throwIfAborted();
      const owner = api.caller === 'model' && env?.exec && backgroundOwner(api.conversationId, env.cwd);
      if (!owner) throw new Error('仅可在本地可写的 Weave 直接对话中启动后台进程。');

      // Keep the actual Durable execution environment and tree cancellation.
      // Do not retain the tool API, use its turn signal, or spill raw logs.
      const job = backgroundProcesses.start({
        ...owner, command, mask: createToolOutputRedactor(api),
        execute: (signal, onOutput) => env.exec(command, {
          cwd: env.cwd, inheritEnv: false, env: backgroundShellEnv(), timeout, onOutput,
        }, chordContext.withAbortSignal(signal, chordContext.BACKGROUND_CONTEXT)),
      });
      api.output('已接收后台命令 ' + job.id + '，尚未确认执行结果。可在摘要的后台进程中查看输出或停止。');
      return { structuredOutput: { processId: job.id, status: job.status } };
    },
  };
}

function create({ codingTools, chordContext, backgroundShellEnv }) {
  if (!codingTools) throw new Error('Durable CodingTools 尚未提供');
  const extension = backgroundShellEnv ? {
    ...codingTools,
    tools: codingTools.tools.map(tool => tool.name === 'bash' ? managedBash(tool, chordContext, backgroundShellEnv) : tool),
  } : codingTools;
  return new Map([['builtin:durable-coding-tools', extension]]);
}

module.exports = {
  create,
  manifests,
};
