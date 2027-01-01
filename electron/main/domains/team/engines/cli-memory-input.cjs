'use strict';

// Only protocols with an explicit pipe mode can carry a reviewed reference.
// No fallback through arguments, environment variables, project files or PTY.
const PIPE_ENGINES = new Set(['codex', 'claude-code', 'opencode', 'qwen-code', 'antigravity-cli', 'gemini-cli', 'copilot-cli']);

function supportsMemoryInput(engineId) {
  return PIPE_ENGINES.has(engineId);
}

function cliMemoryInput(engineId, prompt, reference) {
  if (!reference || !supportsMemoryInput(engineId)) throw new Error('当前引擎无法通过标准输入读取项目记忆');
  const content = reference + '\n\n' + prompt;
  return engineId === 'antigravity-cli'
    ? JSON.stringify({ event: 'user', message: { content } }) + '\n'
    : content;
}

module.exports = { supportsMemoryInput, cliMemoryInput };
