import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine, ArrowUpFromLine, Bug, AppWindow, Circle, CornerUpRight, ExternalLink,
  ChevronRight, MessageSquare, Pause, Play, RotateCw, Send, Square, Trash2, X,
} from 'lucide-react';
import type { LaunchConfig, Point, StudioControl, StudioRun, StudioSnapshot } from '../../types/dev-studio';
import { StudioSessionTabs } from './StudioSessionTabs';
import { Select } from '../../shared/ui/Select';
import { isLive, isLocalBrowserUrl, samePoint } from './studio-model';
import './styles/inspector.css';

export const labels = {starting:'启动中', running:'运行中', paused:'已暂停', stopped:'已停止', failed:'失败', done:'已结束'};
export function DebugInspector({run, points, onControl, onOpen, onToggle, onDraft, onTarget, busy, trialActions}: {
  trialActions: React.ReactNode;
  run?: StudioRun; points: Point[]; onControl:(cmd:StudioControl,frame?:number)=>void;
  onOpen:(point:Point)=>void; onToggle:(point:Point)=>void; onDraft:()=>void; onTarget:(id:string)=>void; busy:boolean;
}) {
  const paused = run?.state === 'paused';
  const names = new Set(run?.stack?.[run.frameIndex || 0]?.path ? run.capture?.params.map(p => p.name) : []);
  const locals = run?.variables?.filter(v => !names.has(v.name));
  const waiting = run?.targets?.find(target => target.paused && target.id !== run.targetId);
  const binding = (point: Point) => {
    if (!run?.debug || !isLive(run)) return '';
    if (run.verified?.some(p => samePoint(p,point))) return '已绑定';
    const owner = run.targets?.find(item => item.verified.some(p => samePoint(p,point)));
    return owner?.name.split(' · ')[0] || '';
  };
  return <>
    {run?.kind === 'browser' && isLive(run) && <div className="ds-debug-window ds-line">
      <button disabled={busy} onClick={() => onControl('focus')}><AppWindow />显示网页</button>
      <button disabled={busy || paused || run.state !== 'running'} onClick={() => onControl('reload')}
        title={paused ? '请先继续执行' : '重新加载并绑定断点'}><RotateCw />重新加载</button>
    </div>}
    {run?.targets?.length && run.targetId ? <div className="ds-debug-window">
      <Select label="调试进程或窗口" disabled={busy} value={run.targetId} onChange={onTarget}
        options={run.targets.map(item => ({value:item.id,label:item.name,description:item.paused ? '已暂停' : '运行中'}))} />
      {waiting && <button className="ds-waiting" disabled={busy} onClick={() => onTarget(waiting.id)}>{waiting.name} 已暂停 · 切换</button>}
    </div> : null}
    {run?.debug && <div className="ds-controls" role="group" aria-label="调试控制" data-paused={paused} data-state={run.state}>
      <strong className="ds-status">{labels[run.state]}</strong>
      {paused ? <>
        <button disabled={busy} title="继续 F5" aria-label="继续" onClick={() => onControl('resume')}><Play /></button>
        <button disabled={busy} title="单步跳过 F10" aria-label="单步跳过" onClick={() => onControl('next')}><CornerUpRight /></button>
        <button disabled={busy} title="步入 F11" aria-label="步入" onClick={() => onControl('step')}><ArrowDownToLine /></button>
        <button disabled={busy} title="跳出 Shift F11" aria-label="跳出" onClick={() => onControl('out')}><ArrowUpFromLine /></button>
      </> : run.state === 'running' && <button disabled={busy} title="暂停" onClick={() => onControl('pause')}><Pause />暂停</button>}
    </div>}
    <div className="ds-scroll ds-debug-sections">
      {trialActions}
      {paused && <>
        <section><h4>局部变量</h4>
          {locals?.length ? <dl className="ds-variable-list">
            {locals.map((v, i) => <div key={i} className="ds-var">
              <dt>{v.name}</dt><dd><code>{v.value}</code></dd>
            </div>)}
          </dl> : <p>当前栈帧没有可显示的局部变量。</p>}
        </section>
        <section className="ds-stack"><h4>调用栈</h4>
          {run.stack?.map((p,i) => <button className="ds-frame" key={i} title={p.path ? p.path + ':' + p.line : p.name}
            aria-label={p.name + ' ' + (p.path || '') + ':' + p.line}
            aria-pressed={i === (run.frameIndex ?? 0)} disabled={busy}
            onClick={() => i === (run.frameIndex ?? 0) ? onOpen(p) : onControl('frame',i)}>
            <span>{p.name || p.path}</span><bdi className="ds-frame-source" data-file={p.path ? p.path.split('/').pop() + ':' : ''}>{p.line}</bdi></button>)}
          {!run.stack?.length && <p>当前没有可查看的调用栈。</p>}
        </section>
      </>}
      <section><h4>断点 <small>{points.length}</small></h4>
        {(run?.kind === 'browser' || run?.kind === 'electron') && isLive(run) && points.some(p =>
          /\.(?:[cm]?[jt]sx?|vue)$/i.test(p.path) && !binding(p)) &&
          <p>等待脚本加载。若仍未绑定，请检查源码版本和 source map 是否包含原文。</p>}
        {!points.length && <p>点击行号左侧，或将光标放在目标行后按 <kbd>F9</kbd> 设置断点。</p>}
        {points.map(p => {
          const verified = binding(p);
          return <div key={p.path + ':' + p.line} className="ds-line ds-breakpoint">
            <button className="ds-point" title={p.path + ' · ' + (verified || '等待调试器确认，检查可执行行和源码版本')} onClick={() => onOpen(p)}>
              <Circle data-verified={!!verified} /><span>{p.path.split('/').pop()}:{p.line}</span>
              {run?.debug && isLive(run) && <small>{verified || '待确认'}</small>}
            </button>
            <button title="移除断点" aria-label="移除断点" onClick={() => onToggle(p)}><X /></button>
          </div>;
        })}
      </section>
    </div>
    <footer><button className="ds-draft" disabled={busy || (!!run?.debug && isLive(run) && !paused)} onClick={onDraft}><MessageSquare />带回对话…</button></footer>
  </>;
}

type RunProps = {
  snapshot:StudioSnapshot; run?:StudioRun; select:(id:string)=>void;
  stop:(id:string)=>void; busy:boolean; release:()=>void;
};
export function Services({snapshot,run,select,stop,busy,release}:RunProps) {
  const resources = snapshot.resources;
  const live = snapshot.runs.filter(isLive);
  const recent = snapshot.runs.filter(item => !isLive(item));
  return <div className="ds-scroll">
    <section><h4>运行目标 <small>{live.length}</small></h4>
      {live.length === 0 && <p>当前工作树没有运行中的服务。</p>}
      {live.map(item => <div className="ds-service" key={item.id}>
        <button className="ds-frame" aria-pressed={run?.id === item.id} onClick={() => select(item.id)}>
          <span title={item.name}>{item.name}</span><small className="ds-status" data-state={item.state}>{labels[item.state]}</small></button>
        <div className="ds-line">
          <span>{item.pid ? (item.kind === 'browser' ? '网页 PID ' : item.kind === 'electron' ? '主进程 PID ' : 'PID ') + item.pid
              : item.kind === 'java-attach' ? '附加 JVM' : item.kind === 'browser' ? '网页调试窗口' : '等待进程'}
            {item.memoryMB != null ? ' · ' + item.memoryMB + ' MiB' : ''}
            {item.port ? ' · :' + item.port : ''}</span>
          <button title={item.kind === 'java-attach' ? '断开调试' : '停止'} aria-label={(item.kind === 'java-attach' ? '断开 ' : '停止 ') + item.name} disabled={busy} onClick={() => stop(item.id)}><Square /></button>
        </div>
      </div>)}
    </section>
    <section><h4>JS / TS 语言服务</h4>
      <p>{resources?.languageActive ? '运行中' + (resources.languageMB != null ? ' · ' + resources.languageMB + ' MB' : '') : '查找定义或引用时自动加载。'}</p>
      {resources?.languageActive && <>
        <p>释放后，下次查找定义或引用时会自动加载。</p>
        <button className="ds-secondary" disabled={busy} onClick={release}>释放语言服务</button>
      </>}
    </section>
    {!!recent.length && <section><h4>最近运行</h4>
      {recent.map(item => <button key={item.id} className="ds-frame"
        aria-pressed={run?.id === item.id} onClick={() => select(item.id)}><span title={item.name}>{item.name}</span><small className="ds-status" data-state={item.state}>{labels[item.state]}</small></button>)}
    </section>}
  </div>;
}

function EmptyOutput({run}: {run?:StudioRun}) {
  const label = !run ? '尚未启动项目' : !isLive(run) ? '本次运行没有输出'
    : run.kind === 'java-attach' ? '已附加到本机 JVM' : '等待输出';
  const hint = !run ? '选好启动配置后，点击「运行」或「调试」。'
    : !isLive(run) ? '可切换到其他运行记录查看日志。'
    : run.kind === 'java-attach' ? '应用日志保留在启动 JVM 的终端。'
    : run.state === 'paused' ? '调试已暂停。继续执行后，这里会显示新的输出。'
    : run.kind === 'browser' ? '网页的控制台消息会显示在这里。'
    : '程序写入标准输出或错误流后，日志会显示在这里。';
  return <span className="ds-output-empty">
    <strong>{label}</strong>
    <span>{hint}</span>
  </span>;
}

type OutputProps = RunProps & {
  clear:()=>void; send:(text:string)=>Promise<boolean>; browse:(url:string)=>void; config?:LaunchConfig;
  retry:()=>void; portChange:()=>void; debugPage:(url:string)=>void;
};

export function OutputTools({snapshot,run,select,stop,busy,clear,browse,debugPage,config,retry,portChange,panel}:OutputProps & {panel:string}) {
  if (!run) return null;
  const attach = run.kind === 'java-attach';
  const local = !attach && !['browser','electron'].includes(run.kind) && isLive(run);
  const candidate = local && (run.log.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=\/|[\s"'<>]|$)(?:\/[^\s"'<>]*)?/g)?.at(-1)
    || (run.port ? 'http://localhost:' + run.port : undefined));
  const url = candidate && isLocalBrowserUrl(candidate) ? candidate : undefined;
  const liveGroup = run.groupId && snapshot.runs.some(item => item.groupId === run.groupId && isLive(item));
  // A rerun replaces the configuration's tab, but previous output remains in the history menu.
  const seen = new Set<string>();
  const records = snapshot.runs.map(item => {
    const previous = seen.has(item.configId);
    seen.add(item.configId);
    const time = new Date(item.startedAt).toLocaleTimeString();
    const detail = [labels[item.state], item.exitCode != null && '退出码 ' + item.exitCode,
      item.pid && isLive(item) && 'PID ' + item.pid, time].filter(Boolean).join(' · ');
    return { id:item.id, name:item.name, detail, panel, previous, startedAt:item.startedAt, suffix:previous ? time : undefined,
      icon:<i className="ds-run-dot" data-state={item.state} aria-hidden /> };
  });
  const tabs = records.filter(item => !item.previous || item.id === run.id).sort((a, b) => a.startedAt - b.startedAt);
  const live = isLive(run);
  const canRetry = config && !live && !snapshot.runs.some(item => item.configId === run.configId && isLive(item));
  return <>
    <StudioSessionTabs label="服务输出" tabs={tabs} history={{ label: '全部运行记录', records }}
      selected={run.id} select={select} />
    <div className="ds-run-actions">
      {url && <button type="button" className="icon-button" aria-label="预览" onClick={() => browse(url)} title={'预览 ' + url}><ExternalLink /></button>}
      {url && <button type="button" className="icon-button" aria-label="调试网页" disabled={busy} onClick={() => debugPage(url)} title={'调试网页 ' + url}><Bug /></button>}
      {liveGroup && <button disabled={busy} onClick={() => stop(run.groupId!)}>停止整组</button>}
      {canRetry && !attach && run.error?.includes('占用') && <button disabled={busy} onClick={portChange}>本次换端口</button>}
      {canRetry && <button type="button" className="icon-button" aria-label="重试" disabled={busy} title={'重试 ' + run.name} onClick={retry}><RotateCw /></button>}
      {live && <button type="button" className="icon-button" aria-label={attach ? '断开当前调试' : '停止当前服务'} disabled={busy}
        title={(attach ? '断开调试 ' : '停止 ') + run.name} onClick={() => stop(run.id)}><Square /></button>}
      <button type="button" className="icon-button" aria-label="清空输出" title="清空输出" onClick={clear}><Trash2 /></button>
    </div>
  </>;
}

export function Output({run,send,visible,snapshot}:OutputProps & {visible:boolean}) {
  const log = useRef<HTMLPreElement>(null);
  // Only the selected log crosses IPC. Keep the viewport and pending input local to that run.
  const positions = useRef(new Map<string, number>());
  const [inputs, setInputs] = useState(new Map<string, string>());
  const id = run?.id;
  const input = id ? inputs.get(id) ?? '' : '';
  const set = (value:string) => {
    if (!id) return;
    setInputs(prev => {
      const next = new Map(prev);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  };
  useEffect(() => {
    for (const key of positions.current.keys()) {
      if (!snapshot.runs.some(row => row.id === key)) positions.current.delete(key);
    }
    if (inputs.size) {
      const live = new Map([...inputs].filter(([key]) => snapshot.runs.some(row => row.id === key && isLive(row))));
      if (live.size !== inputs.size) setInputs(live);
    }
  }, [snapshot.runs, inputs]);
  useLayoutEffect(() => {
    if (!visible || !id || !log.current || !run?.log) return;
    log.current.scrollTop = positions.current.get(id) ?? log.current.scrollHeight;
  }, [visible,id,run?.log]);
  if (!run) return <EmptyOutput />;
  const attach = run.kind === 'java-attach';
  const error = run.error && run.log.endsWith(run.error + '\n') ? run.error : '';
  return <>
    <pre key={run.id} aria-label="控制台输出" ref={log} onScroll={e => {
      const el = e.currentTarget;
      if (!visible || !run.log) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) positions.current.delete(run.id);
      else positions.current.set(run.id, el.scrollTop);
    }}>{error ? <>{run.log.slice(0, -error.length - 1)}<span className="ds-exit-error" role="status">{error}</span></>
      : run.log || <EmptyOutput run={run} />}</pre>
    {isLive(run) && !attach && (run.kind !== 'spring-boot' || run.pid) &&
      (!run.debug || run.kind === 'node' || run.kind === 'java' || run.kind === 'spring-boot') && <form onSubmit={e => {
      e.preventDefault();
      void send(input + '\n').then(ok => { if (ok) set(''); });
    }}><ChevronRight aria-hidden="true" /><input className="field-inner" aria-label="标准输入" placeholder="输入内容，回车发送" value={input} onChange={e => set(e.target.value)} />
      <button type="submit" className="icon-button" aria-label="发送到进程"><Send /></button></form>}
  </>;
}
