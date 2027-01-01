import type { RequestTraceContentBlock, RequestTraceMessage } from '../../types/chat-types';

export type SystemPromptSection = {
  id: string;
  title: string;
  category: string;
  text: string;
  preview: string;
  chars: number;
  truncated?: boolean;
};

const KNOWN_XML_SECTIONS: Record<string, { title: string; category: string }> = {
  mcp_servers: { title: 'MCP 服务目录', category: 'MCP' },
  'studio-browser-open': { title: '浏览器工具规范', category: '工具' },
  browser: { title: '浏览器工具规范', category: '工具' },
  available_skills: { title: '技能目录', category: '技能' },
  skills: { title: '技能目录', category: '技能' },
  subagents: { title: '子智能体定义', category: '协作' },
  project_instructions: { title: '项目指令', category: '项目' },
  user_rules: { title: '用户规则', category: '规则' },
  workspace: { title: '工作区上下文', category: '环境' },
  harness_instructions: { title: '附加指令', category: '附加指令' },
};

function compactPreview(text: string, max = 140): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function classifySystemBlock(text: string, fallbackIndex: number): { title: string; category: string } {
  const trimmed = text.trim();
  const xmlMatch = /^<([a-zA-Z][\w:-]{1,48})(?:\s[^>]*)?>/.exec(trimmed);
  if (xmlMatch) {
    const rawTag = xmlMatch[1];
    const key = rawTag.toLowerCase();
    if (KNOWN_XML_SECTIONS[key]) return KNOWN_XML_SECTIONS[key];
    return { title: `<${rawTag}>`, category: '扩展段落' };
  }

  if (/^You are Pi Studio\b/i.test(trimmed) || /^You are\b/i.test(trimmed)) {
    return { title: '编码身份与核心原则', category: '身份' };
  }
  if (/^(?:Tools offered in this request|No coding tools are offered)/i.test(trimmed)) {
    return { title: '可用工具清单与策略', category: '工具' };
  }
  if (/^Engineering rules:/i.test(trimmed)) {
    return { title: '工程编码规则', category: '规则' };
  }
  if (/^Repository documentation\b/i.test(trimmed)) {
    return { title: '仓库文档索引', category: '项目' };
  }
  if (/^(?:Project instructions|Workspace instructions|AGENTS\.md|CLAUDE\.md)/i.test(trimmed)) {
    return { title: '项目指令与约定', category: '项目' };
  }
  if (/^Primary workspace:/i.test(trimmed)) {
    return { title: '当前工作区路径', category: '环境' };
  }
  if (/^【[^】]{2,32}】/.test(trimmed)) {
    const heading = trimmed.slice(1, trimmed.indexOf('】')).trim();
    return { title: heading, category: '附加指令' };
  }

  const mdHeading = /^#{1,4}\s+(.+?)\s*$/m.exec(trimmed.slice(0, 240));
  if (mdHeading) {
    const label = mdHeading[1].replace(/[*`#]/g, '').trim().slice(0, 42);
    if (label) return { title: label, category: '附加指令' };
  }

  const firstLine = trimmed.split('\n', 1)[0].trim().slice(0, 36);
  return {
    title: firstLine || `系统段落 #${fallbackIndex + 1}`,
    category: '系统段落',
  };
}

/**
 * Splits a single large text chunk when multiple top-level XML blocks
 * (e.g. `<mcp_servers>...</mcp_servers>\n\n<studio-browser-open>...</studio-browser-open>`)
 * were concatenated together into one string.
 */
function splitConcatenatedXmlSections(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const pieces: string[] = [];
  const blockRe = /(?:^|\n)(<([a-zA-Z][\w:-]{1,48})(?:\s[^>]*)?>[\s\S]*?<\/\2>)(?=\s*(?:\n|$))/g;
  let cursor = 0;
  let matchedAny = false;
  for (const match of trimmed.matchAll(blockRe)) {
    const fullIndex = match.index ?? 0;
    const blockText = match[1];
    const blockStart = trimmed.indexOf(blockText, fullIndex);
    if (blockStart > cursor) {
      const before = trimmed.slice(cursor, blockStart).trim();
      if (before) pieces.push(before);
    }
    pieces.push(blockText.trim());
    cursor = blockStart + blockText.length;
    matchedAny = true;
  }
  if (!matchedAny) return [trimmed];
  if (cursor < trimmed.length) {
    const tail = trimmed.slice(cursor).trim();
    if (tail) pieces.push(tail);
  }
  return pieces.length > 0 ? pieces : [trimmed];
}

export function extractSystemPromptSections(messages: readonly RequestTraceMessage[]): SystemPromptSection[] {
  const sections: SystemPromptSection[] = [];
  let seq = 0;

  for (const message of messages) {
    if (message.role !== 'system') continue;
    for (const block of message.content) {
      const text = block.type === 'text'
        ? block.text
        : block.type === 'thinking'
          ? block.thinking
          : 'value' in block
            ? JSON.stringify(block.value, null, 2)
            : '';
      if (!text || !text.trim()) continue;
      for (const part of splitConcatenatedXmlSections(text)) {
        const { title, category } = classifySystemBlock(part, seq);
        sections.push({
          id: `sys-${message.index}-${seq}`,
          title,
          category,
          text: part,
          preview: compactPreview(part),
          chars: part.length,
          truncated: message.truncated,
        });
        seq += 1;
      }
    }
  }
  return sections;
}

export function messageToolCallNames(message: RequestTraceMessage): string[] {
  const names: string[] = [];
  for (const block of message.content) {
    if (block.type === 'toolCall' && block.name && !names.includes(block.name)) {
      names.push(block.name);
    }
  }
  return names;
}

/** A reading aid over the redacted snapshot. Never look up live conversation
 * text here: it may be a different turn, or include values redacted in transit. */
export type TeamRequestInput = {
  text: string;
  original: string;
  history?: string;
  branch?: string;
};

const legacyHeader = /^\[Weave 智能体线程 #\d+(?: · [^\n]*)?\]\n- 线程类型：[^\n]+\n- 项目目录：[^\n]+(?:\n- 当前隔离分支：([^\n]+))?/;
const legacyDecision = '\n\n[需要用户决定时]\n';
const currentDecision = '\n仅在必须由用户决定才能安全继续时调用 team_ask_human，';
const freshContext = '[上下文控制：纯净无历史提问]\n请忽略此前所有对话记录，仅基于本次新问题直接作答。';

// Match complete, known Weave envelopes only. Repeated boundaries can come
// from a pasted prompt or replayed turn. In that case keep the normal viewer.
export function teamRequestInput(conversationId: string, message: RequestTraceMessage): TeamRequestInput | undefined {
  if (!/^team-(task|chat)-./.test(conversationId) || message.role !== 'user' || message.truncated) return;
  const [block, ...rest] = message.content;
  if (block?.type !== 'text' || rest.some(part => part.type !== 'image')) return;
  const original = block.text;
  const source = original.replace(/\r\n/g, '\n');
  const legacy = legacyHeader.exec(source);
  const boundary = legacy ? legacyDecision : currentDecision;
  const decision = source.indexOf(boundary);
  if (decision < 0 || decision !== source.lastIndexOf(boundary)) return;
  const policyEnd = source.indexOf('\n\n', decision + boundary.length);
  const policy = source.slice(decision, policyEnd < 0 ? source.length : policyEnd);
  if (!policy.includes('team_ask_human') || !policy.includes('pi-decision')) return;

  const before = source.slice(0, decision);
  const after = source.slice(decision + policy.length);
  let text: string | undefined;
  let replay: string | undefined;
  let history: string | undefined;
  let branch: string | undefined;
  if (legacy) {
    if (source.includes(currentDecision)) return;
    branch = legacy[1];
    const starts = after.split(/\n\n\[本轮补充指令 · [a-z_]+\]\n/);
    if (starts.length === 2) {
      if (starts[1].startsWith(freshContext) || starts[1].startsWith('[选定上下文 · ')) replay = starts[1];
      else text = starts[1];
    }
    else if (starts.length === 1 && after.includes('[子线程零污染交付规范]')) {
      const goals = before.split('\n\n[核心目标]\n');
      if (goals.length !== 2) return;
      text = goals[1];
    } else return;
  } else {
    // Direct turns put the input before the working directory. Follow-ups
    // append it after the context. A replay has its own explicit boundary.
    const directories = before.split(/(?:^|\n\n)工作目录  /);
    if (directories.length !== 2) return;
    branch = directories[1].split('\n', 1)[0].split(' · 分支 ')[1];
    const starts = after.split('\n\n本轮要求\n');
    if (starts.length === 2) text = starts[1];
    else if (starts.length === 1 && directories[0]) text = directories[0];
    else if (starts.length === 1) replay = after;
    else return;
  }
  // Never reinterpret markers inside an already identified user input.
  if (replay !== undefined) {
    const parts = replay.split('\n\n[本轮新问题]\n');
    if (parts.length !== 2) return;
    const selected = /(?:^|\n\n)\[选定上下文 · 严格仅包含以下 (\d+) 轮历史问答\/执行现场；[^\n]+\]/.exec(parts[0]);
    if (parts[0].endsWith(freshContext)) history = '不带历史';
    else if (selected) history = '已选 ' + selected[1] + ' 轮';
    else return;
    text = parts[1];
  }
  if (!text?.trim()) return;
  return { text, original, history, branch };
}

export function isToolOnlyContextMessage(message: RequestTraceMessage): boolean {
  if (message.role === 'toolResult' || message.role === 'tool') return true;
  if (message.role !== 'assistant') return false;
  const hasToolCall = message.content.some((b) => b.type === 'toolCall');
  const hasVisibleText = message.content.some((b) => b.type === 'text' && b.text.trim().length > 0);
  return hasToolCall && !hasVisibleText;
}

export function estimateMessageChars(message: RequestTraceMessage): number {
  let total = 0;
  for (const block of message.content) {
    total += estimateBlockChars(block);
  }
  return total;
}

function estimateBlockChars(block: RequestTraceContentBlock): number {
  if (block.type === 'text') return block.text.length;
  if (block.type === 'thinking') return block.thinking.length;
  if (block.type === 'toolCall') {
    try { return JSON.stringify(block.arguments).length + block.name.length; }
    catch { return block.name.length; }
  }
  if ('value' in block) {
    try { return JSON.stringify(block.value).length; }
    catch { return 0; }
  }
  return 0;
}
