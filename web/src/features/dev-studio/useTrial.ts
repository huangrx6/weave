import { errorText } from '../../shared/lib/error-text';
import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { TrialParam, TrialRequest, TrialResponse } from '../../types/studio-trial';
import type { Point } from '../../types/dev-studio';
import { findFunction, hintsFor, initialFields, readFields, traceOf, type TrialSource } from './trial-model';

const failure = (e: unknown) => ({ error: errorText(e) });

export function useTrial(cwd: string, scope: string, path: string, enabled: boolean, compare: boolean, cursor: RefObject<Point | undefined>) {
  const [document, setDocument] = useState<TrialSource>();
  const file = enabled && document?.path === path ? document : undefined;
  const [version, refresh] = useState(0);
  const [resetKey, resetFields] = useState(0);
  const [scan, setScan] = useState<{ file: TrialSource; owner: string; result: TrialResponse; line: number }>();
  const [choice, setChoice] = useState<{ owner: string; name: string }>();
  const [input, setInput] = useState<{ signature: string; fields: string[]; params: TrialParam[] }>();
  const [pin, setPin] = useState<{ key: string; source: string }>();
  const [answer, setAnswer] = useState<{ request: object; result: TrialResponse }>();
  const [position, seek] = useState<{ request: object; index: number }>();
  const owner = JSON.stringify([cwd, scope, path]);
  const java = /\.java$/i.test(path);
  useEffect(() => {
    if (!file) { setScan(undefined); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await window.piApi.devStudioTrial({ cwd, path, source: file.source }).catch(failure);
      const line = cursor.current?.path === path ? cursor.current.line : 1;
      if (!cancelled) setScan({ file, owner, result, line });
    }, java ? 500 : 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [file, owner, cursor, cwd, path, java, version]);

  const ready = scan?.owner === owner && scan.file === file ? scan : undefined;
  const list = ready?.result.functions || [];
  const fn = (choice?.owner === owner && list.find(f => f.name === choice.name)) || findFunction(list, ready?.line || 1);
  const key = JSON.stringify([owner, fn?.name]);
  const signature = JSON.stringify([key, fn?.params.map(p => [p.name, p.kind])]);
  const custom = input?.signature === signature ? input : undefined;
  const params = custom?.params || fn?.params;
  const fields = useMemo(() => custom?.fields || initialFields(params || []), [params, custom]);
  const pinned = pin?.key === key;
  const baseline = pinned ? pin.source : undefined;
  const query = useMemo<{ request?: TrialRequest; error?: string } | undefined>(() => {
    if (!fn || !file || !params) return;
    try {
      return { request: { cwd, path, source: file.source, name: fn.name, args: readFields(params, fields), baseline } };
    } catch (e) { return failure(e); }
  }, [fn, file, cwd, path, params, fields, baseline]);
  const request = query?.request;
  useEffect(() => {
    if (!request) { setAnswer(undefined); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await window.piApi.devStudioTrial(request).catch(failure);
      if (!cancelled) setAnswer({ request, result });
    }, java ? 450 : 140);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [request, java]);
  const result = answer && answer.request === request ? answer.result : undefined;
  const { pairs, fork, start } = useMemo(() => traceOf(result), [result]);
  const index = compare && position && position.request === request ? position.index : start;
  const hints = useMemo(() => hintsFor(pairs, index, compare), [pairs, index, compare]);
  const error = ready?.result.error || query?.error || result?.error;
  const message = !path ? '从项目文件中打开一份源码。'
    : !file ? '请选择可完整读取的源码文件。'
    : !ready ? '正在识别函数…'
    : !fn ? '没有找到可试算的同步函数。可尝试独立函数或普通方法。'
    : !result ? '正在试算…' : '';
  return {
    setDocument, file, list, fn, params: params || [], fields, java, error, resetKey, message, result, pinned, pairs, fork, index, hints,
    select(name: string) { setChoice({ owner, name }); },
    edit(i: number, value: string) {
      if (!fn || !params) return;
      setChoice({ owner, name: fn.name });
      setInput({ signature, params, fields: fields.map((field, j) => i === j ? value : field) });
    },
    setKind(i: number, kind: TrialParam['kind']) {
      if (!fn || !params) return;
      const defaults = { json: '{}', string: '', number: '0', boolean: 'false' };
      const value = fn.params[i].kind === kind ? initialFields(fn.params)[i] : defaults[kind];
      setChoice({ owner, name: fn.name });
      setInput({ signature, params: params.map((p, j) => i === j ? { ...p, kind } : p),
        fields: fields.map((field, j) => i === j ? value : field) });
    },
    reset() { setInput(undefined); resetFields(i => i + 1); },
    togglePin() {
      if (!file || !fn) return;
      setChoice({ owner, name: fn.name });
      setPin(pinned ? undefined : { key, source: file.source });
    },
    go(i: number) {
      if (request && i >= 0 && i < pairs.length) seek({ request, index: i });
    },
    retry() { refresh(value => value + 1); },
  };
}
export type TrialState = ReturnType<typeof useTrial>;
