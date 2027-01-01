import { errorText } from '../../shared/lib/error-text';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CapturedParam, PauseSnapshot, ReplayStub, TrialParam, TrialResponse } from '../../types/studio-trial';
import { hintsFor, initialFields, readFields, traceInputs, type TrialSource } from './trial-model';

function parameter({ name, value }: CapturedParam): TrialParam {
  const kind = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean'
    : typeof value === 'string' ? 'string' : 'json';
  return { name, kind, initial: value };
}

type Session = { cwd: string; scope: string; snapshot: PauseSnapshot; params: TrialParam[] };
type Answer = { query: object; result: TrialResponse; pending?: boolean };
const failure = (e: unknown) => ({ error: errorText(e) });

export function usePauseTrial(cwd: string, scope: string, path: string, enabled: boolean) {
  const [stubs, setStubs] = useState<ReplayStub[]>([]);
  const [session, setSession] = useState<Session>();
  const [document, setDocument] = useState<TrialSource>();
  const [fields, setFields] = useState<string[]>([]);
  const [resetKey, resetFields] = useState(0);
  const queue = useRef(Promise.resolve());
  const [answer, setAnswer] = useState<Answer>();
  const [test, setTest] = useState<Answer>();
  const [position, seek] = useState<{ query: object; index: number }>();
  const current = session?.cwd === cwd && session.scope === scope ? session : undefined;
  const snapshot = current?.snapshot;
  function attach(s?: PauseSnapshot) {
    const params = s?.params.map(parameter) || [];
    setStubs([]);
    setSession(s && { cwd, scope, snapshot: s, params });
    setFields(initialFields(params));
    setTest(undefined);
    setAnswer(undefined);
    seek(undefined);
  }
  useEffect(() => {
    if (session && !current) attach();
  }, [session, current]);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => attach(), 15 * 60 * 1000);
    return () => {
      clearTimeout(timer);
      void window.piApi.devStudioTrial({ cwd, action: 'drop', snapshotId: current.snapshot.id }).catch(() => {});
    };
  }, [current, cwd]);

  const query = useMemo<{ input?: { cwd: string; snapshotId: string; args: unknown[] }; error?: string } | undefined>(() => {
    if (!current) return;
    try {
      const args = readFields(current.params, fields);
      return { input: { cwd, snapshotId: current.snapshot.id, args } };
    } catch (e) { return failure(e); }
  }, [current, cwd, fields]);
  useEffect(() => {
    if (!query?.input) return;
    const input = query.input;
    let stale = false;
    const timer = setTimeout(() => {
      // A slider can change faster than a compiler process can exit.
      // Skip superseded requests without spawning another JVM for each tick.
      queue.current = queue.current.then(async () => {
        if (stale) return;
        const result = await window.piApi.devStudioTrial({ ...input, action: 'compare' }).catch(failure);
        if (!stale) setAnswer({ query, result });
      });
    }, 320);
    return () => { stale = true; clearTimeout(timer); };
  }, [query]);

  const result = answer?.query === query ? answer?.result : undefined;
  const sandbox = test?.query === query ? test : undefined;
  const { pairs, fork, start } = useMemo(() => traceInputs(result), [result]);
  const index = position && position.query === query && position.index < pairs.length ? position.index : start;
  const match = enabled && snapshot && document?.path === path && path === snapshot.path && document.source === snapshot.source;
  const hints = useMemo(() => match ? hintsFor(pairs, index, true) : [], [match, pairs, index]);

  async function replay(confirm: boolean, more: ReplayStub[] = []) {
    if (!query?.input || sandbox?.pending) return;
    const token = sandbox?.result.plan?.token;
    if (confirm && !token) return;
    const next = [...stubs.filter(old => !more.some(item => item.key === old.key)), ...more];
    if (more.length) setStubs(next);
    setTest({ query, pending: true, result: {} });
    const result = await window.piApi.devStudioTrial(confirm
      ? { cwd, action: 'replay', snapshotId: query.input.snapshotId, token: token! }
      : { ...query.input, action: 'plan', stubs: next.map(({ key, value }) => ({ key, value })) }).catch(failure);
    setTest(prev => prev?.query === query ? { query, result } : prev);
  }
  return {
    autoView: !!(sandbox?.pending || sandbox?.result.plan?.auto || sandbox?.result.replay?.auto),
    inputMode: true, snapshot, attach, setDocument, match, fields, resetKey, params: current?.params || [],
    stubs, clearStubs() { setStubs([]); setTest(undefined); },
    args: query?.input?.args, sandbox, replay, dismiss: () => setTest(undefined), canReplay: !!query?.input,
    result, pairs, fork, index, hints, error: query?.error || result?.error,
    message: !result ? '正在用固定源码试算两组输入…' : '',
    go(i: number) { if (query && i >= 0 && i < pairs.length) seek({ query, index: i }); },
    edit(i: number, value: string) {
      setTest(undefined);
      setFields(values => values.map((v, j) => i === j ? value : v));
    },
    reset() {
      if (!current) return;
      setTest(undefined);
      setFields(initialFields(current.params));
      resetFields(i => i + 1);
    },
  };
}
export type PauseTrialState = ReturnType<typeof usePauseTrial>;
