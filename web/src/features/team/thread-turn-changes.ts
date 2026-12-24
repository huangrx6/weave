import type { TeamThreadDiffFile, TeamThreadEvent } from '../../types/team.ts';
import type { TurnDiffFile } from '../../types/chat-types.ts';
import { countPatchLines, isEditOrWriteToolName } from '../conversation/tasks/tool-edit-diff.ts';

export type TurnFileChange = {
  path: string;
  edits: number;
  patches: TurnDiffFile[];
  added: number;
  removed: number;
  completeCounts: boolean;
};

// Trace paths are capped at 400 characters. Never navigate to a clipped path,
// an unrelated absolute path, or a file matched by its basename alone.
function projectPath(raw: unknown, cwd: string) {
  if (typeof raw !== 'string' || raw.length >= 400 || /[\u0000-\u001f*?<>|]|…$|\.{3}$/.test(raw)) return '';
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  let path = raw.replace(/\\/g, '/');
  const windows = /^[a-z]:/i.test(root);
  if (cwd && (windows ? path.toLowerCase().startsWith(root.toLowerCase() + '/') : path.startsWith(root + '/'))) {
    path = path.slice(root.length + 1);
  }
  if (/^\/|(?:^|\/)\.\.(?:\/|$)|\/\.?$/.test(path)) return '';
  path = path.split('/').filter(part => part && part !== '.').join('/');
  return /^(?:~|[a-z][\w+.-]*:)/i.test(path) ? '' : path;
}

function pathKey(path: string, cwd: string) {
  return /^[a-z]:/i.test(cwd) ? path.toLowerCase() : path;
}

// A thread's diff may span branches, rounds and the user's own edits. Its only
// role here is to link an already verified path to the current review view.
export function currentDiffPaths(files: TeamThreadDiffFile[], cwd: string) {
  const paths = new Map<string, string>();
  for (const file of files) {
    const path = projectPath(file.path, cwd);
    if (path) paths.set(pathKey(path, cwd), file.path);
  }
  return (path: string) => paths.get(pathKey(path, cwd));
}

type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function turnTools(payload: RecordValue) {
  // toolCalls is a capped mirror of steps. Prefer the full ordered trace and
  // keep only the last state of a repeated call within this answer.
  const steps = Array.isArray(payload.steps) ? payload.steps.filter(step => step?.kind === 'tool') : [];
  const tools = steps.length ? steps : Array.isArray(payload.toolCalls) ? payload.toolCalls : [];
  const byId = new Map<string | number, RecordValue>();
  tools.forEach((tool, index) => {
    if (isRecord(tool)) byId.set(typeof tool.id === 'string' && tool.id ? tool.id : index, tool);
  });
  return byId.values();
}

function fileEdits(tool: RecordValue) {
  if (!['completed', 'done', 'success'].includes(String(tool.status)) || tool.isError) return [];
  const name = String(tool.name).trim().toLowerCase();
  if (name !== 'patch' && !isEditOrWriteToolName(name)) return [];
  const args = isRecord(tool.arguments) ? tool.arguments : {};
  const patch = typeof tool.patch === 'string' ? tool.patch.replace(/\r\n/g, '\n') : '';
  const path = args.path ?? args.filePath ?? args.file_path;
  // Some editors multiplex view and mutation operations under one name.
  if (name === 'str_replace_editor' && !patch && !['create', 'str_replace', 'insert', 'undo_edit'].includes(String(args.command))
    && args.newText === undefined && args.new_string === undefined) return [];
  if (args.command === 'view') return [];
  if (/^diff --git /m.test(patch)) {
    const parts = patch.split(/(?=^diff --git )/m).filter(part => part.startsWith('diff --git '));
    // For one file, the invoked path is authoritative. Patch headers may use
    // shortened labels, quoted paths or paths from a different working root.
    if (parts.length === 1 && typeof path === 'string') return [{ path, patch }];
    return parts.flatMap(part => {
      const header = /^--- (?:a\/(.+)|\/dev\/null)\n\+\+\+ (?:b\/(.+)|\/dev\/null)$/m.exec(part);
      return header ? [{ path: header[2] || header[1], patch: part }] : [];
    });
  }
  if (/^\*\*\* Begin Patch\n/.test(patch)) {
    return patch.split(/(?=^\*\*\* (?:Update|Add|Delete) File: )/m).flatMap(part => {
      const header = /^\*\*\* (?:Update|Add|Delete) File: (.+)/.exec(part);
      return header ? [{ path: header[1], patch: part }] : [];
    });
  }
  return [{ path, patch }];
}

/** Only this answer's successful file operations, never a thread/turn-number join. */
export function turnFileChanges(event: TeamThreadEvent, cwd: string): TurnFileChange[] {
  if (event.kind !== 'agent_turn' || !event.payload) return [];
  const files = new Map<string, TurnFileChange>();
  for (const tool of turnTools(event.payload)) {
    for (const edit of fileEdits(tool)) {
      const path = projectPath(edit.path, cwd);
      if (!path) continue;
      const key = pathKey(path, cwd);
      const file: TurnFileChange = files.get(key) ?? {
        path, edits: 0, patches: [], added: 0, removed: 0, completeCounts: true,
      };
      files.set(key, file);
      file.edits++;
      const patch = edit.patch;
      const truncated = /\n\.\.\.\s*$/.test(patch);
      const { added, removed } = countPatchLines(patch);
      // A write's contents alone say nothing about what they replaced.
      if (truncated || !(added || removed)) file.completeCounts = false;
      if (!patch.trim() || !(added || removed)) continue;
      file.added += added;
      file.removed += removed;
      file.patches.push({
        path, label: path, status: 'modified', toolOnly: true, patch, truncated,
        added, removed, completeCounts: !truncated,
      });
    }
  }
  return [...files.values()];
}
