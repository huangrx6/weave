import { errorText } from '../../shared/lib/error-text';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudioRequest, StudioSnapshot } from '../../types/dev-studio';
import type { TeamThreadDiff, TeamThreadDiffFile } from '../../types/team';
import type { GitState } from '../../types/git-types';
import { INITIAL_CHANGE_COUNT } from './editor-changes';

export function useStudio(cwd: string) {
  const [state, set] = useState<StudioSnapshot>({configs:[], points:[], runs:[]});
  const [error, report] = useState('');
  const [busy, lock] = useState(false);
  const visible = useRef('');
  const consoleCache = useRef<{id:string; version:number; log:string}>(undefined);
  const seq = useRef(0);
  const applied = useRef(0);
  const pending = useRef(false);
  const request = useCallback(async (input: Omit<StudioRequest, 'cwd'>) => {
    const id = ++seq.current;
    const outputId = visible.current;
    const cached = consoleCache.current?.id === outputId ? consoleCache.current : undefined;
    const value = await window.piApi.devStudio({cwd, ...input, outputId, knownLogVersion: cached?.version});
    if (id > applied.current) {
      applied.current = id;
      // A hidden log is omitted from IPC. Keep one unchanged buffer so switching
      // back from the terminal does not blank the output or resend it.
      const previous = consoleCache.current;
      const row = value.runs.find(item => item.id === (outputId || previous?.id));
      if (row && row.id === previous?.id && row.logVersion === previous.version) row.log = previous.log;
      else consoleCache.current = outputId && row ? {id:row.id,version:row.logVersion,log:row.log} : undefined;
      set(value);
    }
    return value;
  }, [cwd]);
  const act = useCallback(async (input: Omit<StudioRequest, 'cwd'>) => {
    try { return await request(input); } catch (e) { report(errorText(e)); }
  }, [request]);
  const watchConsole = useCallback((id: string) => {
    if (visible.current === id) return;
    visible.current = id;
    void act({action:'state'});
  }, [act]);
  const exclusive = useCallback(async (fn: () => Promise<void>) => {
    if (pending.current) return;
    lock(true);
    pending.current = true;
    report('');
    try { await fn(); } catch (err) { report(errorText(err)); }
    finally { lock(false); pending.current = false; }
  }, []);
  useEffect(() => {
    let reading = false;
    let again = false;
    let disposed = false;
    const read = async (refresh = false) => {
      if (reading) { again = true; return; }
      reading = true;
      do {
        again = false;
        await act({action: 'state', refresh});
        refresh = false;
      } while (!disposed && again);
      reading = false;
    };
    const off = window.piApi.onDevStudioChanged(root => { if (root === cwd) void read(); });
    void read(true);
    return () => { disposed = true; off(); };
  }, [cwd, act]);
  return {state, request, act, error, report, busy, exclusive, watchConsole};
}

export function useChanges(cwd: string, active: string, diff?: TeamThreadDiff) {
  const [git, setGit] = useState<GitState>();
  const [ready, mark] = useState(false);
  const [patch, setPatch] = useState('');
  const [generation, reload] = useState(0);
  const files = useMemo(() => {
    if (diff?.files.length) return diff.files;
    return git?.files.map<TeamThreadDiffFile>(f => ({path: f.path, binary:false, added:0, removed:0,
      status: [f.worktree,f.index].includes('D') ? 'deleted' : /[A?]/.test(f.worktree + f.index) ? 'added' : 'modified'})) || [];
  }, [git, diff]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // Change notifications carry opaque keys. Debounce invalidations, then re-read only this root.
    const off = window.piApi.onFilesChanged(() => {
      clearTimeout(timer);
      timer = setTimeout(() => reload(n => n+1), 500);
    });
    void window.piApi.gitWorkspaceRead(cwd, {kind:'state'}).then(value => {
      if (!cancelled) setGit(value.root === cwd ? value : undefined);
    }).catch(() => { if (!cancelled) setGit(undefined); }).finally(() => { if (!cancelled) mark(true); });
    return () => { cancelled = true; clearTimeout(timer); off(); };
  }, [cwd,generation]);
  useEffect(() => {
    let cancelled = false;
    setPatch('');
    if (!diff?.files.length && git) {
      // Only fetch the initial list or the file being read, regardless of its list position.
      const rows = active ? git.files.filter(row => row.path === active) : git.files.slice(0, INITIAL_CHANGE_COUNT);
      void Promise.all(rows.map(async row => {
        const item = await window.piApi.gitWorkspaceRead(cwd, {kind:'diff', layer:row.worktree.trim() ? 'worktree' : 'index',
          previousPath:row.previousPath, path:row.path}).catch(() => undefined);
        return item?.truncated || item?.binary ? '' : item?.patch || '';
      })).then(chunks => { if (!cancelled) setPatch(chunks.join('\n')); });
    }
    return () => { cancelled = true; };
  }, [cwd, active, git, diff]);
  return { files, branch:git?.branch, ready, refresh:()=>reload(n => n+1),
    patch: diff?.files.length ? diff.patch : patch };
}
