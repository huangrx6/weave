import { useState } from 'react';
import { ArrowLeft, ArrowRight, RotateCcw } from 'lucide-react';
import type { StudioRun } from '../../types/dev-studio';
import type { CapturedParam, PauseSnapshot, ReplayCase, ReplayNeed, ReplayPlan } from '../../types/studio-trial';
import { Field, Outcome, StepDetail } from './StudioTrial';
import type { PauseTrialState } from './usePauseTrial';

function shortValue(p: CapturedParam) {
  const text = p.missing || JSON.stringify(p.value) || '—';
  return text.length > 90 ? text.slice(0, 89) + '…' : text;
}

function Values({ params }: { params: CapturedParam[] }) {
  return <dl className="ds-variable-list">{params.map((p, i) =>
    <div key={i} className="ds-var"><dt>{p.name} <small>{p.type.split('.').pop()}</small></dt>
      <dd><code>{shortValue(p)}</code></dd></div>)}</dl>;
}

export function PauseActions({ run, snapshot, busy, armed, capture, back }: {
  run?: StudioRun; snapshot?: PauseSnapshot; busy: boolean; armed: boolean;
  capture: (mode: 'pause' | 'entry' | 'arm') => void; back: () => void;
}) {
  const data = run?.state === 'paused' && run.stack?.[run.frameIndex || 0]?.path ? run.capture : undefined;
  const canArm = run?.kind === 'java' || run?.kind === 'java-attach' || run?.kind === 'spring-boot';
  const missing = data?.params.some(p => p.missing);
  return <>
    {snapshot && <section><button className="ds-trial-switch" onClick={back}>
      返回 #{snapshot.pauseId} 试算 · {snapshot.method}<ArrowRight /></button></section>}
    {data && <section className="ds-capture">
      <h4>参数 <small>暂停值 · #{run?.pauseId}</small></h4>
      {data.params.length ? <Values params={data.params} /> : <small>此方法没有参数</small>}
      {missing ? <p>部分参数无法完整复制，试算已停用。</p> :
        <button className="ds-copy-args" disabled={busy} onClick={() => capture('pause')}>
          {snapshot ? '用这组值替换副本' : '用这组值试算'}<ArrowRight /></button>}
      {data.entry && <details><summary>已记录入口值</summary>
        <Values params={data.entry} />
        <button disabled={busy || data.entry.some(p => !!p.missing)} onClick={() => capture('entry')}>
          {snapshot ? '用入口值替换副本' : '用入口值试算'}</button>
      </details>}
      {canArm && <button className="ds-arm" disabled={busy || armed} onClick={() => capture('arm')}
        title="只记录该方法的下一次入口，继续后请重新触发请求">
        {armed ? '已申请记录 · 继续后重新触发' : '记录下次调用的入口参数'}</button>}
    </section>}
  </>;
}

function ReplayInputs({ trial }: { trial: PauseTrialState }) {
  return trial.snapshot?.params.map((p, i) => {
    const a = JSON.stringify(p.value), b = JSON.stringify(trial.args?.[i]);
    return <div key={i} className="ds-trial-var"><code>{p.name}</code>
      <code>{a === b ? a : <><span>{a} → </span>{b}</>}</code></div>;
  });
}

function ReplayGuide({ snapshot: s }: { snapshot: PauseSnapshot }) {
  return <details><summary>查看此方法的配置示例</summary>
    <p>在项目根目录的 src/test/resources/weave-replay.json 指定已编译的测试入口。替换示例入口和模块路径，补齐依赖 JAR。</p>
    <pre>{JSON.stringify({ owner: s.owner, method: s.method, descriptor: s.descriptor,
      main: 'example.TestReplay', classpath: ['web/target/test-classes', 'web/target/classes', 'service/target/classes'] }, null, 2)}</pre>
    <p>入口从标准输入读取 owner、method、descriptor 和 args，使用隔离测试数据，通过代理调用目标方法。标准输出需包含一行 WEAVE_RESULT，空格后是含 value、thrown、calls 的 JSON。</p>
  </details>;
}

function AutoSummary({ plan }: { plan: ReplayPlan }) {
  const jars = plan.entries - plan.modules.length;
  return <>
    <div className="ds-trial-row"><strong>{plan.name}</strong><small>仅本次</small></div>
    <p>{plan.modules.length} 个构建目录 · {jars} 个 JAR</p>
    <code>{plan.owner.split('.').pop()}.{plan.method}</code>
    <details><summary>查看签名与模块</summary>
      <small>{plan.owner}.{plan.method}{plan.descriptor}</small>
      {plan.modules.map((file,i) => <p key={i}>{file}</p>)}
    </details>
    <h4>依赖关系<small>{plan.beans?.length} 个 Bean · {plan.interfaces?.length} 个替身</small></h4>
    {plan.edges?.length ? plan.edges.map((line,i) => <p key={i}>{line}</p>) : <small>此方法所在的类无需注入其他 Bean。</small>}
    {plan.stubs?.map(stub => <div className="ds-step-detail" key={stub.key}>
      <code>{stub.label} → <b>{JSON.stringify(stub.value)}</b></code></div>)}
  </>;
}

function Dependencies({ needs, trial }: { needs: ReplayNeed[]; trial: PauseTrialState }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = needs.every(item => Object.hasOwn(values, item.key));
  return <section className="ds-needs">
    <h4>补充依赖返回值<small>接口替身</small></h4>
    <p>以下调用已拦截。输入测试值，只匹配相同方法和参数的调用。</p>
    {needs.map((need,i) => <div className="ds-trial-field" key={need.key}>
      <code>{need.label}</code>
      <input type="text" autoComplete="off" spellCheck={false} maxLength={2048}
        aria-label={i ? '模拟返回值 ' + (i + 1) : '模拟返回值'} placeholder={need.type + ' · 模拟返回值'}
        value={values[need.key] ?? ''} onChange={e => setValues({ ...values, [need.key]: e.target.value })} />
    </div>)}
    <button className="ds-copy-args" disabled={!ready}
      onClick={() => void trial.replay(false, needs.map(need => ({ ...need, value: values[need.key] })))}>
      核对并重试<ArrowRight /></button>
  </section>;
}

export function ReplayStatus({ trial: t }: { trial: PauseTrialState }) {
  const replay = t.sandbox?.result.replay;
  const blocked = replay?.base.need || replay?.current.need;
  return <small>{t.sandbox?.pending ? '处理中…' : !replay ? '确认前不会运行项目代码' : blocked ? '等待补充依赖' : '两次独立执行'}</small>;
}

export function ReplayCompare({ trial: t }: { trial: PauseTrialState }) {
  const replay = t.sandbox?.result.replay;
  const changed = t.params.map(({ name, initial }, i) =>
    ({ name, a: JSON.stringify(initial), b: JSON.stringify(t.args?.[i]) })).filter(p => p.a !== p.b);
  const pending = t.sandbox?.pending;
  return <div className="ds-replay-pairs">
    {(['base', 'current'] as const).map(side => {
      const data = replay?.[side];
      const params = changed.map(p => p.name + ' = ' + (side === 'base' ? p.a : p.b)).join(' · ');
      const label = data ? (data.thrown ? '抛出 ' : '') + data.value : pending ? '处理中…' : '待确认';
      return <div key={side} data-result={data?.need ? 'blocked' : data?.thrown ? 'thrown' : data ? 'done' : 'waiting'}>
        <strong>{side === 'base' ? 'A 原参' : 'B 改参'}</strong>
        <code title={params}>{params || '参数相同'}</code>
        <ArrowRight /><code title={label}>{label}</code>
      </div>;
    })}
  </div>;
}

function ReplayOutput({ title, result }: { title: string; result: ReplayCase }) {
  return <div className="ds-outcome" data-exception={result.thrown} data-blocked={!!result.need}>
    <div className="ds-trial-row"><span>{title}</span><b>{result.thrown && '抛出 '}{result.value}</b></div>
    {result.calls.length ? result.calls.map((call, i) => <code key={i}>{call}</code>) : <small>未记录到调用</small>}
  </div>;
}

export function PausePanel({ trial: t, paused, back, locate }: {
  trial: PauseTrialState; paused: boolean; back: () => void; locate: () => void;
}) {
  const s = t.snapshot;
  const { plan, replay, error } = t.sandbox?.result || {};
  const pending = t.sandbox?.pending;
  const needs: ReplayNeed[] = [];
  for (const item of [replay?.base.need, replay?.current.need]) {
    if (item && !needs.some(n => n.key === item.key)) needs.push(item);
  }
  const pair = t.pairs[t.index];
  const java = s?.path.endsWith('.java');
  if (!s) return <div className="ds-scroll"><section><p>副本已失效，请重新采集。</p><button onClick={back}>返回调试</button></section></div>;
  return <>
    <div className="ds-scroll ds-trial ds-pause-trial" key={plan ? 'plan' : replay ? 'result' : pending ? 'running' : 'inputs'}>
      <section>
        <div className="ds-trial-row"><code title={s.owner + ' ' + s.descriptor}>{s.method}</code>
          <small>#{s.pauseId} · {s.fromEntry ? '入口值' : '暂停值'}</small></div>
        <small data-state={paused ? 'paused' : undefined}>{paused ? '原请求暂停中 · F5 继续' : '已脱离原暂停点 · 保留副本'}</small>
        {!t.match && <p>当前编辑器与固定源码不同，已隐藏行内结果。<button onClick={locate}>定位源码</button></p>}
      </section>
      {plan ? <>
        <section className="ds-plan"><h4>核对隔离回放</h4>
          {plan.auto ? <AutoSummary plan={plan} /> : <><p>{plan.name}</p>
          <code>{plan.main}</code><p>{plan.config} · {plan.entries} 项类路径</p>
          <small>{plan.owner}.{plan.method}{plan.descriptor}</small>
          <details><summary>查看测试模块</summary>{plan.modules.map((file,i) => <p key={i}>{file}</p>)}</details></>}
        </section>
        <section><h4>两组参数</h4>
          <ReplayInputs trial={t} />
        </section>
        <section>{plan.auto
          ? <p>将启动两个隔离 JVM，仅装配所列 Bean。禁用网络，不加载业务配置和事务切面。遇到未配置的接口调用会暂停回放并提示补值。</p>
          : <p>将在两个独立 JVM 中从方法入口执行项目测试代码。网络禁用，写入限临时目录。依赖数据和替身由该测试入口提供。</p>}
          <p>请确认测试构建与源码相符，并且信任这份配置。{!s.fromEntry && '本次将用暂停值从方法开头运行。'}</p>
          <button className="ds-copy-args" onClick={() => void t.replay(true)}>确认回放两次</button>
          <button onClick={t.dismiss}>取消</button>
        </section>
      </> : pending ? <section role="status">正在准备或执行隔离回放…</section>
        : replay ? <><section>
          <h4>隔离回放结果<small>{replay.auto ? '自动配置' : '测试入口'}</small></h4>
          <ReplayInputs trial={t} />
        </section>
        {needs.length > 0 && <Dependencies needs={needs} trial={t} />}
        <section className="ds-replay-result">
          <h4>{replay.auto ? '结果与接口替身调用' : '返回值与依赖调用'}<small>{replay.base.calls.length} 次 / {replay.current.calls.length} 次</small></h4>
          <ReplayOutput title="A 原参" result={replay.base} />
          <ReplayOutput title="B 改参" result={replay.current} />
          {replay.auto && t.stubs.map(item => <div className="ds-step-detail" key={item.key}>
            <small>已配置的返回值</small><code>{item.label} → <b>{JSON.stringify(item.value)}</b></code></div>)}
          <p>{replay.auto ? '仅列出被替身拦截的调用。返回调整参数可查看本地试算。' : '以上调用由测试入口记录。底部保留本地试算轨迹。'}原请求的返回值需另行观察。</p>
          <button className="ds-copy-args" onClick={t.dismiss}><ArrowLeft />返回调整参数</button>
        </section></> : <>
          <section>
            <h4>B 改参<button onClick={t.reset}><RotateCcw />恢复原参</button></h4>
            {t.params.map((param, i) => <Field key={[s.id, i, t.resetKey].join('-')}
              param={param} value={t.fields[i]} edit={v => t.edit(i, v)}
              original={'A · ' + shortValue(s.params[i])} />)}
            {!t.params.length && <small>此方法没有参数</small>}
          </section>
          {t.error ? <section role="alert"><p>{t.error}</p></section>
            : !t.result ? <section role="status">{t.message}</section>
            : pair && <section>
              <h4>{t.index === t.fork ? '首次分歧' : '第 ' + (t.index + 1) + ' 步'}<small>{java && !s.fromEntry ? '从暂停行试算' : '从入口试算'}</small></h4>
              <StepDetail title="A 原参" step={pair.base} />
              <StepDetail title="B 改参" step={pair.current} />
            </section>}
          {t.result?.base && <section>
            <Outcome title="A 原参" data={t.result.base} />
            {t.result.current && <Outcome title="B 改参" data={t.result.current} />}
          </section>}
          {java && <section>
            {!!t.stubs.length && <h4>{t.stubs.length} 个模拟返回值<button onClick={t.clearStubs}>清除</button></h4>}
            <button className="ds-copy-args" disabled={!t.canReplay} onClick={() => void t.replay(false)}>准备隔离回放<ArrowRight /></button>
            {error ? <><p role="alert">{error}</p><ReplayGuide snapshot={s} /></>
              : <small>优先使用已有配置，缺少时自动识别 Spring 依赖。确认后才执行。</small>}
          </section>}
        </>}
    </div>
    <footer><button className="ds-trial-switch" onClick={back}><ArrowLeft />返回调试</button></footer>
  </>;
}
