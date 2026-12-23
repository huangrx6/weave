export interface RoomToolCallItem {
  id: string;
  name: string;
  toolKind?: string;
  summary?: string;
  arguments?: Record<string, unknown>;
  patch?: string;
  output?: string;
  status?: 'running' | 'completed' | 'failed';
}

export type RoomTraceStep =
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

export function stripLiveBoardProtocolText(rawText: string, { settled = true, state = { fence: '', reasoningEnd: '' } } = {}) {
  const input = typeof rawText === 'string' ? visibleAssistantText(rawText, state, settled) : '';
  if (!input || !input.includes(':::')) return input;
  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const completeCount = settled ? lines.length : lines.length - 1;
  const visible: string[] = [];
  let inCard = false;
  let fence = '';
  let lastWasDirective = false;

  for (let i = 0; i < completeCount; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inCard) {
      if (/^(`{3,}|~{3,})\s*(pi-dag|pi-result)\b/i.test(trimmed)) {
        inCard = false;
        const marker = /^(`{3,}|~{3,})/.exec(trimmed)![1];
        fence = marker[0].repeat(marker.length);
        visible.push(line);
        lastWasDirective = false;
        continue;
      }
      if (trimmed === ':::endcard' || /^:::endcard["']?\s*\/?>$/.test(trimmed) || trimmed === ':::') {
        inCard = false;
        lastWasDirective = true;
      }
      continue;
    }
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) fence = marker[0].repeat(marker.length);
      else if (trimmed.startsWith(fence) && trimmed.slice(fence.length).trim() === '') fence = '';
      visible.push(line);
      lastWasDirective = false;
      continue;
    }
    if (!fence && (trimmed === ':::card' || trimmed.startsWith(':::card ') || trimmed.startsWith(':::board'))) {
      if (trimmed === ':::card' || trimmed.startsWith(':::card ')) inCard = true;
      lastWasDirective = true;
      continue;
    }
    if (lastWasDirective && trimmed === '' && (visible.length === 0 || visible[visible.length - 1].trim() === '')) {
      lastWasDirective = false;
      continue;
    }
    visible.push(line);
    lastWasDirective = false;
  }

  if (!settled && !hasTrailingNewline) {
    const tail = lines[lines.length - 1];
    const trimmedTail = tail.trimStart();
    const isPartialPrefix = trimmedTail.length > 0 && (
      ':::board'.startsWith(trimmedTail)
      || trimmedTail.startsWith(':::board')
      || ':::card'.startsWith(trimmedTail)
      || trimmedTail.startsWith(':::card')
    );
    if (!inCard && !(!fence && isPartialPrefix) && !(lastWasDirective && trimmedTail === '')) {
      visible.push(tail);
    }
  } else if (!settled && hasTrailingNewline && !inCard && !lastWasDirective && visible.length > 0) {
    visible.push('');
  }

  const out = visible.join('\n').replace(/\n{3,}/g, '\n\n');
  return settled ? out.trim() : out;
}

// A separately recorded answer can start inside a private block. Recover
// only the open tag from its matching trace prefix. Never join fragments,
// carry Markdown fences or forward prior public progress across work steps.
export function stripFinalBoardText(text: string, steps: readonly { kind?: string; text?: string }[] = [], settled = true) {
  if (typeof text !== 'string' || !text || !steps.length) return stripLiveBoardProtocolText(text, { settled });
  const state = { fence: '', reasoningEnd: '' };
  let rest = text.trim();
  let start = steps.length;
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
  return stripLiveBoardProtocolText(text, { state, settled });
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
        const cleaned = stripLiveBoardProtocolText(parts[i]!, { state, settled: settled || i < rawSteps.length - 1 });
        if (cleaned.trim()) steps.push({ ...step, text: cleaned });
      } else if (step.kind === 'thinking') {
        if (step.text?.trim()) steps.push(step);
      } else if (step.name) {
        steps.push(step);
      }
    }
  }

  const hasInterleavedText = steps.some((step) => step.kind === 'text');
  // Adjacent assistant messages need not have a tool or thinking block between
  // them. The recorded final message owns only its matching suffix of steps.
  if (settled && typeof options?.finalContent === 'string') {
    const trailingText = stripFinalBoardText(options.finalContent, rawSteps).trim();
    let end = steps.length;
    let rest = trailingText;
    while (rest && end > 0) {
      const step = steps[end - 1];
      if (step.kind !== 'text' || !rest.endsWith(step.text.trim())) break;
      rest = rest.slice(0, -step.text.trim().length).trimEnd();
      end--;
    }
    return { processSteps: steps.slice(0, end), trailingText, hasInterleavedText };
  }
  if (!hasInterleavedText) {
    return {
      processSteps: steps,
      trailingText: stripFinalBoardText(fallbackText, rawSteps, settled),
      hasInterleavedText: false,
    };
  }

  let lastWorkIndex = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].kind === 'thinking' || steps[i].kind === 'tool') {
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
  if (options?.settled && !trailingText && trimmedFallback) {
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
