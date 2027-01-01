import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { errorText } from '../../shared/lib/error-text';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import {
  ArrowLeft, Bug, Calculator, CircleDot, Ellipsis, GitFork, Maximize2, Minimize2, PanelLeft, Pause, Play,
  RotateCw, Server, Settings2, Square, SquareTerminal, X,
} from 'lucide-react';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { Select } from '../../shared/ui/Select';
import type { TeamThreadTerminal } from '../team/TeamThreadTerminal';
import type { TeamThreadDiff } from '../../types/team';
import type { EditorTarget, LaunchConfig, Point, StudioControl, StudioRun } from '../../types/dev-studio';
import { rememberOrigin, StudioFileContext } from './StudioStatus';
import { StudioEditor, saveAllStudioDrafts } from './StudioEditor';
import { DraftDialog, LaunchDialog, Preview, StudioDialog } from './LaunchDialog';
import { DebugInspector, labels, Services } from './StudioPanels';
import { StudioConsole, StudioDockButtons, useStudioDock } from './StudioConsole';
import { browserConfig, isDebugOnly, canDebug, configError, fileConfig, isLive, kinds, resolveTargets, samePoint, springModuleDir } from './studio-model';
import { useChanges, useStudio } from './useStudio';
import { StudioSplit, useStudioSplit } from './StudioSplit';
import { TrialPanel } from './StudioTrial';
import { PauseActions, PausePanel } from './PauseTrial';
import { usePauseTrial } from './usePauseTrial';
import { useTrial } from './useTrial';
import './styles/studio.css';

type Props = {
  cwd:string; project:string; branch?:string; pendingWorktree?:boolean; diff?:TeamThreadDiff; threadId?:string;
  initialChange?: { path: string; patch: string };
  threadTerminal?: ComponentProps<typeof TeamThreadTerminal>;
  terminalRequest?: number; onTerminalRequestHandled?: () => void;
  onBack:()=>void; onDraft:(text:string)=>void;
};
type Panel = 'debug' | 'services' | 'trial' | 'compare' | 'pause' | '';
type Intent = {config: LaunchConfig; debug: boolean; restartId?: string; points?: Point[]};
export default function DevStudio({cwd,project,branch,pendingWorktree,diff,initialChange,threadId,onBack,onDraft,
  threadTerminal,terminalRequest,onTerminalRequestHandled}:Props) {
  const { state, request, act, busy, exclusive, error, report, watchConsole } = useStudio(cwd);
  const [active, setActive] = useState('');
  const changes = useChanges(cwd, active, diff);
  const scope = branch || changes.branch || '';
  const {file,consume,setTreeControl} = useContext(StudioFileContext);
  const treeId = useId();
  const treeButton = useRef<HTMLButtonElement>(null);
  const [pinnedTree, pinTree] = useState(() => {
    try { return localStorage.getItem('dev-studio.tree.closed') !== 'true'; } catch { return true; }
  });
  const [drawer, showDrawer] = useState(false);
  const [treeHost, setTreeHost] = useState<HTMLDivElement | null>(null);
  const [tabsHost, setTabsHost] = useState<HTMLDivElement | null>(null);
  const [fileTools, setFileTools] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<Panel>('');
  const [more, setMore] = useState<HTMLButtonElement>();
  const [focused, focus] = useState(false);
  const [search, find] = useState(0);
  const [target, jump] = useState<EditorTarget>();
  const cursor = useRef<Point>(undefined);
  const container = useRef<HTMLDivElement>(null);
  // Measure the workspace and source/output stack, excluding toolbars and notices.
  const pages = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({width:0, height:0});
  useLayoutEffect(() => {
    const root = container.current!, stack = pages.current!;
    const measure = () => {
      const width = root.clientWidth, height = stack.clientHeight;
      if (width && height) setArea(old => old.width === width && old.height === height ? old : {width, height});
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(root);
    observer.observe(stack);
    return () => observer.disconnect();
  }, []);
  const split = useStudioSplit({...area, tree: pinnedTree && !focused, inspector: !!panel && !focused});
  const floating = split.tree.floating;
  const tree = !focused && (floating ? drawer : pinnedTree);
  const treeAction = tree ? '收起项目文件' : '展开项目文件';
  useEffect(() => { if (!floating) showDrawer(false); }, [floating]);
  const showFiles = useCallback((visible:boolean) => {
    if (floating) showDrawer(visible);
    else {
      pinTree(visible);
      try { localStorage.setItem('dev-studio.tree.closed', String(!visible)); } catch { /* Window only. */ }
    }
    focus(false);
  }, [floating]);
  const toggleTree = useCallback(() => showFiles(!tree), [showFiles, tree]);
  useLayoutEffect(() => {
    setTreeControl?.({open: tree, toggle: toggleTree});
    return () => setTreeControl?.(null);
  }, [setTreeControl, tree, toggleTree]);
  const pauseOpen = panel === 'pause';
  const comparing = panel === 'compare' || pauseOpen;
  const trialOpen = panel === 'trial' || panel === 'compare';
  const pausedTrial = usePauseTrial(cwd, scope, active, pauseOpen);
  const snapshot = pausedTrial.snapshot;
  const replaying = pauseOpen && pausedTrial.autoView;
  const dock = useStudioDock(comparing, replaying, focused);
  const [armed, setArmed] = useState('');
  const trial = useTrial(cwd, scope, active, trialOpen, comparing, cursor);
  const [dirty, setDirty] = useState<string[]>([]);
  const [selected, choose] = useState(() => {
    try { return localStorage.getItem('dev-studio.target:' + cwd) || ''; } catch { return ''; }
  });
  const [chosenRun, inspect] = useState('');
  const [editing, configure] = useState<LaunchConfig>();
  const [intent, review] = useState<Intent>();
  const [draft, prepare] = useState<{point?:Point; run?:StudioRun}>();
  const [newPort, changePort] = useState('');
  const [portMode, switchPort] = useState(false);
  const lastConfigs = useRef(new Map<string,LaunchConfig>());
  const approved = useRef(new Set<string>());
  const previousPause = useRef('');
  const {configs, points, runs} = state;
  const running = runs.filter(isLive);
  const run = runs.find(r => r.id === chosenRun) ?? runs.find(r => r.state === 'paused') ?? running[0] ?? runs[0];
  const outputId = dock.active && dock.tab === 'console' ? run?.id || '' : '';
  useEffect(() => { watchConsole(outputId); }, [outputId, watchConsole]);
  const runConfig = run && (lastConfigs.current.get(run.id) ?? configs.find(c => c.id === run.configId));
  // A one-off browser window and the service serving it are separate targets.
  // Keep the toolbar bound to the actual session, including after navigation.
  const temporary = running.filter(r => !configs.some(c => c.id === r.configId));
  const transient = temporary.find(item => item.configId === selected);
  const savedTarget = configs.find(c => c.id === selected) ?? configs.find(c => c.legacyId && c.legacyId === selected);
  // A removed auto-detected target must not silently turn into a different service.
  const missingTarget = !transient && !savedTarget && selected.startsWith('detected:');
  const config = transient ? lastConfigs.current.get(transient.id) : missingTarget ? undefined
    : savedTarget ?? configs.find(c => c.id === run?.configId) ?? configs[0];
  const targetId = transient?.configId ?? config?.id;
  const live = running.find(r => r.configId === targetId);
  const resumeSelected = run?.state === 'paused' && (run.configId === targetId || (!!targetId && run.groupConfigId === targetId));
  const paused = run?.state === 'paused' ? run.stack?.[run.frameIndex || 0] : undefined;
  const verified = run?.debug && isLive(run) ? run.targets?.flatMap(t => t.verified) ?? run.verified ?? [] : [];

  const open = useCallback((p:Point & {column?:number}) => {
    if (p.path) jump(prev => ({path:p.path, line:p.line, column:p.column, jump:(prev?.jump || 0)+1}));
    showDrawer(false);
  }, []);
  function selectConfig(id:string) {
    choose(id);
    try { localStorage.setItem('dev-studio.target:' + cwd, id); } catch { /* session only */ }
  }
  function narrow() {
    return split.inspector.floating;
  }
  function side(value:Panel) {
    focus(false);
    if (value) showDrawer(false);
    setPanel(value);
  }
  function selectRun(id:string, revealLog = true) {
    const item = runs.find(r => r.id === id);
    if (!item) return;
    inspect(id);
    if (configs.some(c => c.id === item.configId)) selectConfig(item.configId);
    else if (isLive(item)) choose(item.configId);
    if (revealLog) dock.select('console');
    focus(false);
    if (item.debug) side('debug');
    else if (narrow() || panel === 'debug') side('');
    else if (comparing) side(pauseOpen ? 'debug' : 'trial');
    const p = item.stack?.[item.frameIndex || 0];
    if (p && item.state === 'paused') open(p);
  }
  useEffect(() => {
    if (file?.cwd === cwd) { open({path:file.path,line:1}); consume(); }
  }, [cwd, file, consume,open]);
  useEffect(() => {
    // Keep the inspector on a chosen service unless another target just stopped at a breakpoint.
    const stopped = runs.filter(r => r.state === 'paused');
    const keys = stopped.map(r => JSON.stringify([r.id,r.targetId,r.pauseId,r.frameIndex,r.stack?.[r.frameIndex || 0]]));
    const index = keys.findIndex(key => !previousPause.current.split('\n').includes(key));
    previousPause.current = keys.join('\n');
    if (index >= 0) selectRun(stopped[index].id, !(dock.active && dock.tab === 'terminal'));
  }, [runs]);

  function setPoints(next: Point[]) {
    return request({action:'points', points:next});
  }
  function togglePoint(p:Point) {
    void exclusive(async () => {
      await setPoints(points.some(q => samePoint(q,p)) ? points.filter(q => !samePoint(q,p)) : [...points,p]);
    });
  }
  const pauseKey = JSON.stringify([run?.id, run?.pauseId, run?.targetId, run?.frameIndex || 0]);
  function capture(mode: 'pause' | 'entry' | 'arm') {
    if (!run || !paused || !run.pauseId) return;
    const pauseId = run.pauseId;
    void exclusive(async () => {
      const value = await window.piApi.devStudioTrial({ cwd, action: mode === 'arm' ? 'entry' : 'capture',
        id: run.id, pauseId, path: paused.path, frame: run.frameIndex || 0, targetId: run.targetId, fromEntry: mode === 'entry' });
      if (value.error) throw Error(value.error);
      if (value.armed) setArmed(pauseKey);
      if (value.snapshot) {
        pausedTrial.attach(value.snapshot);
        open(value.snapshot);
        side('pause');
      }
    });
  }
  function stop(id:string) { void exclusive(async () => { await request({action:'stop',id}); }); }
  function control(command:StudioControl,frame?:number) {
    if (!run?.debug || !isLive(run)) return;
    void exclusive(async () => {
      const result = await request({action:'control', id:run.id,command,frame,targetId:run.targetId});
      const item = result.runs.find(r => r.id === run.id);
      const location = item?.stack?.[item.frameIndex || 0];
      if (item?.state === 'paused' && location && command !== 'focus') open(location);
    });
  }
  function switchTarget(id:string) {
    if (!run || run.targetId === id) return;
    void exclusive(async () => {
      const result = await request({action:'target',id:run.id,targetId:id});
      const item = result.runs.find(r => r.id === run.id);
      const location = item?.stack?.[item.frameIndex || 0];
      if (item?.state === 'paused' && location) open(location);
    });
  }
  const signature = (v:Intent) => JSON.stringify([cwd,scope,v.debug,v.config,resolveTargets(v.config,configs)]);
  function execute(v:Intent,save:boolean) {
    void exclusive(async () => {
      if (save && dirty.length) {
        await saveAllStudioDrafts(cwd,scope);
        changes.refresh();
      }
      if (v.restartId) {
        const stopped = await request({action:'stop', id:v.restartId});
        if (stopped.runs.some(r => (r.id === v.restartId || r.groupId === v.restartId) && isLive(r))) {
          throw new Error('上一个进程仍在停止，请稍后再试。');
        }
      }
      rememberOrigin(cwd,project,threadId);
      review(undefined);
      focus(false);
      dock.select('console');
      if (v.debug) side('debug');
      else if (comparing) side(pauseOpen ? 'debug' : 'trial');
      if (v.config.kind === 'group' && !v.debug) side('services');
      const value = await request({action:'start',config:v.config,debug:v.debug,points:v.points || points});
      approved.current.add(signature(v));
      const targets = resolveTargets(v.config,configs);
      for (const entry of targets) {
        const instance = value.runs.find(r => entry.id === r.configId);
        if (instance) lastConfigs.current.set(instance.id,entry);
      }
      for (const id of lastConfigs.current.keys()) {
        if (!value.runs.some(r => r.id === id)) lastConfigs.current.delete(id);
      }
      const created = value.runs.find(r => (!v.debug || r.debug) && targets.some(item => item.id === r.configId));
      if (created) inspect(created.id);
      if (configs.some(c => c.id === v.config.id)) selectConfig(v.config.id);
      else if (created) choose(created.configId);
    });
  }
  function launch(item:LaunchConfig | undefined,debug:boolean,options:Partial<Intent> = {},port=false) {
    if (!item) { configure(fileConfig(active)); return; }
    if (debug && !canDebug(item,configs)) { configure(fileConfig(active)); return; }
    const invalid = configError(item,configs);
    if (invalid) { report(invalid); configure(item); return; }
    configure(undefined);
    changePort('');
    switchPort(port);
    const value:Intent = {config:item,debug:debug || isDebugOnly(item),...options};
    const scripted = resolveTargets(item,configs).some(c => c.kind === 'command' || c.kind === 'java-jar' || c.kind === 'spring-boot');
    if (!port && !value.restartId && !dirty.length && !scripted && approved.current.has(signature(value))) execute(value,false);
    else review(value);
  }
  function springForSource(path:string) {
    if (!path.endsWith('.java')) return;
    const contains = (dir:string) => dir === '.' || path.startsWith(dir + '/');
    const candidates = configs.filter(c => c.kind === 'spring-boot' && c.source && contains(springModuleDir(c.entry)));
    if (config?.kind === 'spring-boot' && candidates.some(c => c.entry === config.entry)) return config;
    if (candidates.length === 1) return candidates[0];
    // A breakpoint may be in a library module of the selected service.
    if (config?.kind === 'spring-boot' && contains(config.buildRoot || springModuleDir(config.entry))) return config;
  }
  function debugFrom(p:Point) {
    open(p);
    const next = points.some(q => samePoint(q,p)) ? points : [...points,p];
    const matching = configs.find(c => c.entry === p.path && canDebug(c));
    const entry = fileConfig(p.path);
    const web = /\.(?:[cm]?[jt]sx?|vue)$/i.test(p.path) && (config?.kind === 'browser' || config?.kind === 'electron');
    const compatible = config && canDebug(config) && (config.kind === entry.kind || (config.kind === 'java-attach' && entry.kind === 'java'));
    const choice = web ? config : matching || (config?.kind === 'java-attach' && compatible ? config
      : springForSource(p.path) || (compatible ? config : undefined));
    const existing = running.find(r => r.configId === choice?.id);
    if (choice && !existing?.debug) launch(choice,true,{points:next,restartId:existing?.id});
    else {
      if (next !== points) void exclusive(async () => { await setPoints(next); });
      if (existing) selectRun(existing.id);
      else configure(/\.(?:[jt]sx|vue)$/i.test(p.path) ? browserConfig('') : entry);
    }
  }
  function sendDraft() {
    const position = cursor.current?.path === active ? cursor.current : {path:active, line:1};
    prepare({point:paused || (active ? position : undefined),run:paused ? run : undefined});
  }
  const openBrowser = (url:string) => void window.piApi.openToolWindow({kind:'browser',url,newTab:true})
    .catch(e => report(errorText(e)));
  function openTerminalFile(raw:string) {
    const location = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
    const rootPath = cwd.replaceAll('\\', '/').replace(/\/$/, '') + '/';
    let path = (location?.[1] || raw).replaceAll('\\', '/').replace(/^\.\//, '');
    if (path.startsWith(rootPath)) path = path.slice(rootPath.length);
    if (/^(?:\/|[A-Za-z]:\/|~\/)/.test(path) || path.split('/').includes('..')) {
      report('只能打开当前项目内的文件');
      return;
    }
    open({path, line:Number(location?.[2]) || 1, column:Number(location?.[3]) || 1});
  }
  function openTerminal() {
    focus(false);
    showDrawer(false);
    dock.select('terminal');
  }
  function dismissDock() {
    dock.hide();
    const editor = container.current?.querySelector<HTMLElement>('.dev-source .monaco-editor textarea, .dev-source .monaco-editor [contenteditable="true"]');
    (editor || document.getElementById(dock.id + dock.tab))?.focus({preventScroll:true});
  }
  useEffect(() => {
    if (!terminalRequest) return;
    openTerminal();
    onTerminalRequestHandled?.();
  }, [terminalRequest]);
  function debug() {
    if (missingTarget || config?.kind === 'java-jar') return;
    if (resumeSelected) control('resume');
    else if (live?.debug) selectRun(live.id);
    else if (config?.kind === 'group' && groupTarget?.groupId) {
      const debugging = running.find(r => r.groupId === groupTarget.groupId && r.debug);
      if (debugging) selectRun(debugging.id);
      else if (canDebug(config, configs)) launch(config, true, { restartId: groupTarget.groupId });
      else configure(config);
    }
    else if (config && !canDebug(config,configs)) {
      if (config.kind === 'group') { configure(config); return; }
      const candidate = configs.find(c => c.entry === active && canDebug(c))
        || configs.find(c => canDebug(c) && c.kind !== 'java-attach');
      configure(candidate || fileConfig(active));
    } else launch(config,true,live ? {restartId:live.id} : {});
  }
  useEffect(() => {
    function key(event:KeyboardEvent) {
      if (!container.current?.getClientRects().length || isComposingKey(event) || event.defaultPrevented || document.querySelector('dialog[open], [role="menu"], [role="listbox"]:not(.dev-welcome *)')) return;
      if (event.key === 'Escape' && (container.current.querySelector('.ds-split[data-dragging=true]') ||
          (!drawer && event.target instanceof HTMLElement && event.target.closest('.dev-welcome input, .dev-tree input')))) return;
      const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
      if (shortcut && event.ctrlKey && !event.metaKey && (event.code === 'Backquote' || event.key === '`')) {
        if (!event.repeat) {
          if (dock.active && dock.tab === 'terminal') dismissDock();
          else openTerminal();
        }
      } else if (event.target instanceof Element && event.target.closest('.ds-terminal')) return;
      else if (shortcut && event.key.toLowerCase() === 'b') toggleTree();
      else if (shortcut && event.key.toLowerCase() === 'p') {
        if (active) showFiles(true);
        else { showDrawer(false); if (narrow()) side(''); }
        find(n => n+1);
      } else if (event.key === 'Escape' && focused) focus(false);
      else if (event.key === 'Escape' && drawer) {
        showDrawer(false);
        treeButton.current?.focus({preventScroll:true});
      }
      else if (event.key === 'Escape' && narrow() && panel) setPanel('');
      else if (event.key === 'F5' && event.shiftKey) {
        if (groupTarget?.groupId) stop(groupTarget.groupId);
        else if (runTarget) stop(runTarget.id);
      } else if (event.key === 'F5' && !busy) debug();
      else if (event.key === 'F10' && run?.state === 'paused') control('next');
      else if (event.key === 'F11' && run?.state === 'paused') control(event.shiftKey ? 'out' : 'step');
      else return;
      event.preventDefault(); event.stopPropagation();
    }
    window.addEventListener('keydown',key,true);
    return () => window.removeEventListener('keydown',key,true);
  });
  const shared = {snapshot:state,run,select:selectRun,busy,stop,release:()=>void act({action:'release'})};
  const pending = intent && portMode ? {...intent,config:{...intent.config,port:Number(newPort)}} : intent;
  const startLabel = pending?.config.kind === 'java-attach' ? '附加' : pending?.debug ? '调试' : '运行';
  const groupTarget = config?.kind === 'group' ? running.find(r => r.groupConfigId === config.id) : undefined;
  const runTarget = live;
  const attached = runTarget?.kind === 'java-attach';
  const panelTitle = pauseOpen ? '断点试算' : trialOpen ? (comparing ? '执行对照' : '函数试算') : panel === 'debug' ? '调试' : '服务与资源';
  const root = cwd.split(/[\\/]/).pop();
  return <div ref={container} className="dev-studio" data-focus={focused} aria-label="开发">
    {error && !pending && <div className="ds-notice" role="alert"><span>{error}</span><button type="button" className="icon-button" title="关闭提示" aria-label="关闭提示" onClick={() => report('')}><X /></button></div>}
    <div className="ds-layout">
      {tree && floating && <button type="button" tabIndex={-1} className="dev-tree-shade" aria-label="收起文件列表" onClick={toggleTree} />}
      <div id={treeId} className="ds-files" hidden={!tree} data-floating={floating} style={{width:split.tree.size}}>
        <div className="ds-tree-host" ref={setTreeHost} />
        {tree && <StudioSplit pane={split.tree} />}
      </div>
      <div className="ds-workspace">
        <header className="ds-toolbar" aria-label="开发工具">
          <div className="ds-tabs-slot" ref={setTabsHost} />
          {focused ? <button type="button" className="icon-button" aria-label="退出专注阅读" title="退出专注阅读 · Esc" onClick={() => focus(false)}><Minimize2 /></button> : <>
            <div className="ds-launch">
              {targetId || configs.length ? <Select label="启动目标" value={targetId ?? selected} placeholder="选择启动目标"
                title={config ? config.name + ' · ' + config.entry : transient?.name || '原启动目标已失效，请重新选择'}
                options={[...configs.map(c => {
                  const instance = running.find(r => r.configId === c.id || r.groupConfigId === c.id);
                  return {value:c.id,label:c.name,description:instance ? labels[instance.state] + ' · ' + kinds[c.kind] : c.source || kinds[c.kind],
                    icon:instance && <i className="ds-run-dot" data-state={instance.state} aria-hidden />};
                }),
                  ...temporary.map(r => ({value:r.configId,label:r.name,description:'仅本次 · ' + kinds[r.kind]})),
                  {value:'',label:'编辑启动配置…',icon:<Settings2 aria-hidden />}]}
                onChange={id => {
                  if (!id) { configure(config || fileConfig(active)); return; }
                  const r=runs.find(row => row.configId === id);
                  if (r) selectRun(r.id);
                  else selectConfig(id);
                }} />
                : <button className="ds-new" onClick={() => configure(fileConfig(active))}>添加配置</button>}
              {!resumeSelected && !transient && (!config || !isDebugOnly(config)) && <button type="button" className="icon-button ds-run" data-primary title={live ? '重新启动' : '运行'} aria-label={live ? '重新启动' : '运行'} disabled={busy || missingTarget || !!groupTarget}
                onClick={() => launch(config,!!live?.debug,live ? {restartId:live.id} : {})}>{live ? <RotateCw /> : <Play />}</button>}
            </div>
            <button type="button" className={resumeSelected ? 'ds-debug' : 'icon-button ds-debug'} data-primary={resumeSelected} disabled={busy || missingTarget || config?.kind === 'java-jar'}
              title={config?.kind === 'java-jar' ? '调试 JAR 请使用 Java 附加配置' : config && !canDebug(config,configs) && !resumeSelected ? '为源码选择调试入口' : '调试 / 继续 F5'}
              aria-label={resumeSelected ? '继续调试' : '调试'} onClick={debug}>
              {resumeSelected ? <><Play /><span>继续</span></> : <Bug />}</button>
            {(running.length > 0 || groupTarget) && <button type="button" className="icon-button ds-stop" title={groupTarget ? '停止整组' : attached ? '断开调试' : '停止 ' + (runTarget?.name || '') + ' Shift F5'} aria-label={groupTarget ? '停止整组' : attached ? '断开调试' : '停止'}
              disabled={(!runTarget && !groupTarget) || busy} onClick={() => groupTarget?.groupId ? stop(groupTarget.groupId) : runTarget && stop(runTarget.id)}><Square /></button>}
            {run?.debug && run.state === 'running' && panel !== 'debug' &&
              <button type="button" className="icon-button" onClick={() => control('pause')} aria-label="暂停" title="暂停"><Pause /></button>}
            <div className="ds-bar">
              <button type="button" className="icon-button" title="更多开发操作" aria-label="更多开发操作" aria-haspopup="menu" aria-expanded={!!more}
                onClick={event => setMore(more ? undefined : event.currentTarget)}><Ellipsis /></button>
              {more && <ActionMenu placement="below" align="end" anchor={more} onClose={() => setMore(undefined)} items={[
                { label: '断点和变量', icon: CircleDot, checked: panel === 'debug', run: () => side(panel === 'debug' ? '' : 'debug') },
                { label: '函数试算', icon: Calculator, checked: panel === 'trial', run: () => side(panel === 'trial' ? '' : 'trial') },
                { label: '执行对照', icon: GitFork, checked: panel === 'compare', run: () => side(panel === 'compare' ? 'trial' : 'compare') },
                { label: '服务与资源', icon: Server, checked: panel === 'services', run: () => side(panel === 'services' ? '' : 'services') },
                { label: '启动配置', icon: Settings2, dividerBefore: true, run: () => configure(config || fileConfig(active)) },
                { label: '打开终端', icon: SquareTerminal, shortcut: ['Ctrl', '`'], run: openTerminal },
                { label: '专注阅读', icon: Maximize2, run: () => focus(true) },
                { label: '带回对话', dividerBefore: true, disabled: busy || (!!run?.debug && isLive(run) && !paused), run: sendDraft },
                { label: threadId ? '回到对话' : '回到项目', icon: ArrowLeft, run: onBack },
              ]} />}
            </div>
          </>}
        </header>
        <div className="ds-body">
          <div className="ds-center">
            <div className="ds-pages" ref={pages}>
              {changes.ready || scope ? <StudioEditor key={scope} cwd={cwd} scope={scope} initialChange={initialChange} target={target} showTree={tree} floating={floating} tabsHost={tabsHost} fileTools={fileTools}
                treeHost={treeHost} projectName={project.split(/[\\/]/).pop() || root || project}
                searchToken={search} points={points} verified={verified} paused={paused} changed={changes.files} patch={changes.patch}
                onTrialSource={pauseOpen ? pausedTrial.setDocument : trialOpen ? trial.setDocument : undefined}
                trialHints={!focused && pauseOpen && !replaying ? pausedTrial.hints : trialOpen && !focused ? trial.hints : undefined}
                onTogglePoint={togglePoint} onActive={setActive} onDismissDrawer={() => showDrawer(false)}
                onConfigure={path => configure(springForSource(path) || fileConfig(path))} onDebug={debugFrom} onDirty={setDirty} onOpen={open} onCursor={point => { cursor.current = point; }} onSaved={changes.refresh} />
                : <p>正在读取工作树…</p>}
              <StudioConsole dock={dock} pane={split.output} onDismiss={dismissDock}
                trial={comparing ? (pauseOpen ? pausedTrial : trial) : undefined} replay={replaying ? pausedTrial : undefined}
                terminal={{cwd, threadTerminal, onOpenFile:openTerminalFile, onOpenUrl:openBrowser, onDraft}}
                output={{...shared, config:runConfig, clear:() => run && void act({action:'clear',id:run.id}),
                  debugPage:url => configure(browserConfig(url,runConfig?.dir)),
                  send:async text => !!run && !!(await act({action:'input',id:run.id,text})), browse:openBrowser,
                  retry:() => launch(runConfig,!!run?.debug), portChange:() => launch(runConfig,!!run?.debug,{},true)}} />
            </div>
            <footer className="ds-statusbar" hidden={focused}>
              <button ref={treeButton} type="button" className="icon-button" aria-label={treeAction} title={treeAction} aria-controls={treeId} aria-expanded={tree}
                onClick={toggleTree}><PanelLeft aria-hidden="true" /></button>
              {pendingWorktree && <span title="下轮对话执行时将按设置创建工作树">主工作区</span>}
              <div className="dev-file-tools" ref={setFileTools} />
              <StudioDockButtons dock={dock} onDismiss={dismissDock} />
            </footer>
          </div>
          {panel && !focused && <aside className="ds-inspector" aria-label={panelTitle} data-floating={split.inspector.floating} style={{width:split.inspector.size}}>
            <StudioSplit pane={split.inspector} />
            <header><strong>{panelTitle}</strong>
              <button title={pauseOpen ? '关闭并清除副本' : '关闭侧栏'} aria-label="关闭侧栏" onClick={() => {
                if (pauseOpen) pausedTrial.attach();
                side('');
              }}><X /></button></header>
            {trialOpen && <TrialPanel trial={trial} compare={comparing} switchMode={() => side(comparing ? 'trial' : 'compare')} />}
            {pauseOpen && <PausePanel trial={pausedTrial} back={() => side('debug')} locate={() => snapshot && open(snapshot)}
              paused={!!snapshot && run?.state === 'paused' && run.id === snapshot.runId && run.pauseId === snapshot.pauseId} />}
            {panel === 'debug' && <DebugInspector trialActions={<PauseActions run={run} busy={busy} capture={capture} snapshot={snapshot}
              armed={pauseKey === armed} back={() => { if (snapshot) open(snapshot); side('pause'); }} />} run={run} points={points} onTarget={switchTarget} onControl={control} onOpen={open}
              onToggle={togglePoint} onDraft={sendDraft} busy={busy} />}
            {panel === 'services' && <Services {...shared} />}
          </aside>}
        </div>
      </div>
    </div>
    {editing && <LaunchDialog cwd={cwd} initial={editing} all={configs} active={active} onClose={() => configure(undefined)}
      onSave={async item => { await request({action:'save',config:item}); selectConfig(item.id); configure(undefined); }}
      onRemove={async id => {await request({action:'remove',id}); configure(undefined);}}
      refresh={async () => { await request({action:'state',refresh:true}); }} onRun={launch} />}
    {pending && <StudioDialog size="xs" title={portMode ? '仅本次换端口' : '确认' + startLabel} busy={busy} onClose={() => review(undefined)} actions={<>
      {!!dirty.length && <button className="settings-outline" disabled={busy || !!configError(pending.config,configs)}
        onClick={() => execute(pending,false)}>按磁盘版本{startLabel}</button>}
      <button className="settings-save" disabled={busy || !!configError(pending.config,configs)} onClick={() => execute(pending,true)}>
        {dirty.length ? '保存并' : pending.restartId ? '停止并重新' : '确认'}{startLabel}</button></>}>
      {portMode && <label>本次端口<input inputMode="numeric" value={newPort} onChange={e => {if (/^\d{0,5}$/.test(e.target.value)) changePort(e.target.value);}} /></label>}
      {portMode && <p>{configError(pending.config,configs) || (pending.config.kind === 'spring-boot' ? '本次启动会更新 server.port 和端口环境变量。' :
        pending.config.packagePort ? '本次启动会更新 --port 和端口环境变量。' : '仅覆盖 PORT 和 SERVER_PORT。请确认程序支持这些环境变量。')}</p>}
      {pending.restartId && <p>{pending.config.kind === 'group' ? '将停止当前组合中的所有服务，再按新顺序启动。' :
        '将先停止原进程。修改过的配置只影响下一次启动。'}</p>}
      {!!dirty.length && <p>有未保存的修改 · {dirty.join('、')}</p>}
      <Preview cwd={cwd} config={pending.config} all={configs} debug={pending.debug} />
      <p>{pending.config.kind === 'java-attach' ? '仅附加到你确认的本机 JVM。断开调试会保留原服务。'
        : pending.config.kind === 'spring-boot' ? '将执行项目构建脚本并直接启动主类。请确认项目和构建工具可信。'
        : pending.config.kind === 'browser' ? '关闭调试窗口会保留开发服务。'
        : pending.config.kind === 'electron' ? '调试器连接后，在调试侧栏切换主进程和渲染窗口。'
        : '将在本机执行项目代码。请先核对目录和入口，只运行可信项目。'}</p>
      {error && <p role="alert">{error}</p>}
    </StudioDialog>}
    {draft && <DraftDialog {...draft} onDraft={onDraft} onClose={() => prepare(undefined)} />}
  </div>;
}
