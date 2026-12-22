'use strict';

function stripControlFences(text) {
  const visible = [];
  let fence = '';
  let control = false;
  let card = false;
  let reasoningEnd = '';
  for (let line of String(text || '').split(/\r?\n/)) {
    // A provider may start a reasoning block in any text part, or close
    // it in a later one. Leave examples in fenced Markdown untouched.
    if (!card && !fence) {
      while (true) {
        if (!reasoningEnd) {
          const tag = line.match(/^\s*<(think|thinking)>/i)?.[1];
          if (!tag) break;
          reasoningEnd = '</' + tag.toLowerCase() + '>';
        }
        const end = line.toLowerCase().indexOf(reasoningEnd);
        if (end < 0) break;
        line = line.slice(end + reasoningEnd.length).trimStart();
        reasoningEnd = '';
      }
      if (reasoningEnd) continue;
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
  return visible.join('\n').trim();
}

/**
 * Extract the clean public answer text for an agent_turn.
 * For finished turns with execution steps, keeps only the trailing final text
 * after the last tool/thinking step so obsolete mid-execution chatter does not
 * pollute the final diagram. Never touches thinking or tool call payloads.
 */
function extractAnswerText(event) {
  if (!event) return '';
  if (!event.resolved) return event.content || '';
  if (typeof event.payload?.finalContent === 'string') {
    return stripControlFences(event.payload.finalContent);
  }
  const steps = Array.isArray(event.payload?.steps) ? event.payload.steps : [];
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
    if (steps.some(step => step?.kind === 'text')) return stripControlFences(trailing.join('\n\n'));
  }
  return stripControlFences(event.content || '');
}

module.exports = { extractAnswerText };
