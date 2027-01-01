'use strict';

const INVALID_TOOL_MESSAGE = '模型只返回了工具调用标记，未交付有效回答。请重试。';

// Some providers emit their private tool syntax in a normal text delta. Never
// interpret this as a call. Only the engine's typed toolCall blocks can run.
// Keep code examples intact and withhold partial opening tags during streaming.
function inspect(text, streaming = false) {
  if (typeof text !== 'string' || !text.includes('<')) return { text, invalid: false };
  const token = /`+|^ {0,3}~{3,}|<(tool_calls?|arg_key|arg_value)(:[\w.-]+)?>/gmi;
  let code = '', offset = 0, body = '', match;
  while ((match = token.exec(text))) {
    const [tag, name, suffix = ''] = match;
    if (!name) {
      const delimiter = tag.trim();
      if (!code) code = delimiter;
      else if (delimiter === code || (code.length >= 3 && delimiter.startsWith(code))) code = '';
      continue;
    }
    if (code) continue;
    // Bare XML tag names also occur in prose. Require the nested call
    // structure or an actual tool payload for unqualified tags.
    if (!suffix) {
      const key = name.toLowerCase();
      const rest = text.slice(token.lastIndex);
      const payload = key === 'tool_calls' ? /^\s*(?:<tool_call[:>]|<\/tool_calls>)/i.test(rest) :
        key === 'tool_call' && /^\s*(?:\{|[\w.-]+\s*(?:<arg_key[:>]|<\/tool_call>))/i.test(rest);
      if (!payload && (!key.startsWith('tool_call') || rest.trim() || text.slice(0, match.index).trim())) {
        if (streaming && key.startsWith('tool_call') && !rest.includes('</' + name + '>')) {
          return { text: body + text.slice(offset, match.index), invalid: false };
        }
        continue;
      }
    }
    body += text.slice(offset, match.index);
    const end = '</' + name + suffix + '>';
    const close = text.indexOf(end, token.lastIndex);
    offset = token.lastIndex = close < 0 ? text.length : close + end.length;
  }
  let tail = text.slice(offset);
  if (!code) {
    const partial = tail.match(/<([a-z_]*)(:[\w.-]*)?$/i);
    if (partial && ['tool_calls', 'arg_key', 'arg_value'].some(name => name.startsWith(partial[1].toLowerCase()))
        && (streaming || /^tool_calls?$/i.test(partial[1]) || (partial[2] && partial[1].length >= 7))) {
      tail = tail.slice(0, partial.index);
      offset = text.length;
    }
  }
  // A progress note before an attempted call is not a final answer. A real
  // answer *after* a discarded call (e.g. a corrected generation) still is.
  return { text: body + tail, invalid: offset > 0 && !text.slice(offset).trim() };
}

// A room worker can append a machine-readable handoff to the public answer.
// Keep ordinary code samples in chat. Only the final receipt for the assigned
// task is private, and a receipt-only answer contributes its summary.
function publicTaskAnswer(answer, key) {
  if (!key) return answer;
  const start = answer.lastIndexOf('```pi-result');
  if (start < 0 || (start > 0 && !/\n[ \t]*$/.test(answer.slice(0, start)))) return answer;
  const receipt = answer.slice(start).match(/^```pi-result[ \t]*\r?\n([\s\S]*?)\n[ \t]*```\s*$/);
  if (!receipt) return answer;
  try {
    const value = JSON.parse(receipt[1]);
    if (value?.key !== key || typeof value.summary !== 'string') return answer;
    return answer.slice(0, start).trimEnd() || value.summary.trim();
  } catch {
    return answer;
  }
}

function isToolOnly(text) { return inspect(text).invalid; }
function cleanTeamText(text) { return inspect(text).text; }
function invalidToolError() { return Object.assign(new Error(INVALID_TOOL_MESSAGE), { code: 'INVALID_TOOL_OUTPUT' }); }

function inspectAnswer(message, streaming = false) {
  if (typeof message?.content === 'string') return inspect(message.content, streaming);
  if (!Array.isArray(message?.content)) return { invalid: false };
  const blocks = message.content;
  let content, invalid = false;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i]?.type === 'toolCall') invalid = false;
    if (blocks[i]?.type !== 'text') continue;
    // A marker can straddle deltas or text blocks. Keep actual CLI message
    // boundaries, block IDs and native tool/trace blocks in their original order.
    let end = i + 1;
    while (blocks[end]?.type === 'text' && !(message.finalMessageId && blocks[end].id === message.finalMessageId)) end++;
    const raw = end === i + 1 ? blocks[i].text : blocks.slice(i, end).map(b => b.text).join('');
    const result = inspect(raw, streaming);
    if (typeof raw === 'string' && raw.trim()) invalid = result.invalid;
    if (result.text !== raw) {
      content ??= blocks.slice();
      for (let j = i; j < end; j++) content[j] = { ...blocks[j], text: j === i ? result.text : '' };
    }
    i = end - 1;
  }
  return { content, invalid };
}

function invalidToolAnswer(message) { return inspectAnswer(message).invalid; }

function cleanAssistant(message, streaming) {
  if (message?.role !== 'assistant') return message;
  const { text, content } = inspectAnswer(message, streaming);
  return content === undefined && text === undefined ? message : { ...message, content: content ?? text };
}

// Apply the same boundary to live deltas, final engine receipts and the
// summary-only path. An explicitly published result remains authoritative.
function guardTeamRun(execute, published) {
  return async args => {
    const update = args.onTranscriptUpdate;
    const outcome = await execute(!update ? args : { ...args,
      onTranscriptUpdate: rows => update(Array.isArray(rows) ? rows.map(m => cleanAssistant(m, true)) : rows),
    });
    if (!outcome) return outcome;
    const rows = Array.isArray(outcome.transcript) ? outcome.transcript : [];
    const last = rows.findLast(m => m?.role === 'assistant');
    const transcript = rows.map(m => cleanAssistant(m, false));
    const { text, invalid } = inspect(outcome.summary);
    let summary = invalid ? INVALID_TOOL_MESSAGE : text;
    if (!args.signal?.aborted && outcome.status !== 'stopped' &&
        (invalidToolAnswer(last) || (invalid && (last?.progressOnly || !last?.content?.length)))) {
      const receipt = published?.();
      if (!receipt?.summary?.trim() || isToolOnly(receipt.summary)) {
        throw invalidToolError();
      }
      summary = cleanTeamText(receipt.summary);
      transcript.push({ role: 'assistant', content: [{ type: 'text', text: summary }] });
    }
    return { ...outcome, summary, ...(transcript.length && { transcript }) };
  };
}

// Project pre-validation journal rows without rewriting the record. Earlier
// progress and real tool traces may precede a malformed final text step.
function projectTeamOutput(event) {
  if (!event) return event;
  const { payload, content } = event;
  if (event.kind === 'child_receipt') {
    if (isToolOnly(content)) {
      event.content = (payload.childTitle || '成员任务') + '受阻 · ' + INVALID_TOOL_MESSAGE;
      Object.assign(payload, { failed: true, invalidToolOutput: true, blackboardKey: '' });
    } else event.content = cleanTeamText(content);
  } else if (event.kind === 'agent_turn') {
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const last = steps.findLast(step => step?.kind === 'text');
    const invalid = isToolOnly(payload.finalContent || last?.text || content);
    for (const step of steps) {
      if (step?.kind !== 'text') continue;
      // Rejected structured deliveries may still have a live snapshot of
      // the receipt. Don't show it as a code sample in the process timeline.
      step.text = payload.invalidToolOutput && /<tool_calls?[:>]/i.test(step.text)
        ? '' : cleanTeamText(step.text);
    }
    if (invalid && event.resolved && !payload.stopped && !payload.cancelled) {
      event.content = INVALID_TOOL_MESSAGE;
      Object.assign(payload, { invalidToolOutput: true, error: true, hasAnswer: false,
        continuation: 'blocked', finalContent: INVALID_TOOL_MESSAGE });
    } else {
      event.content = cleanTeamText(content);
      if (payload.finalContent) payload.finalContent = cleanTeamText(payload.finalContent);
    }
  }
  return event;
}

module.exports = { INVALID_TOOL_MESSAGE, publicTaskAnswer, cleanTeamText, isToolOnly, invalidToolError, invalidToolAnswer, cleanAssistant,
  guardTeamRun, projectTeamOutput };
