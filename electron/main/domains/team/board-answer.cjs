'use strict';

// Text parts are joined with blank lines. Match the renderer's trace filter:
// only complete tags can span parts, and neither side loses public prose.
function restoreReasoningTag(parts, index, settled) {
  const maxLength = '</thinking>'.length;
  const line = parts[index];
  const start = line.lastIndexOf('<');
  if (start < 0 || line.length - start >= maxLength || line.indexOf('>', start) >= 0) return;
  let head = line.slice(start);
  for (let next = index + 1; next < parts.length && head.length < maxLength; next++) {
    const part = parts[next];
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
  if (!settled && ('<think>'.startsWith(head.toLowerCase()) || '<thinking>'.startsWith(head.toLowerCase()))) {
    parts[index] = line.slice(0, start);
    parts.fill('', index + 1);
  }
}

function stripControlFences(text, settled = true, state = { reasoningEnd: '' }) {
  const visible = [];
  let fence = '';
  let control = false;
  let card = false;
  let { reasoningEnd } = state;
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!card && !fence) restoreReasoningTag(lines, i, settled);
    let line = lines[i];
    // A provider may start a reasoning block in any text part, or close
    // it in a later one. Leave examples in fenced Markdown untouched.
    if (!card && !fence && (reasoningEnd || !/^\s*(?:\x60{3,}|~{3,})/.test(line))) {
      let prefix = '';
      while (line || reasoningEnd) {
        if (!reasoningEnd) {
          // Skip inline code examples. A provider can open a private block
          // after visible prose or close it in a subsequent text part.
          const tag = line.match(/\x60+[^\x60]*\x60+|<(think|thinking)>/i);
          if (!tag) break;
          const at = tag.index || 0;
          prefix += line.slice(0, at);
          line = line.slice(at + tag[0].length);
          if (!tag[1]) { prefix += tag[0]; continue; }
          reasoningEnd = '</' + tag[1].toLowerCase() + '>';
        }
        const end = line.toLowerCase().indexOf(reasoningEnd);
        if (end < 0) { line = ''; break; }
        line = line.slice(end + reasoningEnd.length);
        if (!prefix.trim()) line = line.trimStart();
        reasoningEnd = '';
      }
      if (reasoningEnd && !prefix.trim()) continue;
      line = prefix + line;
    }
    const trimmed = line.trim();
    if (card) {
      if (/^:::(?:endcard["']?\s*\/?>?)?$/.test(trimmed)) card = false;
      continue;
    }
    if (fence) {
      if (!control) visible.push(line);
      if (trimmed.startsWith(fence) && /^[`~]+$/.test(trimmed)) fence = '';
      continue;
    }
    if (/^:::board\b/.test(trimmed)) continue;
    if (/^:::card\b/.test(trimmed)) {
      card = true;
      continue;
    }
    const marker = trimmed.match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      fence = marker;
      control = /^pi-(?:dag|result|decision)\b/i.test(trimmed.slice(marker.length).trimStart());
      if (control) continue;
    }
    visible.push(line);
  }
  state.reasoningEnd = reasoningEnd;
  return visible.join('\n').trim();
}

// Keep the renderer's stripFinalBoardText boundary. A separately stored
// suffix may still be inside an earlier reasoning block. Only an open
// tag survives a work step, never prior prose or Markdown fences.
function stripTraceText(text, steps, settled = true) {
  if (!text || !steps.length) return stripControlFences(text, settled);
  const state = { reasoningEnd: '' };
  let rest = String(text).trim();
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
      const parts = [];
      while (i < start && steps[i]?.kind === 'text') parts.push(steps[i++].text ?? '');
      stripControlFences(parts.join('\n\n'), true, state);
    }
  }
  return stripControlFences(text, settled, state);
}

/**
 * Extract the clean public answer text for an agent_turn.
 * For finished turns with execution steps, keeps only the trailing final text
 * after the last tool/thinking step so obsolete mid-execution chatter does not
 * pollute the final diagram. Never touches thinking or tool call payloads.
 */
function extractAnswerText(event) {
  if (!event) return '';
  const steps = Array.isArray(event.payload?.steps) ? event.payload.steps : [];
  if (!event.resolved) return stripTraceText(event.content || '', steps, false);
  if (typeof event.payload?.finalContent === 'string') {
    return stripTraceText(event.payload.finalContent, steps);
  }
  if (steps.length > 0) {
    const trailing = [];
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step && step.kind === 'text') {
        const chunk = typeof step.text === 'string' ? step.text.trim() : '';
        if (chunk) trailing.unshift(chunk);
      } else {
        break;
      }
    }
    // content concatenates every public update. Once a trace contains text,
    // never mistake progress before the last tool for a finished response.
    if (steps.some(step => step?.kind === 'text')) return stripTraceText(trailing.join('\n\n'), steps);
  }
  return stripControlFences(event.content || '');
}

module.exports = { extractAnswerText };
