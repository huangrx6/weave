'use strict';

const { randomUUID } = require('node:crypto');
const { getConversationTitleSettings } = require('../../core/app-settings.cjs');
const { enabledRuntimeModel, getStudioModelsRuntime } = require('../models/index.cjs');
const { redactToolSecrets } = require('../secrets/index.cjs');
const { getTeamSettings } = require('./team-store.cjs');
const { redactDrawingText } = require('./board-records.cjs');
const { beginRedrawRequest } = require('./board-observer.cjs');

const { checkInputs, applyCheck, reviseTable, sourceTable } = require('./board-checks.cjs');

const {
  COMPOSE_PROMPT,
  RECOVER_PROMPT,
  SLIDING_WINDOW_BATCH_SIZE,
  composeLine,
  publicPassages,
  passageBatches,
} = require('./board-composer.cjs');
const { parseStructuredAnswer } = require('./board-structured-parser.cjs');

const DRAFT_TIMEOUT_MS = 24000;

// Optional commands in the same pass as the answer, never a separate study.
const WITH_EXPERIMENT = [
  '可选：仅当正文明确做过下列核对，才在末尾附加对应 check，由桌面依据 evidence 复算，不要自行推导。',
  '合计或极差 {"op":"check","kind":"sum","column":1}（列号从 1 开始，极差用 range），核对片序 {"op":"check","kind":"trial","order":["原代号"]}，穷举用 enumerate。',
  '维度 {"op":"check","kind":"spread","dimension":16}，夹角 {"op":"check","kind":"cos","a":[1,0],"b":[1,1]}，差值 {"op":"check","kind":"gap","left":0,"right":1}，路径 {"op":"check","kind":"path","path":["起点","终点"]}。',
].join('\n');

function citedItems(scene) {
  return [...(scene.points || []), ...(scene.evidenceRows || []), ...(scene.flow?.nodes || []),
    scene.evidenceTable, ...scene.evidenceTable?.rows || [], scene.conclusion].filter(Boolean);
}

// The opening is a local label for the user's question, never a plan or an answer.
function buildFrameSketch(prompt, initial, startedAt = Date.now()) {
  const first = prompt.split(/`{3}|~~~/, 1)[0].trim().split(/[。！？\n]/u, 1)[0];
  const title = first.replace(/^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+)/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|__|`/g, '').trim();
  return {
    opening: true, stage: 'frame', version: 1, startedAt,
    title: title || '本轮提问', nodes: [], notes: [], ...initial, fromAnswer: false,
  };
}

// Keep only complete commands. No fragment, model HTML or executable action reaches the page.
function lineDecoder(accept) {
  let buffer = '';
  let skipping = false;
  return (delta, end = false) => {
    // Bound a single malformed command, never the total stream. Discard
    // through the next newline so a suffix cannot become a new command.
    const lines = (buffer + delta).split('\n');
    buffer = '';
    let accepted = false;
    for (const [i, line] of lines.entries()) {
      if (!end && i === lines.length - 1) {
        skipping ||= line.length > 1024;
        if (!skipping) buffer = line;
      } else {
        if (!skipping && line.length <= 1024) accepted = accept(line.trim()) || accepted;
        skipping = false;
      }
    }
    return accepted;
  };
}

function configuredModel() {
  const { boardAutoDraw, boardModelRef } = getTeamSettings();
  if (!boardAutoDraw || !boardModelRef || boardModelRef === 'local') return '';
  return boardModelRef === 'title' ? getConversationTitleSettings().modelRef : boardModelRef;
}

// Reasoning and visible JSONL share the provider's output limit. For models
// without an off level ask Pi for the smallest supported light effort. Leave
// the solver's settings and each adapter's wire format alone.
function drawingOptions(model) {
  const levels = model.thinkingLevelMap;
  const reasoning = model.reasoning && levels?.off === null
    && ['minimal', 'low'].find(level => levels[level] !== null);
  // Omit maxTokens so Pi uses the model's output and context capacity.
  return reasoning ? { reasoning } : {};
}

async function draw({ threadId, answerId, ref, input, phase, recovery, signal, push, onActivity }) {
  const { models } = await getStudioModelsRuntime();
  const model = enabledRuntimeModel(models, ref);
  if (!model || signal.aborted) return;
  const safe = await redactToolSecrets(input);
  if (signal.aborted || !safe || configuredModel() !== ref) return;
  const id = randomUUID();
  const request = beginRedrawRequest(threadId, answerId, { id, model: ref, phase }, model);
  let length = 0;
  let receivedLine = false;
  let truncated = false;
  let outcome = 'provider_error';
  try {
    const stream = models.streamSimple(model, {
      systemPrompt: recovery ? RECOVER_PROMPT
        : [COMPOSE_PROMPT, input.evidence && WITH_EXPERIMENT].filter(Boolean).join('\n'),
      messages: [{ role: 'user', content: JSON.stringify(safe), timestamp: Date.now() }],
    }, {
      sessionId: id, signal, ...drawingOptions(model), cacheRetention: 'none', disableContinuation: true,
      // HY4 defaults to extended thinking. This local extraction task should not
      // spend the whole sketch budget reasoning before emitting the first line.
      ...(ref === 'opencode-go/hy4-flash' && model.api === 'openai-completions'
        ? { onPayload: body => ({ ...body, thinking: { type: 'disabled' } }) } : {}),
    });
    for await (const event of stream) {
      if (signal.aborted) return;
      if (event.type === 'thinking_delta' || event.type === 'text_delta') onActivity?.();
      if (event.type === 'error') {
        request?.received(event.error);
        throw new Error('Drawing failed');
      }
      if (event.type === 'text_delta' && event.delta) {
        request?.firstToken();
        length += event.delta.length;
        receivedLine = push(event.delta) || receivedLine;
      } else if (event.type === 'done') {
        request?.received(event.message);
        truncated = event.message?.stopReason === 'length';
        const full = event.message?.content?.filter(b => b.type === 'text').map(b => b.text).join('') || '';
        if (full.length > length) receivedLine = push(full.slice(length)) || receivedLine;
        length = Math.max(length, full.length);
      }
    }
    if (!signal.aborted) {
      receivedLine = push('', true) || receivedLine;
      outcome = receivedLine ? 'applied' : 'invalid_sketch';
      if (truncated && !receivedLine) return 'truncated';
    }
  } finally {
    request?.finish(signal.reason === 'timeout' ? 'timeout' : signal.aborted ? 'cancelled' : outcome, length);
  }
}

// One instance per answer. Until the solver settles, there is no artist stream:
// the renderer shows public text directly, without feeding progress back to the artist.
function startLiveBoard({ threadId, answerId, question, signal, publish, resume }, generate = draw, ref = configuredModel()) {
  if (!ref || signal.aborted || !question?.trim()) return;
  const prompt = redactDrawingText(question, 2400);
  if (!prompt) return;
  const startedAt = Date.now();
  const lifetime = new AbortController();
  let stage = 'live';
  let steering = '';
  let version = 1;
  let allowStudy = question.length <= 2400;
  let scene = { nodes: [], notes: [], ...(allowStudy && sourceTable(prompt)) };

  function supplement(text) {
    const addition = redactDrawingText(text, 1200);
    if (!addition) return;
    steering = [steering, addition].filter(Boolean).join('\n');
    allowStudy &&= text.length <= 1200 && steering.length <= 1200;
    steering = steering.slice(-1200);
    if (scene.rows) {
      // Ambiguous corrections must not leave obsolete quantities on the board.
      scene = (allowStudy && reviseTable(scene, prompt, steering)) || { nodes: [], notes: [] };
    }
  }
  if (resume?.steering) supplement(resume.steering);
  let frame = buildFrameSketch(prompt, scene, startedAt);

  function seal() {
    if (stage === 'live') stage = 'sealed';
  }
  function stop() {
    stage = 'closed';
    signal.removeEventListener('abort', stop);
    lifetime.abort();
  }

  async function composeFinal(rawText, passages, signal, preview, onActivity) {
    const inline = allowStudy && checkInputs(scene, prompt, steering);
    const batches = passageBatches(passages, SLIDING_WINDOW_BATCH_SIZE);
    const coveredIds = new Set();
    const structured = parseStructuredAnswer(rawText, passages);
    let draft = {
      ...scene,
      fromAnswer: true,
      startedAt,
      coverage: { covered: 0, total: passages.length },
    };

    let lastResult;
    let timedOut = false;
    const sent = new Set();
    // A completed window needs at least one accepted citation in that window.
    // Keep the number of distinct citations separate from window progress.
    const finish = async (input, accept, recovery = false) => {
      for (const p of input.answer) sent.add(p.id);
      const controller = new AbortController();
      const callSignal = AbortSignal.any([signal, controller.signal]);
      let timer;
      const refresh = () => {
        if (callSignal.aborted) return;
        onActivity?.();
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort('timeout'), DRAFT_TIMEOUT_MS);
      };
      refresh();
      const cancelled = new Promise(resolve => callSignal.addEventListener('abort', () => resolve('aborted'), { once: true }));
      try {
        return await Promise.race([cancelled, generate({
          threadId, answerId, ref, phase: 'final', signal: callSignal, input, recovery,
          push: (...args) => !callSignal.aborted && accept(...args), onActivity: refresh,
        })]);
      } catch {
        return 'error';
      } finally {
        clearTimeout(timer);
        timedOut ||= controller.signal.reason === 'timeout';
        controller.abort();
      }
    };

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      if (signal.aborted) return;
      const batch = batches[batchIndex];
      const isLastBatch = batchIndex === batches.length - 1;
      const visiblePassages = passages.slice(0, batch.at(-1).id);
      let batchAccepted = false;
      const push = lineDecoder(line => {
        if (signal.aborted) return;
        const safe = redactDrawingText(line, 1025);
        const next = (inline && applyCheck(draft, inline, safe))
          || composeLine(draft, safe, visiblePassages, isLastBatch, undefined, passages);
        if (!next) return;
        const prior = new Set(citedItems(draft));
        if (citedItems(next).some(p => !prior.has(p) && batch.some(item => item.id === p.source))) batchAccepted = true;
        draft = next;
        preview({
          ...draft, version, stage: 'draft', finishing: true,
          coverage: { covered: coveredIds.size, total: passages.length },
        });
        return Boolean(draft.conclusion) || (!isLastBatch && batchAccepted);
      });

      const batchInput = {
        question: prompt, steering, answer: batch,
        sketch: batchIndex === 0 ? scene : draft, final: isLastBatch,
        ...(batches.length > 1 ? { batch: { index: batchIndex + 1, total: batches.length } } : {}),
        ...(inline && batchIndex === 0 ? { evidence: inline } : {}),
      };
      lastResult = await finish(batchInput, push);
      if (signal.aborted) return;
      if (timedOut || lastResult === 'truncated' || lastResult === 'error') break;
      if (batchAccepted) for (const p of batch) coveredIds.add(p.id);
      draft = { ...draft, coverage: { covered: coveredIds.size, total: passages.length } };
    }

    if (lastResult === 'truncated' && !draft.conclusion && !signal.aborted && !timedOut) {
      // One unused pass. Preserve original source ids and
      // validate against exactly the passages that were sent on this pass.
      const answerSlice = passages.length > 4 ? [...passages.slice(0, 2), ...passages.slice(-2)] : passages;
      const input = { answer: answerSlice, final: true, conclusionOnly: !!(draft.points?.length || draft.flow) };
      let recovered = draft;
      const conclude = lineDecoder(line => {
        if (signal.aborted) return;
        const next = composeLine(recovered, redactDrawingText(line, 1025), answerSlice, true, input);
        if (!next) return;
        recovered = next;
        preview({ ...recovered, version, stage: 'draft', finishing: true });
        return true;
      });
      const recoveryResult = await finish(input, conclude, true);
      draft = recovered;
      if (draft.conclusion && !timedOut && recoveryResult !== 'error' && recoveryResult !== 'truncated') {
        for (const p of answerSlice) coveredIds.add(p.id);
      }
    }

    if (signal.aborted) return;

    const coverage = { covered: coveredIds.size, total: passages.length };
    const fullCoverage = coverage.covered === coverage.total && coverage.total > 0;
    if (structured?.evidenceTable && !draft.evidenceTable && !draft.evidenceRows?.length) {
      draft = { ...draft, evidenceTable: structured.evidenceTable };
    }
    const citations = citedItems(draft);
    const sourceStats = { sent: sent.size, cited: new Set(citations.map(p => p.source).filter(Boolean)).size };
    draft = { ...draft, sourceStats };

    const hasInk = citations.length || draft.checks?.length;
    if (timedOut && hasInk) {
      return { ...draft, version: ++version, stage: 'draft', finalIssue: 'timeout', coverage };
    }

    // Explicitly structured answers still get the artist pass. Only use the
    // deterministic interpretation when the artist did not deliver a conclusion.
    if (!draft.conclusion && structured) {
      const complete = structured.coverage.covered === passages.length;
      return {
        ...scene, ...structured, fromAnswer: true, title: frame.title, version: ++version, startedAt,
        ...(complete ? { stage: 'final', finalized: true } : { stage: 'partial', finalIssue: 'partial' }),
      };
    }
    if (!hasInk && lastResult !== 'truncated') return;
    if (!draft.conclusion || !fullCoverage) {
      return { ...draft, version: ++version, stage: 'partial', finalIssue: lastResult === 'truncated' ? 'length' : 'partial', coverage };
    }
    return { ...draft, version: ++version, stage: 'final', finalized: true, coverage };
  }

  signal.addEventListener('abort', stop, { once: true });
  return {
    model: ref,
    get frame() { return frame; },
    seal,
    stop,
    steer(text) {
      if (stage !== 'live') return;
      supplement(text);
      frame = { ...buildFrameSketch(prompt, scene, startedAt), version: ++version };
      publish(frame);
    },
    async finalize(text, jobSignal, preview, onActivity) {
      seal();
      if (stage !== 'sealed') return;
      stage = 'finishing';
      const combined = AbortSignal.any([jobSignal, lifetime.signal]);
      try {
        if (combined.aborted) return;
        const passages = publicPassages(text);
        if (passages.length) return await composeFinal(text, passages, combined, preview, onActivity);
      } finally {
        stop();
      }
    },
  };
}

module.exports = { startLiveBoard, lineDecoder, buildFrameSketch, DRAFT_TIMEOUT_MS };
