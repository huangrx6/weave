import type { SubagentStatus } from '../../types/subagent-types.ts';

export interface RoomToolCallItem {
  id: string;
  name: string;
  toolKind?: string;
  summary?: string;
  arguments?: Record<string, unknown>;
  patch?: string;
  output?: string;
  subagents?: { key: string; name: string; status?: SubagentStatus; runId?: string }[];
  status?: 'running' | 'completed' | 'failed';
}

export type RoomCompaction = {
  kind: 'compaction';
  id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'skipped' | 'pending';
  manual: boolean;
};

export type RoomTraceStep =
  | RoomCompaction
  | {
      kind: 'thinking';
      id: string;
      text: string;
    }
  | {
      kind: 'text';
      id: string;
      text: string;
    }
  | ({
      kind: 'tool';
    } & RoomToolCallItem);

/** Use the same visible steps for the live activity label and the execution journal.
 * The checklist replaces only successful or pending task updates. Errors remain inspectable. */
export function visibleRoomTraceSteps(
  steps: readonly RoomTraceStep[] | undefined,
  thinking: string,
  toolCalls: readonly RoomToolCallItem[],
  isStreaming: boolean,
  hasText: boolean,
  hasTaskSummary = false,
): RoomTraceStep[] {
  const includeTool = (tool: RoomToolCallItem) => !hasTaskSummary
    || tool.status === 'failed' || String(tool.name).trim().toLowerCase() !== 'todo';
  if (Array.isArray(steps) && steps.length > 0) {
    return steps.filter((step) => {
      if (!step) return false;
      if (step.kind === 'thinking' || step.kind === 'text') return Boolean(step.text?.trim());
      return step.kind === 'compaction' || (Boolean(step.name) && includeTool(step));
    }).map((step, i) => step.id ? step : { ...step, id: step.kind + ':' + i });
  }
  const fallback: RoomTraceStep[] = [];
  const cleanThinking = thinking.trim();
  const hasRunningTool = isStreaming && toolCalls.some((tc) => tc.status === 'running');
  const placeThinkingLast = Boolean(cleanThinking && isStreaming && !hasText && !hasRunningTool && toolCalls.length > 0);
  if (cleanThinking && !placeThinkingLast) {
    fallback.push({ kind: 'thinking', id: '__thinking__', text: cleanThinking });
  }
  for (const tc of toolCalls) {
    if (!includeTool(tc)) continue;
    fallback.push({ kind: 'tool', ...tc });
  }
  if (cleanThinking && placeThinkingLast) {
    fallback.push({ kind: 'thinking', id: '__thinking__', text: cleanThinking });
  }
  return fallback;
}

// The transcript stores adjacent text parts with blank lines between them.
// Repair only a complete tag. Open on the first part and close on the last
// so the original public text, paragraph boundaries and step ids survive.
function restoreReasoningTag(parts: (string | undefined)[], index: number, settled: boolean) {
  const maxLength = '</thinking>'.length;
  const line = parts[index]!;
  const start = line.lastIndexOf('<');
  if (start < 0 || line.length - start >= maxLength || line.indexOf('>', start) >= 0) return;
  let head = line.slice(start);
  for (let next = index + 1; next < parts.length && head.length < maxLength; next++) {
    const part = parts[next];
    if (part === undefined) return; // Never join through a tool or thinking step.
    const candidate = head + part.slice(0, maxLength - head.length);
    const tag = candidate.match(/^<\/?think(?:ing)?>/i)?.[0];
    if (tag) {
      const closing = tag.startsWith('</');
      const rest = part.slice(tag.length - head.length);
      if (!closing && line[start - 1] === '`' && rest.startsWith('`')) return; // Literal inline marker.
      parts[index] = line.slice(0, start) + (closing ? '' : tag);
      parts.fill('', index + 1, next);
      parts[next] = (closing ? tag : '') + rest;
      return;
    }
    head = candidate;
  }
  // Do not flash an unfinished marker. The next snapshot or a settled
  // non-match restores literal text such as a comparison ending in '<'.
  if (!settled && ('<think>'.startsWith(head.toLowerCase()) || '<thinking>'.startsWith(head.toLowerCase()))) {
    parts[index] = line.slice(0, start);
    parts.fill('', index + 1);
  }
}

// Providers may put a reasoning prefix in a later text part or split it
// across adjacent parts. Keep the original step boundaries for narration.
function visibleAssistantText(text: string, state: { fence: string; reasoningEnd: string }, settled: boolean) {
  if (!state.reasoningEnd && !state.fence && !/<|`{3,}|~{3,}/.test(text)) return text;
  const visible: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!state.fence) restoreReasoningTag(lines, i, settled);
    let line = lines[i];
    if (!state.fence && (state.reasoningEnd || !/^\s*(?:\x60{3,}|~{3,})/.test(line))) {
      let prefix = '';
      while (line || state.reasoningEnd) {
        if (!state.reasoningEnd) {
          // Skip inline code examples. A provider can open a private block
          // after visible prose or close it in a subsequent text part.
          const tag = line.match(/\x60+[^\x60]*\x60+|<(think|thinking)>/i);
          if (!tag) break;
          const at = tag.index || 0;
          prefix += line.slice(0, at);
          line = line.slice(at + tag[0].length);
          if (!tag[1]) { prefix += tag[0]; continue; }
          state.reasoningEnd = '</' + tag[1].toLowerCase() + '>';
        }
        const end = line.toLowerCase().indexOf(state.reasoningEnd);
        if (end < 0) { line = ''; break; }
        line = line.slice(end + state.reasoningEnd.length);
        if (!prefix.trim()) line = line.trimStart();
        state.reasoningEnd = '';
      }
      if (state.reasoningEnd && !prefix.trim()) continue;
      line = prefix + line;
    }
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!state.fence) state.fence = marker;
      else if (marker.startsWith(state.fence) && marker === line.trim()) state.fence = '';
    }
    visible.push(line);
  }
  return visible.join('\n');
}

// A late compression receipt can follow the final text without starting a new reply.
function answerEnd(steps: readonly { kind?: string }[]) {
  let end = steps.length;
  while (end && steps[end - 1]?.kind === 'compaction') end--;
  return end;
}

// A separately recorded answer can start inside a private block. Recover
// only the open tag from its matching trace prefix. Never join fragments,
// carry Markdown fences or forward prior public progress across work steps.
function visibleFinalText(text: string, steps: readonly { kind?: string; text?: string }[] = [], settled = true) {
  if (typeof text !== 'string' || !text) return '';
  const state = { fence: '', reasoningEnd: '' };
  let rest = text.trim();
  let start = answerEnd(steps);
  while (rest && start && steps[start - 1]?.kind === 'text') {
    const part = steps[--start].text;
    const chunk = typeof part === 'string' ? part.trim() : '';
    if (!rest.endsWith(chunk)) break;
    rest = rest.slice(0, rest.length - chunk.length).trimEnd();
  }
  if (!rest) {
    for (let i = 0; i < start;) {
      if (steps[i]?.kind !== 'text') { i++; continue; }
      const parts: string[] = [];
      while (i < start && steps[i]?.kind === 'text') parts.push(steps[i++].text ?? '');
      visibleAssistantText(parts.join('\n\n'), state, true);
      state.fence = '';
    }
  }
  return visibleAssistantText(text, state, settled);
}

/**
 * Partition chronological steps identically to Conversation's `partitionTurnNarrativeBlocks`:
 * - Everything up to and including the last thinking/tool step forms the process journal
 *   (including any intermediate progress narration text paragraphs in exact arrival order).
 * - Any text produced strictly AFTER the last thinking/tool step is the trailing answer.
 * - Backward-compatible with legacy messages whose `steps` contain no `text` entries.
 */
export function partitionRoomTraceSteps(
  rawSteps: readonly RoomTraceStep[] | undefined,
  fallbackText: string,
  options?: { settled?: boolean; finalContent?: unknown },
): {
  processSteps: RoomTraceStep[];
  trailingText: string;
  hasInterleavedText: boolean;
  trailingLineClosed?: boolean;
} {
  const settled = options?.settled ?? true;
  const steps: RoomTraceStep[] = [];
  if (Array.isArray(rawSteps)) {
    const state = { fence: '', reasoningEnd: '' };
    const parts = rawSteps.map(step => step?.kind === 'text' ? step.text || '' : undefined);
    for (let i = 0; i < rawSteps.length; i += 1) {
      const step = rawSteps[i];
      if (!step) continue;
      // Work interrupts Markdown, but cannot end an open reasoning block.
      if (step.kind !== 'text') state.fence = '';
      if (step.kind === 'text') {
        if (!state.fence) restoreReasoningTag(parts, i, settled);
        const cleaned = visibleAssistantText(parts[i]!, state, settled || i < rawSteps.length - 1);
        if (cleaned.trim()) steps.push({ ...step, text: cleaned });
      } else if (step.kind === 'thinking') {
        if (step.text?.trim()) steps.push(step);
      } else if (step.kind === 'compaction' || step.name) {
        steps.push(step);
      }
    }
  }

  const hasInterleavedText = steps.some((step) => step.kind === 'text');
  // Adjacent assistant messages need not have a tool or thinking block between
  // them. The recorded final message owns only its matching suffix of steps.
  if (settled && typeof options?.finalContent === 'string') {
    const trailingText = visibleFinalText(options.finalContent, rawSteps).trim();
    const boundary = answerEnd(steps);
    let end = boundary;
    let rest = trailingText;
    while (rest && end > 0) {
      const step = steps[end - 1];
      if (step.kind !== 'text' || !rest.endsWith(step.text.trim())) break;
      rest = rest.slice(0, -step.text.trim().length).trimEnd();
      end--;
    }
    return { processSteps: steps.slice(0, end).concat(steps.slice(boundary)), trailingText, hasInterleavedText };
  }
  if (!hasInterleavedText) {
    return {
      processSteps: steps,
      trailingText: visibleFinalText(fallbackText, rawSteps, settled),
      hasInterleavedText: false,
    };
  }

  let lastWorkIndex = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].kind !== 'text') {
      lastWorkIndex = i;
      break;
    }
  }

  // Keep the layout signal from the filtered public stream. Consumers
  // that display trimmed text still see exactly the same Markdown.
  const last = steps.at(-1);
  const trailingLineClosed = !settled && last?.kind === 'text' && /\n[ \t]*$/u.test(last.text);
  let processSteps = steps.slice(0, lastWorkIndex + 1);
  let trailingText = steps
    .slice(lastWorkIndex + 1)
    .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join('\n\n');

  // Self-heal legacy persisted turns where earlier tool calls were appended after the final answer
  // (leaving no trailing text after the last tool, while the sole/final text step holds the reply).
  const trimmedFallback = fallbackText.trim();
  // Current turns also store all progress in fallbackText. They can end with
  // a tool, so matching that text alone cannot identify a final answer.
  if (options?.settled && !trailingText && trimmedFallback && processSteps.some(step => step.kind === 'text' && !step.id)) {
    let lastTextIndex = -1;
    for (let i = processSteps.length - 1; i >= 0; i -= 1) {
      if (processSteps[i].kind === 'text') {
        lastTextIndex = i;
        break;
      }
    }
    if (lastTextIndex >= 0) {
      const afterLastText = processSteps.slice(lastTextIndex + 1);
      const onlyTrailingTools = afterLastText.length > 0 && afterLastText.every((s) => s.kind === 'tool');
      const lastTextStep = processSteps[lastTextIndex];
      const allProcessText = processSteps
        .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
        .map((s) => s.text.trim())
        .join('\n\n');
      if (onlyTrailingTools && lastTextStep.kind === 'text' && (lastTextStep.text.trim() === trimmedFallback || allProcessText === trimmedFallback)) {
        trailingText = lastTextStep.text.trim();
        processSteps = processSteps.filter((_, idx) => idx !== lastTextIndex);
      }
    }
  }

  return {
    processSteps,
    trailingText,
    hasInterleavedText: true,
    ...(trailingLineClosed && { trailingLineClosed }),
  };
}
