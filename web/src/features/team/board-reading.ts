import type { TeamThreadDiffFile, TeamThreadEvent } from '../../types/team';
import type { BoardHtmlCard } from './board-v2';
import { stripFinalBoardText, stripLiveBoardProtocolText, type RoomTraceStep } from './room-trace-text.ts';


export type OpenUIBoard = { version: 1; kind: 'openui'; alt: string; response: string; revisions?: Record<string, number>; highlighted?: string[]; hasTodos?: boolean; implicitTitle?: boolean };
export type InteractiveBoard = OpenUIBoard | (Omit<OpenUIBoard, 'version' | 'kind'> & { version: 2; kind: 'board' });
export type ReadingScene = BoardHtmlCard | InteractiveBoard;
export function interactiveBoard(scene?: ReadingScene): scene is InteractiveBoard {
  return scene?.kind === 'openui' || scene?.kind === 'board';
}

export type ReadingEdit = {
  at: number;
  revision?: number;
  pendingAt?: number;
  phase: string;
  model: string;
  outcome: string;
  detail?: string;
  stage?: 'thinking' | 'drawing';
  metrics?: { outputTokens?: number; maxTokens?: number; completedBlocks?: number };
  ids: string[];
  kind?: 'diagram' | 'layout';
  alt?: string;
  sourceHash?: string;
  texts?: string[];
  scene?: ReadingScene;
  layout?: string;
  archived?: boolean;
};
export type ReadingPart = { key: string; text: string; line?: number; scene?: BoardHtmlCard };
export type Delivery = {
  sha: string; branch: string; verified: boolean; review: string;
  files?: { name: string; added: number; removed: number }[];
};

export type OpenUIAnswerSplit = {
  hasOpenUI: boolean;
  prose: string;
  openuiCode: string;
  title: string;
  closed: boolean;
};

const FENCED_OPENUI_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[ \t]*(?:openui-lang|openui|weave-board)\b[^\n]*(?:\n([\s\S]*?))?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/i;
const ROOT_OPENUI_RE = /^\s*root\s*=\s*(?:Card|Stack)\s*\(/m;

function extractOpenUITitle(code: string): string {
  if (code.startsWith('{')) {
    try {
      const { title } = JSON.parse(code.split('\n')[0]);
      if (typeof title === 'string' && title.trim()) return title.trim().slice(0, 120);
    } catch { /* incomplete line */ }
  }
  const header = code.match(/\b(?:CardHeader|InlineHeader)\s*\(\s*"((?:[^"\\]|\\.)*)"/);
  if (header) {
    try {
      const parsed = JSON.parse(`"${header[1]}"`);
      if (typeof parsed === 'string' && parsed.trim()) return parsed.trim().slice(0, 120);
    } catch { /* fallback */ }
  }
  return '交互画板';
}

export function splitOpenUIAnswer(raw: string, { streaming = false }: { streaming?: boolean } = {}): OpenUIAnswerSplit {
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) {
    return { hasOpenUI: false, prose: text, openuiCode: '', title: '交互画板', closed: false };
  }
  const fenced = text.match(FENCED_OPENUI_RE);
  if (fenced && typeof fenced.index === 'number') {
    const fence = fenced[1];
    const code = (fenced[2] || '').trim();
    const closed = new RegExp(`\\n[ \\t]*${fence}[ \\t]*(?:\\n|$)`).test(fenced[0]);
    if (streaming || closed || ROOT_OPENUI_RE.test(code)) {
      const before = text.slice(0, fenced.index).trimEnd();
      const after = text.slice(fenced.index + fenced[0].length).trimStart();
      const prose = [before, after].filter(Boolean).join('\n\n').trim();
      return {
        hasOpenUI: true,
        prose,
        openuiCode: code,
        title: extractOpenUITitle(code),
        closed,
      };
    }
  }
  const trimmed = text.trim();
  if (ROOT_OPENUI_RE.test(trimmed)) {
    const startIdx = trimmed.search(ROOT_OPENUI_RE);
    const code = trimmed.slice(startIdx).trim();
    const prose = trimmed.slice(0, startIdx).trim();
    return {
      hasOpenUI: true,
      prose,
      openuiCode: code,
      title: extractOpenUITitle(code),
      closed: !streaming,
    };
  }
  return { hasOpenUI: false, prose: text, openuiCode: '', title: '交互画板', closed: false };
}

export function readingEdits(event?: TeamThreadEvent): ReadingEdit[] {
  return Array.isArray(event?.payload?.readingLog) ? event.payload.readingLog : [];
}

function hasRenderedContent(scene?: ReadingScene): boolean {
  if (!scene) return false;
  if (scene.kind === 'html') return Boolean(scene.shellHtml || scene.html);
  if (!scene.response) return false;
  if (scene.kind === 'board') return scene.version === 2 && !!scene.response.trim();
  const source = scene.response.trim();
  if (!source) return false;
  // Only render official OpenUI programs (Card / Stack root); legacy custom Board(...) degrades to original text.
  return /^\s*root\s*=\s*(?:Card|Stack)\s*\(/m.test(source);
}

// Only receive the public answer channel. Suppress control fences even
// when the model has sent only a prefix of the opening fence.
export function boardProse(text: string, streaming: boolean): string {
  const clean = stripLiveBoardProtocolText(text, { settled: !streaming });
  const visible = splitOpenUIAnswer(clean, { streaming }).prose
    .replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[ \t]*(?:pi-(?:decision|dag|result)|openui(?:-lang)?|weave-board)\b[^\n]*\n?[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/gi, '');
  // A closing fence commits the final edge even before more prose arrives.
  if (!streaming || (/\n {0,3}(?:`+|~+)[ \t]*$/u.test(visible) &&
    /^ {0,3}(?:`{3,}|~{3,})weave[ \t]*$/imu.test(visible))) return visible.trim();
  return visible.replace(/(?:^|\n)[ \t]*(?:[`~]{1,}[ \t]*[\w-]*|root\s*=\s*\w*)[ \t]*$/i, '').trim();
}

// The last contiguous public passage moves into processSteps when work
// starts. Reuse the filtered text at its original offsets, even after a
// remount. Never fill a gap with a tool result or a reasoning step.
export function previousPublicPassage(steps: readonly RoomTraceStep[]) {
  let end = steps.length;
  while (end && steps[end - 1].kind !== 'text') end--;
  if (!end) return;
  let start = end - 1;
  while (start && steps[start - 1].kind === 'text') start--;
  const text = steps.slice(start, end).map(s => s.kind === 'text' ? s.text.trim() : '').join('\n\n');
  const last = steps[end - 1];
  return { start, text: boardProse(text, false), closed: last.kind === 'text' && /\n[ \t]*$/u.test(last.text) };
}

// Only completed public remarks can become asides. The unfinished tail stays
// in the live Markdown answer until a new work step closes that passage.
export function latestBoardRemark(steps: readonly { kind: string; text?: string }[]) {
  const seen = new Set<string>();
  let latest = '';
  for (const step of steps) {
    if (step.kind !== 'text' || !step.text) continue;
    const text = boardProse(step.text, false);
    const key = text.replace(/\s+/gu, ' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    latest = text;
  }
  return latest;
}

// Compute from the last visible update, not the last arrival. When text
// changes React cancels the old timer, so only the newest note is published.
export function scheduleBoardRemark(shownAt: number, publish: () => void) {
  const remaining = shownAt + 12_000 - Date.now();
  if (remaining <= 0) return publish();
  const timer = setTimeout(publish, remaining);
  return () => clearTimeout(timer);
}

export function hasBoardQuestion(prompt: string) {
  const text = prompt.trim();
  return Boolean(text) && !/^(?:你好|您好|嗨|哈[喽啰]|hello|hi|hey)[\s，,。.！!？?]*$/iu.test(text);
}

export function latestReadingDiagram(event?: TeamThreadEvent): ReadingEdit | undefined {
  if (event?.payload?.boardPresentation === null) return undefined;
  const presentation = event?.payload?.boardPresentation as ReadingEdit | undefined;
  const localOrDirected = event?.payload?.boardDirected || Number(event?.payload?.readingVersion) >= 2;
  const original = (!localOrDirected || presentation?.phase === 'manual') && interactiveBoard(presentation?.scene) && hasRenderedContent(presentation.scene)
    ? presentation : undefined;
  if (original?.outcome === 'pending') return original;
  // A successful manual redraw replaces the inline diagram for this answer.
  // Failed/partial redraws leave the previous accepted version visible.
  const edits = readingEdits(event);
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i];
    if (localOrDirected && edit.phase !== 'manual') continue;
    if (original && (edit.phase !== 'manual' || edit.outcome !== 'applied')) continue;
    if (
      edit.kind === 'diagram'
      && (edit.outcome === 'applied' || (edit.outcome === 'pending' && interactiveBoard(edit.scene)))
      && (interactiveBoard(edit.scene) || edit.scene?.kind === 'html')
      && hasRenderedContent(edit.scene)
    ) {
      return edit;
    }
  }
  return original;
}

export function isReadingDiagramPending(event?: TeamThreadEvent): boolean {
  return readingEdits(event).some(edit => edit.outcome === 'pending');
}

export const READING_ACTIONS: Record<string, string> = {
  read: '读取文件',
  write: '写入文件',
  edit: '编辑文件',
  patch: '应用补丁',
  bash: '运行命令',
  command: '运行命令',
  todo: '更新任务',
  grep: '搜索内容',
  find: '查找文件',
  ls: '浏览目录',
  subagent: '委派任务',
};

export function activitySummary(name?: string) {
  return (name && READING_ACTIONS[name]) || '执行中';
}

const SENTINEL_STOP_NOTICES = new Set([
  '执行已手动停止',
  '已停止执行',
  '上次生成因应用重启而中断。',
  '已完成本轮执行',
]);

export function extractPublicFinalText(event?: TeamThreadEvent, fallback = ''): string {
  const finalContent = event?.payload?.finalContent;
  if (typeof finalContent === 'string') {
    const steps = event?.payload?.steps;
    return boardProse(Array.isArray(steps) ? stripFinalBoardText(finalContent, steps) : finalContent, false);
  }
  if (fallback.trim()) return fallback;
  if (event?.payload?.hasAnswer === false) return '';
  const raw = String(event?.content || '').trim();
  if (!raw) return '';
  if ((event?.payload?.stopped || event?.payload?.interrupted || event?.payload?.cancelled) && SENTINEL_STOP_NOTICES.has(raw)) {
    return '';
  }
  return raw;
}

/**
 * Deduplicate file paths, filter non-concrete globs, and prepend the shortest
 * parent directory suffix whenever multiple files share the same basename.
 */
export function formatDisambiguatedFilePills(paths: readonly string[]): Array<{ path: string; label: string }> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const clean = String(raw || '').trim();
    if (!clean || /[*?]/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
  }
  const split = unique.map(p => ({ path: p, segs: p.split(/[\\/]/).filter(Boolean) }));
  const baseCounts = new Map<string, number>();
  for (const item of split) {
    const base = item.segs.at(-1) || item.path;
    baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
  }
  return split.map(({ path, segs }) => {
    const base = segs.at(-1) || path;
    if ((baseCounts.get(base) || 0) <= 1 || segs.length <= 1) {
      return { path, label: base };
    }
    for (let depth = 2; depth <= segs.length; depth++) {
      const candidate = segs.slice(-depth).join('/');
      const collides = split.some(other => other.path !== path && other.segs.slice(-depth).join('/') === candidate);
      if (!collides) return { path, label: candidate };
    }
    return { path, label: path };
  });
}

// Resolve from the original file tool call only at the point of interaction.
// publicAttempt deliberately contains no directories, arguments or commands.
function collectToolPaths(event: TeamThreadEvent | undefined, cwd: string, paths: Set<string>, edits: Set<string>) {
  const payload = event?.payload;
  const steps = Array.isArray(payload?.steps) ? payload.steps.filter(s => s?.kind === 'tool') : [];
  const tools = steps.length ? steps : Array.isArray(payload?.toolCalls) ? payload.toolCalls : [];
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const windows = /^[a-z]:/i.test(root);
  for (const tool of tools) {
    if (!tool || !['read', 'edit', 'write', 'patch'].includes(tool.name)) continue;
    const args = tool.arguments;
    const raw = args?.path ?? args?.filePath ?? args?.file_path ??
      (typeof tool.summary === 'string' && tool.summary.length < 140 ? tool.summary : '');
    if (typeof raw !== 'string' || raw.length >= (tool.name === 'read' ? 1500 : 400)
      || /[\u0000-\u001f*?<>|]|…$|\.{3}$/.test(raw)) continue;
    let path = raw.trim().replace(/\\/g, '/');
    const inside = windows ? path.toLowerCase().startsWith(root.toLowerCase() + '/') : path.startsWith(root + '/');
    if (root && inside) path = path.slice(root.length + 1);
    if (!path || /^(?:\/|~|[a-z][\w+.-]*:)|(?:^|\/)\.\.(?:\/|$)|\/$/i.test(path)) continue;
    path = path.split('/').filter(part => part && part !== '.').join('/');
    if (!path) continue;
    paths.add(path);
    if (tool.name !== 'read' && ['completed', 'done', 'success'].includes(tool.status)) edits.add(path);
  }
}

// The worktree can contain earlier rounds, concurrent branches and user edits.
// It may enrich a confirmed edit with a current diff, never supply membership.
export function boardNodeFiles(events: TeamThreadEvent[], cwd: string, diff: TeamThreadDiffFile[] = []) {
  const paths = new Set<string>();
  const edits = new Set<string>();
  for (const event of events) collectToolPaths(event, cwd, paths, edits);
  return {
    targets: formatDisambiguatedFilePills([...paths]),
    files: diff.filter(file => edits.has(file.path)),
  };
}

export function boardToolFiles(event: TeamThreadEvent | undefined, cwd: string) {
  return boardNodeFiles(event ? [event] : [], cwd).targets;
}

// Split only at whole lines. Large cells and long unbroken lines remain native HTML,
// so a single over-size fragment never has to enter the auxiliary iframe.
function chunks(key: string, text: string, offset: number, preview: boolean): ReadingPart[] {
  const lines = text.split('\n');
  const fence = lines[0]?.match(/^\s*(`{3,}|\x7e{3,})/);
  const table = !fence && lines[0]?.includes('|') && /^\s*\|?\s*:?-+/.test(lines[1] || '') && lines[1].includes('|');
  if (lines.length <= 60) return [{ key, text }];
  const start = fence ? 1 : table ? 2 : 0;
  const header = lines.slice(0, start);
  const close = fence && lines.at(-1)?.trim().startsWith(fence[1]) ? lines.pop() : fence?.[1];
  const result: ReadingPart[] = [];
  const size = 48;
  for (let i = start; i < lines.length; i += size) {
    const body = [...header, ...lines.slice(i, i + size)];
    if (close) body.push(close);
    result.push({ key: key + ':' + i, line: fence ? offset + i + 1 : undefined, text: body.join('\n') });
    if (preview) break;
  }
  return result;
}

// Use only explicit section titles, never a sentence guessed to be the conclusion.
// The same paragraph index drives navigation and the verified editor fragments.
function heading(text: string) {
  const line = text.split('\n', 1)[0].trim();
  if (line.length > 56) return '';
  const title = line.match(/^#{1,4}\s+(.+)$/)?.[1] ||
    (/^[一二三四五六七八九十百]+、[^\n。！？；]+$/.test(line) ? line : '');
  return title && !title.includes('](') ? title : '';
}

export function readingSections(eventId: string, text: string) {
  if (text.length < 640) return [];
  const sections: { key: string; title: string; labels: string[] }[] = [];
  let fenced = false;
  for (const [i, block] of text.split(/\n\s*\n/).entries()) {
    const markers = (block.match(/^ *(?:```|~~~)/gm) || []).length;
    if (!fenced && !markers) {
      const title = heading(block);
      const last = sections.at(-1);
      if (title) sections.push({ key: eventId + '/' + i, title, labels: [] });
      else if (last && last.labels.length < 4) {
        // A short explicit label before a full-width colon can identify the topic.
        // Never cut a sentence, number or exception into a made-up preview.
        const label = block.match(/^([\p{L}\d /·-]{2,15})：/u)?.[1];
        if (label && !last.labels.includes(label)) last.labels.push(label);
      }
    }
    if (markers % 2) fenced = !fenced;
  }
  return sections.length >= 2 ? sections : [];
}

export function readingParts(event: TeamThreadEvent, raw: string, preview = false, linkedPlan = false): ReadingPart[] {
  const parts: ReadingPart[] = [];
  // Keep fenced code together even if it contains blank lines. Protocol data stays
  // in the original transcript. Incomplete protocol JSON must not flash on the board.
  // The observer indexes paragraphs by these same separators. Preserve the exact
  // whitespace between them, especially blank lines inside code and line numbers.
  const split = raw.split(/(\n\s*\n)/);
  const groups = split.filter((_, index) => index % 2 === 0);
  const proposals = readingEdits(event).filter(r => r.outcome === 'applied' && r.scene?.kind === 'html');
  let offset = 0;
  for (let i = 0; i < groups.length;) {
    const start = i;
    const key = event.id + '/' + start;
    let text = groups[i++];
    let open = (text.match(/^ *(?:```|~~~)/gm) || []).length % 2;
    while (open && i < groups.length) {
      const tail = groups[i++];
      open = (open + (tail.match(/^ *(?:```|~~~)/gm) || []).length) % 2;
      text += split[(i - 1) * 2 - 1] + tail;
    }
    const proposal = proposals.find(r => r.ids[0] === key && r.texts?.length === r.ids.length &&
      r.ids.every((id, n) => id === event.id + '/' + (start + n) && r.texts?.[n] === groups[start + n]?.trim() && !heading(groups[start + n])));
    if (proposal?.scene && proposal.scene.kind === 'html') {
      i = start + proposal.ids.length;
      text = split.slice(start * 2, i * 2 - 1).join('');
      parts.push({ key, text, scene: proposal.scene });
    } else {
      const visible = text.replace(/^(?: *)```pi-(?:dag|result|decision)\b[\s\S]*?(?:```|(?![\s\S]))/gm, match => {
        if (!match.endsWith('```')) return event.resolved ? match : '';
        try {
          const value = JSON.parse(match.slice(match.indexOf('\n'), -3));
          if (match.trimStart().startsWith('```pi-dag')) return linkedPlan ? '' : match;
          return [value.summary || value.question, match].filter(Boolean).join('\n\n');
        } catch { return match; }
      });
      if (visible.trim()) parts.push(...chunks(key, visible, offset, preview));
    }
    const delimiter = split[i * 2 - 1] || '';
    offset += (text.match(/\n/g)?.length || 0) + (delimiter.match(/\n/g)?.length || 0);
  }
  return parts;
}

// Follow a complete, unambiguous ordering written in the answer. A partial
// stream, a code sample or competing alternatives must not reshuffle the data.
export function orderSketchRows<T extends { cells: string[] }>(rows: T[], prose: string): T[] {
  if (rows.length < 2 || !prose) return rows;
  const labels = rows.map(row => row.cells[0]);
  if (new Set(labels).size !== rows.length || labels.some(s => !s || /^\d+$/.test(s))) return rows;
  const lead = prose.slice(0, 512).split(/\n\s*\n/)[0];
  if (/[`~]|(?:不是|不要|排除|错误|原本|原先|不选|避免)/.test(lead)) return rows;
  const parts = lead.replaceAll('**', '').split(/\s*(?:→|->|⟶|⇒)\s*/u);
  if (parts.length !== rows.length) return rows;
  parts[0] = parts[0].split(/[\s：:,，。；、（(]/).at(-1)!;
  parts[parts.length - 1] = parts.at(-1)!.split(/[\s：:,，。；、）).!！]/)[0];
  if (new Set(parts).size !== rows.length || !parts.every(item => labels.includes(item))) return rows;
  return parts.map(item => rows[labels.indexOf(item)]);
}

// Keep commands, raw tool output and internal traces out of the display model.
export function publicAttempt(event: TeamThreadEvent): TeamThreadEvent {
  const p = event.payload || {};
  const boardSketch = event.resolved ? p.boardSketch : p.liveSketch;
  let finalContent = typeof p.finalContent === 'string' ? p.finalContent : undefined;
  if (finalContent === undefined && event.resolved && Array.isArray(p.steps) && p.steps.length > 0) {
    const trailing: string[] = [];
    let hasPriorNonText = false;
    for (let i = p.steps.length - 1; i >= 0; i--) {
      const step = p.steps[i] as { kind?: string; text?: string } | undefined;
      if (step?.kind === 'text') {
        const chunk = typeof step.text === 'string' ? step.text.trim() : '';
        if (chunk) trailing.unshift(chunk);
      } else {
        hasPriorNonText = true;
        break;
      }
    }
    if (hasPriorNonText && (trailing.length || p.steps.some(step => step?.kind === 'text'))) {
      finalContent = trailing.join('\n\n');
    }
  }
  if (finalContent !== undefined && Array.isArray(p.steps)) finalContent = stripFinalBoardText(finalContent, p.steps);
  return { ...event, payload: {
    stopped: p.stopped, interrupted: p.interrupted, cancelled: p.cancelled, error: p.error, hasAnswer: p.hasAnswer,
    ...(boardSketch ? { boardSketch } : {}),
    ...(p.readingVersion ? { readingVersion: p.readingVersion } : {}),
    ...(p.boardDirected ? { boardDirected: true } : {}),
    // Preserve explicit null as well: undo must not revive a stale program.
    ...(p.boardPresentation !== undefined ? { boardPresentation: p.boardPresentation } : {}),
    ...(p.readingCardState ? { readingCardState: p.readingCardState } : {}),
    ...(finalContent !== undefined ? { finalContent: boardProse(finalContent, false) } : {}),
    todos: p.todos, readingLog: p.readingLog, activity: readingTools([event]),
  } };
}

export type ReadingToolActivity = {
  name: string;
  status: string;
  file?: string;
  detail?: string;
};

export type LiveBoardProgressSummary = {
  total: number;
  categories: Array<{ label: string; count: number; tone: 'edit' | 'verify' | 'explore' | 'other' }>;
  modifiedFiles: string[];
  readFiles: string[];
  recentSteps: Array<{
    key: string;
    label: string;
    file?: string;
    count: number;
    status: string;
  }>;
};

export function classifyBashActivity(summary: string): string | undefined {
  const text = summary.trim();
  if (!text) return undefined;
  if (/\b(?:pytest|vitest|jest|mocha|unittest|go\s+test|cargo\s+test|pnpm\s+(?:run\s+)?test|npm\s+(?:run\s+)?test|node\s+--test)\b/i.test(text)) {
    return '运行测试';
  }
  if (/\b(?:tsc|ruff|eslint|mypy|flake8|prettier|cargo\s+check|pnpm\s+(?:run\s+)?(?:build|lint|typecheck)|npm\s+(?:run\s+)?(?:build|lint|typecheck)|vite\s+build)\b/i.test(text)) {
    return '检查与构建';
  }
  if (/\bgit\s+(?:status|diff|log|branch|show|rev-parse|worktree\s+list)\b/i.test(text)) {
    return '检查 Git';
  }
  if (/\bgit\s+(?:add|commit|merge|rebase|checkout|switch|cherry-pick|stash|worktree)\b/i.test(text)) {
    return '操作 Git';
  }
  if (/(?:^|[;&|]\s*)(?:rg|grep|egrep|fgrep|find|fd|ls|tree)\b/i.test(text)) {
    return '搜索代码';
  }
  if (/(?:^|[;&|]\s*)(?:sed\s+-n|cat|head|tail|wc|nl)\b/i.test(text)) {
    return '查看代码';
  }
  return undefined;
}

export function readingToolLabel(tool: Pick<ReadingToolActivity, 'name' | 'detail'>): string {
  return tool.detail || READING_ACTIONS[tool.name] || '其他工具';
}

function classifyCategoryTone(
  name: string,
  detail?: string,
): 'edit' | 'verify' | 'explore' | 'other' {
  if (name === 'write' || name === 'edit' || name === 'patch' || detail === '操作 Git') return 'edit';
  if (detail === '运行测试' || detail === '检查与构建') return 'verify';
  if (
    name === 'read'
    || name === 'grep'
    || name === 'find'
    || name === 'ls'
    || detail === '查看代码'
    || detail === '搜索代码'
    || detail === '检查 Git'
  ) {
    return 'explore';
  }
  return 'other';
}

export function summarizeLiveBoardProgress(
  tools: readonly ReadingToolActivity[],
  maxSteps = 6,
): LiveBoardProgressSummary {
  const categoryMap = new Map<string, { label: string; count: number; tone: 'edit' | 'verify' | 'explore' | 'other' }>();
  const modifiedSet = new Set<string>();
  const modifiedOrder: string[] = [];
  const readOrder: string[] = [];
  const collapsed: LiveBoardProgressSummary['recentSteps'] = [];

  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i];
    const label = readingToolLabel(tool);
    const tone = classifyCategoryTone(tool.name, tool.detail);
    const existing = categoryMap.get(label);
    if (existing) {
      existing.count += 1;
    } else {
      categoryMap.set(label, { label, count: 1, tone });
    }

    if (tool.file) {
      if (tool.name === 'write' || tool.name === 'edit' || tool.name === 'patch') {
        modifiedSet.add(tool.file);
        const idx = modifiedOrder.indexOf(tool.file);
        if (idx >= 0) modifiedOrder.splice(idx, 1);
        modifiedOrder.unshift(tool.file);
      } else if (tool.name === 'read') {
        const idx = readOrder.indexOf(tool.file);
        if (idx >= 0) readOrder.splice(idx, 1);
        readOrder.unshift(tool.file);
      }
    }

    const prev = collapsed.at(-1);
    if (
      prev
      && prev.status !== 'running'
      && tool.status !== 'running'
      && prev.label === label
      && prev.file === tool.file
      && prev.status === tool.status
    ) {
      prev.count += 1;
    } else {
      collapsed.push({
        key: `${i}:${label}:${tool.file || ''}:${tool.status}`,
        label,
        ...(tool.file ? { file: tool.file } : {}),
        count: 1,
        status: tool.status,
      });
    }
  }

  const readFiles = readOrder.filter(file => !modifiedSet.has(file));
  const categories = [...categoryMap.values()].sort((a, b) => b.count - a.count);

  return {
    total: tools.length,
    categories,
    modifiedFiles: modifiedOrder,
    readFiles,
    recentSteps: collapsed.slice(-maxSteps),
  };
}

export function readingTools(events: TeamThreadEvent[]): ReadingToolActivity[] {
  const actions = new Map<string, ReadingToolActivity>();
  for (const event of events) {
    if (Array.isArray(event.payload?.activity)) {
      event.payload?.activity.forEach((a, i) => actions.set(event.id + '/' + i, a));
      continue;
    }
    const steps = Array.isArray(event.payload?.steps) ? event.payload?.steps.filter(s => s.kind === 'tool') : [];
    const tools = steps.length ? steps : Array.isArray(event.payload?.toolCalls) ? event.payload?.toolCalls : [];
    for (const tool of tools) {
      const name = tool.name === 'bash' ? 'command' : /^(read|write|edit|patch|todo|find|ls|grep|subagent)$/.test(tool.name) ? tool.name : 'other';
      const raw = tool.arguments?.path ?? tool.arguments?.filePath ?? tool.arguments?.file_path ?? tool.summary;
      const file = /^(read|write|edit|patch)$/.test(name) && typeof raw === 'string' && !/[\n\r;&|<>]/.test(raw)
        ? raw.split(/[/\\]/).at(-1) : undefined;
      const detail = name === 'command' && typeof tool.summary === 'string'
        ? classifyBashActivity(tool.summary)
        : undefined;
      const status = tool.status === 'running' && event.resolved ? 'interrupted' : tool.status;
      actions.set(event.id + '/' + tool.id, {
        name,
        status,
        ...(file ? { file } : {}),
        ...(detail ? { detail } : {}),
      });
    }
  }
  return [...actions.values()];
}

