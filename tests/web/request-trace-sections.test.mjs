import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  estimateMessageChars,
  extractSystemPromptSections,
  isToolOnlyContextMessage,
  messageToolCallNames,
  teamRequestInput,
} from '../../web/src/shared/ui/request-trace-sections.ts';

const promptContext = '工作目录  /demo · 分支 pi-team/t9-thread\n仅在必须由用户决定才能安全继续时调用 team_ask_human，无此工具时单独输出 pi-decision 围栏代码块。';
const fresh = '[上下文控制：纯净无历史提问]\n请忽略此前所有对话记录，仅基于本次新问题直接作答。\n\n[本轮新问题]\n你好啊';
const legacyHeader = '[Weave 智能体线程 #9]\n- 线程类型：独立执行线程 (Standalone)\n- 项目目录：/demo\n- 当前隔离分支：pi-team/t9-thread';
const legacyRule = '\n\n[需要用户决定时]\n遇到分歧调用 team_ask_human。\n无此工具时使用 pi-decision。';
const userMessage = text => ({ index: 1, role: 'user', content: [{ type: 'text', text }] });

test('teamRequestInput surfaces the question from old replay snapshots and preserves exact original text', () => {
  const raw = (legacyHeader + legacyRule + '\n\n[本轮补充指令 · user_message]\n' + fresh).replaceAll('\n', '\r\n');
  const message = userMessage(raw);
  assert.deepEqual(teamRequestInput('team-task-9', message), {
    text: '你好啊', history: '不带历史', branch: 'pi-team/t9-thread', original: raw,
  });
  assert.deepEqual(message, userMessage(raw));
  const worker = legacyHeader.replace('独立执行线程 (Standalone)', '隔离子执行线程 (Worker)')
    + '\n\n[核心目标]\n检查组件' + legacyRule + '\n\n[验收标准]\n只读\n\n[子线程零污染交付规范]\n提交交接包';
  assert.equal(teamRequestInput('team-task-9', userMessage(worker)).text, '检查组件');
});

test('teamRequestInput separates direct input, follow-ups and selected turns, keeping text and image blocks intact', () => {
  const selected = '[选定上下文 · 严格仅包含以下 1 轮历史问答/执行现场；未列出的其他分支与历史轮次均不参与本次推理]\n\n--- 上下文第 1 轮 ---\n用户：之前\n助手：好的';
  for (const [original, text, history] of [
    ['分析\n\n  保留缩进\n\n' + promptContext, '分析\n\n  保留缩进'],
    [promptContext + '\n\n近期对话（仅供参考）\n用户：你好\n\n本轮要求\n继续', '继续'],
    [promptContext + '\n\n' + fresh, '你好啊', '不带历史'],
    [promptContext + '\n\n' + selected + '\n\n[本轮新问题]\n重试', '重试', '已选 1 轮'],
    [fresh + '\n\n' + promptContext, fresh],
    [promptContext + '\n\n本轮要求\n' + fresh, fresh],
  ]) {
    const message = userMessage(original);
    message.content.push({ type: 'image', mimeType: 'image/png', bytes: 123 });
    assert.deepEqual(teamRequestInput('team-chat-demo', message), { text, history, original, branch: 'pi-team/t9-thread' });
    assert.equal(message.content.length, 2);
  }
});

test('teamRequestInput leaves partial, ambiguous and unrelated requests in the original viewer', () => {
  const raw = promptContext + '\n\n' + fresh;
  const message = userMessage(raw);
  assert.equal(teamRequestInput('ordinary', message), undefined);
  for (const sample of [
    { ...message, role: 'assistant' },
    { ...message, truncated: true },
    { ...message, content: [...message.content, { type: 'text', text: '第二段' }] },
    { ...message, content: [{ type: 'image', mimeType: 'image/jpeg', bytes: 10 }] },
    userMessage(fresh),
    userMessage(promptContext),
    userMessage(raw + '\n\n[本轮新问题]\n再问'),
    userMessage(raw + '\n\n' + promptContext),
    userMessage(legacyHeader + '\n\n[本轮补充指令 · user_message]\n' + fresh),
  ]) assert.equal(teamRequestInput('team-task-9', sample), undefined);
});

test('extractSystemPromptSections groups multiple blocks and concatenated XML tags with readable titles', () => {
  const sections = extractSystemPromptSections([
    {
      index: 0,
      role: 'system',
      content: [
        { type: 'text', text: 'You are Pi Studio, an expert coding agent.' },
        { type: 'text', text: '<mcp_servers>\n- mcp__context7\n</mcp_servers>\n\n<studio-browser-open>\nBrowser rules\n</studio-browser-open>' },
        { type: 'text', text: 'Engineering rules:\n- Read before edit.' },
        { type: 'text', text: '## 一、语言偏好\n默认使用简体中文回答。' },
      ],
    },
    {
      index: 1,
      role: 'user',
      content: [{ type: 'text', text: 'ignored non-system message' }],
    },
  ]);

  assert.equal(sections.length, 5);
  assert.deepEqual(
    sections.map((s) => [s.category, s.title]),
    [
      ['身份', '编码身份与核心原则'],
      ['MCP', 'MCP 服务目录'],
      ['工具', '浏览器工具规范'],
      ['规则', '工程编码规则'],
      ['附加指令', '一、语言偏好'],
    ],
  );
  assert.ok(sections.every((s) => s.chars > 0 && s.preview.length > 0));
});

test('context helpers separate dialogue vs tool-only turns and summarize tool calls', () => {
  const userMsg = { index: 1, role: 'user', content: [{ type: 'text', text: '请帮我查一下架构' }] };
  const assistantToolMsg = {
    index: 2,
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '先搜索文件' },
      { type: 'toolCall', id: 'tc1', name: 'grep', arguments: { pattern: 'foo' } },
      { type: 'toolCall', id: 'tc2', name: 'read', arguments: { path: 'a.ts' } },
      { type: 'toolCall', id: 'tc3', name: 'read', arguments: { path: 'b.ts' } },
    ],
  };
  const toolResMsg = { index: 3, role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'ok' }] };
  const assistantReplyMsg = {
    index: 4,
    role: 'assistant',
    content: [{ type: 'text', text: '已查明根因。' }],
  };

  assert.equal(isToolOnlyContextMessage(userMsg), false);
  assert.equal(isToolOnlyContextMessage(assistantToolMsg), true);
  assert.equal(isToolOnlyContextMessage(toolResMsg), true);
  assert.equal(isToolOnlyContextMessage(assistantReplyMsg), false);
  assert.deepEqual(messageToolCallNames(assistantToolMsg), ['grep', 'read']);
  assert.ok(estimateMessageChars(assistantToolMsg) > 20);
});
