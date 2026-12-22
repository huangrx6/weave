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

// Providers may put a reasoning prefix in a later text part or split it
// across adjacent parts. Keep the original step boundaries for narration.
function visibleAssistantText(text: string, state: { fence: string; reasoningEnd: string }) {
  if (!state.reasoningEnd && !state.fence && !/<think(?:ing)?>|`{3,}|~{3,}/i.test(text)) return text;
  const visible: string[] = [];
  for (let line of text.split(/\r?\n/)) {
    while (!state.fence) {
      if (!state.reasoningEnd) {
        const tag = line.match(/^\s*<(think|thinking)>/i)?.[1];
        if (!tag) break;
        state.reasoningEnd = '</' + tag.toLowerCase() + '>';
      }
      const end = line.toLowerCase().indexOf(state.reasoningEnd);
      if (end < 0) break;
      line = line.slice(end + state.reasoningEnd.length).trimStart();
      state.reasoningEnd = '';
    }
    if (state.reasoningEnd) continue;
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
  const input = typeof rawText === 'string' ? visibleAssistantText(rawText, state) : '';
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
} {
  const settled = options?.settled ?? true;
  const cleanFallback = stripLiveBoardProtocolText(fallbackText, { settled });
  const steps: RoomTraceStep[] = [];
  if (Array.isArray(rawSteps)) {
    let state = { fence: '', reasoningEnd: '' };
    for (let i = 0; i < rawSteps.length; i += 1) {
      const step = rawSteps[i];
      if (!step) continue;
      if (step.kind !== 'text') state = { fence: '', reasoningEnd: '' };
      if (step.kind === 'text') {
        const cleaned = stripLiveBoardProtocolText(step.text || '', { state, settled: settled || i < rawSteps.length - 1 });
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
    const trailingText = stripLiveBoardProtocolText(options.finalContent).trim();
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
      trailingText: cleanFallback,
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

  if (lastWorkIndex < 0) {
    const allText = steps
      .filter((s): s is Extract<RoomTraceStep, { kind: 'text' }> => s.kind === 'text')
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('\n\n');
    return {
      processSteps: [],
      trailingText: allText || fallbackText,
      hasInterleavedText: true,
    };
  }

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
  };
}
