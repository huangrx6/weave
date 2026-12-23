'use strict';

const { redactDrawingText } = require('./board-records.cjs');

const { checkInputs, applyCheck, reviseTable, sourceTable } = require('./board-checks.cjs');

const {
  SLIDING_WINDOW_BATCH_SIZE,
  composeLine,
  publicPassages,
  passageBatches,
} = require('./board-composer.cjs');
const { parseStructuredAnswer } = require('./board-structured-parser.cjs');

const DRAFT_TIMEOUT_MS = 24000;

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

// Automatic turns are local projections. A decoder may be supplied for
// replaying recorded command streams, but this module has no provider access.
function startLiveBoard({ threadId, answerId, question, signal, publish, resume }, generate, ref) {
  if (signal.aborted || !question?.trim()) return;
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
    // Local finalization runs inline, without an intermediate loading state.
    local: !generate,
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
        // A long or unstructured answer stays intact in the local Markdown
        // view and the player can illustrate its individual public statements.
        if (!generate && text.length > 128 * 1024) return;
        const passages = publicPassages(text);
        if (!passages.length) return;
        if (generate) return await composeFinal(text, passages, combined, preview, onActivity);
        const parsed = parseStructuredAnswer(text, passages);
        if (!parsed || parsed.coverage.covered !== parsed.coverage.total) return;
        return { ...scene, ...parsed, fromAnswer: true, title: frame.title, startedAt,
          version: ++version, stage: 'final', finalized: true };
      } finally {
        stop();
      }
    },
  };
}

module.exports = { startLiveBoard, lineDecoder, buildFrameSketch, DRAFT_TIMEOUT_MS };
