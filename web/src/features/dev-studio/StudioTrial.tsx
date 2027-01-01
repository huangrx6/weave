import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, GitFork, Minus, Pin, Plus } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import type { TrialParam, TrialResult, TrialStep } from '../../types/studio-trial';
import { numericCondition, stepValue } from './trial-model';
import type { TrialState } from './useTrial';
import './styles/trial.css';

type TraceState = Pick<TrialState, 'pairs' | 'index' | 'fork' | 'result' | 'go' | 'error' | 'message'> & { inputMode?: boolean };
const kinds = { stop: '调用前停止', call: '传入参数', assign: '赋值', branch: '条件判断', throw: '抛出异常', return: '返回' };

function NumberField({ name, value, edit }: { name: string; value: string; edit: (v: string) => void }) {
  const [center, setCenter] = useState(Number(value) || 0);
  const n = Number(value);
  const step = (delta: number) => {
    const v = Number((n + delta).toPrecision(14));
    if (Number.isFinite(v)) { edit(String(v)); setCenter(v); }
  };
  return <div className="ds-number">
    <div><button aria-label={name + ' 减一'} onClick={() => step(-1)}><Minus /></button>
      <input type="number" step="any" value={value} aria-label={name} onChange={e => {
        edit(e.target.value);
        if (e.target.value) setCenter(Number(e.target.value));
      }} />
      <button aria-label={name + ' 加一'} onClick={() => step(1)}><Plus /></button></div>
    <input type="range" aria-label={'调整 ' + name} min={center - 10} max={center + 10} step={1} value={value}
      onChange={e => edit(e.target.value)} />
    <div className="ds-presets">{[-1, 0, 1].map(i => {
      const v = Number((center + i).toPrecision(14));
      return <button key={i} aria-pressed={value !== '' && n === v} onClick={() => edit(String(v))}>{v}</button>;
    })}</div>
  </div>;
}

export function Field({ param, value, edit, setKind, original }: {
  original?: string;
  param: TrialParam; value: string; edit: (v: string) => void; setKind?: (kind: TrialParam['kind']) => void;
}) {
  const { name, kind } = param;
  return <div className="ds-trial-field">
    <div className="ds-trial-row"><code>{name}</code>
      {setKind ? <Select className="ds-kind" label={name + ' 的输入类型'} value={kind}
        options={['number', 'string', 'boolean', 'json'].map(value => ({ value, label: value === 'json' ? 'JSON' : value }))}
        onChange={type => setKind(type as TrialParam['kind'])} /> : <small title={original}>{original || kind}</small>}
    </div>
    {kind === 'number' ? <NumberField {...{ name, value, edit }} />
      : kind === 'boolean' ? <div className="ds-presets">{['true', 'false'].map(s =>
        <button key={s} aria-label={name + ' ' + s} aria-pressed={s === value} onClick={() => edit(s)}>{s}</button>)}</div>
      : kind === 'json' ? <textarea rows={Math.min(8, Math.max(3, value.split('\n').length))} spellCheck={false} aria-label={name}
        value={value} onChange={e => edit(e.target.value)} />
      : <input type="text" aria-label={name} value={value} onChange={e => edit(e.target.value)} />}
  </div>;
}

function Value({ text }: { text: string }) {
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const entries = Object.entries(JSON.parse(text));
      if (entries.length && entries.length <= 8) return <dl className="ds-result-fields">{entries.map(([k, v]) =>
        <div key={k}><dt>{k}</dt><dd>{JSON.stringify(v)}</dd></div>)}</dl>;
    } catch { /* Non-JSON language representation. */ }
  }
  return <code>{text || '""'}</code>;
}

export function Outcome({ title, data }: { title: string; data: TrialResult }) {
  return <div className="ds-outcome" data-exception={!!data.thrown}>
    <div className="ds-trial-row"><span>{title}</span><b>{data.stopped ? '调用前停止' : data.thrown ? '抛出异常' : '返回'}</b></div>
    <Value text={data.stopped ? data.value.replace(/^停在调用前 · /, '') : data.value} />
  </div>;
}

export function StepDetail({ title, step }: { title: string; step?: TrialStep }) {
  const condition = step && numericCondition(step);
  return <div className="ds-step-detail">
    <div className="ds-trial-row"><span>{title}</span><small>{step ? '第 ' + step.line + ' 行' : '已结束'}</small></div>
    {step && <code title={step.label}>{condition || step.label}{step.kind !== 'call' && <> <span>→</span> <b>{step.value}</b></>}</code>}
  </div>;
}

function Details({ trial: t }: { trial: TrialState }) {
  const { base, current } = t.pairs[t.index];
  const names = [...new Set([...Object.keys(current?.locals || {}), ...Object.keys(base?.locals || {})])];
  return <>
    <section>
      <h4>{t.index === t.fork ? '首次分歧' : kinds[(current || base)!.kind]}<small>第 {t.index + 1} 步</small></h4>
      {t.result?.base && <StepDetail title={t.result.baseLabel!} step={base} />}
      <StepDetail title={t.file?.dirty ? '当前草稿' : '当前'} step={current} />
    </section>
    {names.length > 0 && <section><h4>局部变量</h4>
      {names.map(key => {
        const a = base?.locals[key], b = current?.locals[key];
        return <div className="ds-trial-var" key={key}><code>{key}</code>
          <code>{t.result?.base && a !== b && <span>{a ?? '—'} → </span>}{b ?? '—'}</code>
        </div>;
      })}
    </section>}
  </>;
}

export function TrialPanel({ trial: t, compare, switchMode }: { trial: TrialState; compare: boolean; switchMode: () => void }) {
  const { fn, file, result: r } = t;
  const clipped = t.pairs.some(({ base, current }) => [base, current].some(step =>
    step && (step.value.endsWith('…') || /\[已隐藏\]|\[REDACTED\]|\*\*\*/.test(step.value))));
  return <>
    <div className="ds-scroll ds-trial">
      {fn && <section>
        <Select label="试算函数" value={fn.name} onChange={t.select}
          options={t.list.map(f => ({ value: f.name, label: f.name, description: '第 ' + f.line + ' 行' }))} />
        <div className="ds-trial-row"><small>{file?.dirty ? '未保存草稿' : '当前文件'} · 本地模拟</small>
          <button onClick={t.togglePin} aria-pressed={t.pinned} title="仅在本次工作台内保留此版源码，使用相同参数对照"><Pin />{t.pinned ? '取消固定' : '固定此版'}</button>
        </div>
      </section>}
      {fn && (!compare || !r?.current) && <section>
        <h4>试算参数<button onClick={t.reset} title="恢复推断的类型和初始值">重置</button></h4>
        {!fn.params.length && <small>此函数无需参数</small>}
        {t.params.map((param, i) => <Field key={JSON.stringify([fn.name, param.name, param.kind, i, t.resetKey])}
          param={param} value={t.fields[i]} edit={v => t.edit(i, v)}
          setKind={t.java ? undefined : kind => t.setKind(i, kind)} />)}
      </section>}
      {t.error ? <section><p role="alert">{t.error}</p><button onClick={t.retry}>重新识别</button></section>
        : t.message && <section><p role="status">{t.message}</p></section>}
      {compare && t.pairs.length > 0 && <Details trial={t} />}
      {r?.current && <section aria-live="polite">
        <h4>试算结果{r.base && <small>{clipped ? '仅显示摘要' : t.fork < 0 ? '步骤和结果一致' :
          r.base.value === r.current.value && !!r.base.thrown === !!r.current.thrown ? '过程不同，结果一致' : '结果不同'}</small>}</h4>
        {r.base && <Outcome title={r.baseLabel!} data={r.base} />}
        <Outcome title={file?.dirty ? '当前草稿' : '当前'} data={r.current} />
        {r.note && <p>{r.note}</p>}
      </section>}
    </div>
    <footer><button className="ds-trial-switch" disabled={!compare && !r?.current} onClick={switchMode}>
      {compare ? <><ArrowLeft />返回试算</> : <>{r?.base ? '对比执行过程' : '查看执行过程'}<ArrowRight /></>}
    </button></footer>
  </>;
}

function shortName(step?: TrialStep) {
  if (!step) return '';
  return step.kind === 'assign' ? step.label : kinds[step.kind];
}

function Timeline({ trial: t }: { trial: TraceState }) {
  const track = useRef<HTMLDivElement>(null);
  const { pairs, index, fork } = t;
  const count = pairs.length;
  const split = fork >= 0;
  // If only the final result differs, draw the two endpoints at that step.
  const separateEnds = split && fork === count - 1 && fork > 0;
  const junction = separateEnds ? fork - 1 : fork;
  const x = (i: number) => 100 * (i + .5) / count;
  const end = (side: 'base' | 'current') => pairs.filter(pair => pair[side]).length - 1;
  const turn = x(junction), bend = 36 / count;
  const at = (clientX: number) => {
    const box = track.current!.getBoundingClientRect();
    t.go(Math.max(0, Math.min(count - 1, Math.floor((clientX - box.left) * count / box.width))));
  };
  useLayoutEffect(() => {
    const el = track.current!, parent = el.parentElement!;
    const left = el.clientWidth * index / count, right = el.clientWidth * (index + 1) / count;
    if (left < parent.scrollLeft) parent.scrollLeft = left;
    else if (right > parent.scrollLeft + parent.clientWidth) parent.scrollLeft = right - parent.clientWidth;
  }, [index, count]);
  return <div className="ds-trace-window">
    <div className="ds-trace" role="slider" tabIndex={0} aria-label="回看执行步骤" ref={track}
      style={{ minWidth: count * 92 }} aria-valuemin={1} aria-valuemax={count} aria-valuenow={index + 1}
      aria-valuetext={'第 ' + (index + 1) + ' 步 · ' + shortName(pairs[index].current || pairs[index].base)}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        at(e.clientX);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e.clientX); }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') t.go(index - 1);
        else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') t.go(index + 1);
        else if (e.key === 'Home') t.go(0);
        else if (e.key === 'End') t.go(count - 1);
        else return;
        e.preventDefault();
      }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d={'M' + x(0) + ' 50 H' + (split ? turn : x(count - 1))} />
        {split && (['base', 'current'] as const).map((side, i) => {
          const y = i ? 70 : 30;
          return end(side) > junction && <path key={side} data-side={side}
            d={`M${turn} 50 C${turn + bend} 50 ${turn + bend} ${y} ${x(junction + 1)} ${y} H${x(end(side))}`} />;
        })}
      </svg>
      {pairs.map(({ current: now, base }, i) => {
        const step = now || base!;
        const dual = split && i > junction;
        return <div key={i} data-active={i === index} className="ds-trace-step" title={step.label + ' · ' + stepValue(step)}>
          <span>{i === fork ? '首次分歧' : shortName(dual ? base : step)}</span>
          {dual ? <>{base && <i data-side="base" />}{now && <i data-side="current" />}</> : <i />}
          <span>{dual ? (t.inputMode && now?.kind === 'return' ? now.value : shortName(now)) : '第 ' + step.line + ' 行'}</span>
        </div>;
      })}
    </div>
  </div>;
}

export function TrialTools({ trial: t }: { trial: TraceState }) {
  const { pairs, index, fork, result } = t;
  if (!pairs.length) return null;
  return <>
    <button aria-label="上一步" disabled={!index} onClick={() => t.go(index - 1)}><ChevronLeft /></button>
    <span>{index + 1} / {pairs.length}</span>
    <button aria-label="下一步" disabled={index === pairs.length - 1} onClick={() => t.go(index + 1)}><ChevronRight /></button>
    {result?.base && <small className="ds-legend"><i />{result.baseLabel}<i />{t.inputMode ? 'B 改参' : '当前'}</small>}
    {fork >= 0 && <button aria-label="回到分歧" title="回到分歧" onClick={() => t.go(fork)}><GitFork /><span>回到分歧</span></button>}
  </>;
}

export function TrialCompare({ trial: t }: { trial: TraceState }) {
  return t.pairs.length ? <Timeline trial={t} /> : <p>{t.inputMode && t.error ? t.error : t.error ? '请先在右侧检查试算条件。' : t.message}</p>;
}
