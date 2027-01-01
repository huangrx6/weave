'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveEngineBinary, cliEnvironment } = require('./discovery.cjs');
const { discoverEngineModels, isModelId } = require('./model-options.cjs');
const { engineModelCatalog } = require('./model-catalog.cjs');
const { conversationConnection } = require('./connection.cjs');
const { buildStreamCliInvocation } = require('./adapters/stream-cli-adapter.cjs');
const { DETACHED_SPAWN, killProcessTree } = require('./adapters/process-utils.cjs');
const { createCliUsage } = require('./engine-usage.cjs');

const { getEngineSpec, managedCli } = require('./catalog.cjs');

function preference(id) {
  return require('../team-store.cjs').getTeamSettings().engines[id] || {};
}

async function roomCliSource(id, refresh = false, configured = []) {
  if (!managedCli({ engineId: id })) throw new Error('不支持此 CLI 引擎。');
  const pref = preference(id);
  if (pref.enabled === false) return;
  const binary = await resolveEngineBinary(id, { binaryPath: pref.binaryOverride });
  const { spec, probe } = binary;
  if (!probe.available || !probe.binaryPath) return;
  const discovery = await discoverEngineModels(id, () => binary, refresh === true, pref);
  const runtime = await require('../../models/index.cjs').getStudioModelsRuntime();
  const catalog = engineModelCatalog(id, discovery, configured, pref, runtime);
  const provider = 'cli:' + id;
  const models = catalog.models.filter(item => item.origin !== 'reference').map(item => ({
    ...item, provider, providerName: spec.name, model: item.id, id: provider + '/' + item.id,
    supportsImages: false,
    ...(item.thinkingModelIds && { thinkingModelIds: Object.fromEntries(Object.entries(item.thinkingModelIds)
      .map(([level, variant]) => [level, provider + '/' + variant])) }),
  }));
  // An endpoint alone doesn't tell us what models the gateway serves.
  // Delegate to the CLI without sending a fabricated model name.
  if (!models.length && !discovery.unavailable && id !== 'antigravity-cli') {
    models.push({ id: provider + '/@default', provider, providerName: spec.name,
      name: 'CLI 默认', model: '@default', supportsImages: false });
  }
  const signature = fs.statSync(probe.binaryPath, { bigint: true });
  function assertCurrent() {
    const current = preference(id);
    const stat = fs.statSync(probe.binaryPath, { bigint: true, throwIfNoEntry: false });
    if (current.enabled === false || current.binaryOverride !== pref.binaryOverride ||
        JSON.stringify(current.connection) !== JSON.stringify(pref.connection) ||
        stat?.ino !== signature.ino || stat.mtimeNs !== signature.mtimeNs) {
      throw new Error('CLI 引擎已变化，请重新选择模型。');
    }
  }
  return {
    models, assertCurrent, defaultModel: catalog.defaultModel,
    async run(model, reasoning, input, signal) {
      assertCurrent();
      const { env, redactor } = await conversationConnection(spec, {}, cliEnvironment(probe, binary.env), probe);
      const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'weave-room-'));
      try {
        const { args } = buildStreamCliInvocation(spec, {
          bot: { engineModel: model === '@default' ? '' : model, engineReasoning: reasoning },
          isolated: false, piped: true, readOnly: id === 'codex',
        });
        if (id === 'codex') {
          const providerArgs = discovery.codexArgs;
          if (providerArgs?.length === 0) throw new Error('当前自定义 Codex 来源无法安全传递，请检查服务地址和认证方式。');
          args.splice(1, 0, '--ephemeral', '--ignore-user-config', '--ignore-rules',
            ...(providerArgs || []),
            '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
            ...['shell_tool', 'unified_exec', 'apps', 'hooks', 'memories', 'multi_agent', 'multi_agent_v2']
              .flatMap(feature => ['-c', 'features.' + feature + '=false']));
        } else if (id === 'antigravity-cli') {
          args.push('--disable-slash-commands', '--sandbox', '--no-server', '--settings', JSON.stringify({
            permissions: { deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] },
          }));
          input = JSON.stringify({ event: 'user', message: { content: input } }) + '\n';
        } else if (id === 'gemini-cli') {
          const policy = path.join(cwd, 'room.toml');
          await fs.promises.writeFile(policy, '[[rule]]\ndecision = "deny"\npriority = 999\n');
          args.push('--policy', policy, '--approval-mode', 'plan');
        } else {
          args.push('--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands',
            '--settings', JSON.stringify({ disableAllHooks: true }));
        }
        assertCurrent();
        return await readReply(id, probe.binaryPath, args, { cwd, env }, input, signal, redactor);
      } finally {
        await fs.promises.rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

// A native execution event means the CLI did not honor text-only mode.
// Stop consuming its response immediately. This cannot roll back an action.
function nativeToolEvent(event) {
  return ['tool_use', 'tool_result', 'tool_call'].includes(event.type)
    || ['command_execution', 'file_change', 'mcp_tool_call', 'collab_tool_call', 'web_search'].includes(event.item?.type)
    || event.event?.content_block?.type === 'tool_use'
    || (Array.isArray(event.message?.content) && event.message.content.some(block => block?.type === 'tool_use'))
    || !!(event.step_update?.tool_name || event.step_update?.command);
}

// Only accept a completed reply. Raw stderr, progress, reasoning and tool
// events never enter the shared transcript or an IPC error.
async function readReply(id, binary, args, options, input, signal, redactor) {
  signal.throwIfAborted();
  const child = spawn(binary, args, { ...options, windowsHide: true, detached: DETACHED_SPAWN,
    stdio: ['pipe', 'pipe', 'ignore'] });
  const meter = createCliUsage(id);
  const stop = () => killProcessTree(child, 'SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  try {
    const events = await new Promise((resolve, reject) => {
      let buffer = '', length = 0, failed = false;
      const rows = [];
      function fail() {
        if (!failed) stop();
        failed = true;
      }
      function accept(line) {
        if (failed || !line.trimStart().startsWith('{')) return;
        try {
          const event = JSON.parse(line);
          if (nativeToolEvent(event)) return fail();
          rows.push(event);
        } catch { fail(); }
      }
      child.on('error', reject);
      child.stdin.on('error', fail);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', data => {
        length += data.length;
        if (failed || length > 8_000_000) return fail();
        const lines = (buffer + data).split('\n');
        buffer = lines.pop();
        for (const line of lines) accept(line);
      });
      child.on('close', code => {
        accept(buffer);
        if (code === 0 && !failed) resolve(rows);
        else reject(new Error('CLI 运行失败'));
      });
      child.stdin.end(input);
    });
    signal.throwIfAborted();
    let text = '', done = false;
    for (const event of events) {
      meter.observe(event);
      if (id === 'codex') {
        if (event.type === 'item.completed' && event.item?.type === 'agent_message' &&
            event.item.phase !== 'commentary') text = event.item.text;
        if (event.type === 'turn.completed') done = true;
      } else if (id === 'antigravity-cli' && event.event === 'result') {
        text = event.result?.response;
        done = event.result?.status !== 'ERROR' && !event.result?.error;
      } else if (id === 'gemini-cli') {
        if (event.type === 'message' && event.role === 'assistant' && typeof event.content === 'string') text += event.content;
        if (event.type === 'result') done = event.status === 'success';
      } else if (id === 'claude-code' && event.type === 'result') {
        text = event.result;
        done = !event.is_error && event.subtype === 'success';
      }
    }
    if (!done || typeof text !== 'string' || !text.trim()) throw new Error('CLI 未返回完整正文');
    return { text: redactor?.redact(text) ?? text, usage: meter.read() };
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

// Project pickers also accept an explicit model ID and an undisclosed CLI
// default. Never forward project arguments, permission flags or native sessions.
async function projectCliBinding(bot) {
  const { engineId: id, engineModel: model, engineReasoning: effort } = bot;
  if (model && !isModelId(model)) throw new Error('CLI 模型标识无效。');
  const source = await roomCliSource(id, false, model ? [model] : []);
  if (!source) throw new Error('本地 CLI 不可用，请检查引擎设置。');
  const provider = 'cli:' + id;
  const selected = model || source.defaultModel;
  let option = source.models.find(item => item.model === selected);
  if (!selected && id === 'antigravity-cli') option = source.models.find(item => item.origin === 'cli');
  if (!option && (selected || id === 'antigravity-cli')) throw new Error('CLI 模型不可用，请重新选择。');
  const spec = getEngineSpec(id);
  option ??= { id: provider + '/@default', provider, providerName: spec.name, name: 'CLI 默认', model: '@default' };
  if (!option.thinkingLevels && effort && effort !== 'default' && spec.reasoningLevels?.includes(effort)) {
    option = { ...option, thinkingLevels: [effort] };
  }
  return require('../../../runtime/cli-model.cjs').bindCliModel(source, option, effort);
}

module.exports = { roomCliSource, projectCliBinding };
