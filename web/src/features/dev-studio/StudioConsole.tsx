import { lazy, Suspense, useId, useLayoutEffect, useState, type ComponentProps } from 'react';
import { ChevronDown, ChevronUp, GitFork, Logs, SquareTerminal, X } from 'lucide-react';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { StudioSplit } from './StudioSplit';
import { Output, OutputTools } from './StudioPanels';
import { TrialCompare, TrialTools } from './StudioTrial';
import { ReplayCompare, ReplayStatus } from './PauseTrial';
import './styles/console.css';

const StudioTerminal = lazy(() => import('./StudioTerminal'));
type Tab = 'console' | 'terminal' | 'trace';
const names = { console: '运行日志', terminal: '终端', trace: '执行对照' };
const icons = { console: Logs, terminal: SquareTerminal, trace: GitFork };

// A comparison temporarily takes the foreground. Leave the chosen tab and
// collapsed state intact when the inspector returns to editing or debugging.
export function useStudioDock(comparing: boolean, replaying: boolean, focused: boolean) {
  const id = useId();
  const surface = useSurfaceActive();
  const [base, setBase] = useState<'console' | 'terminal'>('console');
  const [expanded, expand] = useState(false);
  const [trace, showTrace] = useState(false);
  const [terminalStarted, start] = useState(false);
  const [traceHidden, hideTrace] = useState(false);
  useLayoutEffect(() => {
    showTrace(comparing);
    hideTrace(false);
  }, [comparing, replaying]);
  const tab: Tab = comparing && trace ? 'trace' : base;
  const visible = !focused && (tab === 'trace' ? !traceHidden : expanded);
  function select(next: Tab) {
    showTrace(next === 'trace');
    hideTrace(false);
    if (next !== 'trace') {
      setBase(next);
      expand(true);
      if (next === 'terminal') start(true);
    }
  }
  function hide() {
    if (tab === 'trace') hideTrace(true);
    else expand(false);
  }
  function endTerminal() {
    start(false);
    if (base === 'terminal') expand(false);
  }
  return { id, tab, visible, active: visible && surface, select, hide, terminalStarted, endTerminal, comparing };
}

type Props = {
  dock: ReturnType<typeof useStudioDock>;
  pane: ComponentProps<typeof StudioSplit>['pane'];
  output: Omit<ComponentProps<typeof Output>, 'visible'>;
  trial?: ComponentProps<typeof TrialCompare>['trial'];
  replay?: ComponentProps<typeof ReplayCompare>['trial'];
  terminal: Omit<ComponentProps<typeof StudioTerminal>, 'active' | 'onLastClose' | 'tabsHost'>;
  onDismiss: () => void;
};

export function StudioDockButtons({dock, onDismiss}: Pick<Props, 'dock' | 'onDismiss'>) {
  const items: Tab[] = dock.comparing ? ['trace', 'terminal', 'console'] : ['terminal', 'console'];
  return <>{items.map(item => {
    const Icon = icons[item];
    const open = dock.visible && dock.tab === item;
    const name = names[item];
    return <button key={item} type="button" id={dock.id + item} aria-label={name}
      aria-expanded={open} aria-controls={dock.id + item + '-view'}
      title={(open ? '收起' : '打开') + name + (item === 'terminal' ? ' · Ctrl + `' : '')}
      onClick={() => open ? onDismiss() : dock.select(item)}>
      <Icon aria-hidden /><span>{name}</span>
    </button>;
  })}</>;
}

export function StudioConsole({ dock, pane, output, trial, replay, terminal, onDismiss }: Props) {
  const [maximized, maximize] = useState(false);
  const [tabsHost, setTabsHost] = useState<HTMLDivElement | null>(null);
  const { id, tab, visible, active, terminalStarted } = dock;
  const shell = tab === 'terminal';
  const trace = tab === 'trace';
  const min = shell ? Math.min(150, pane.max) : pane.min;
  const size = maximized && !pane.dragging ? pane.max : Math.max(min, pane.size);
  const label = maximized ? '还原面板' : '最大化面板';
  const toggleSize = () => maximize(value => !value);
  const traceTitle = replay ? '隔离执行对照' : trial?.inputMode ? '本地执行对照' :
    trial?.result?.current && !trial.result.base ? '执行过程' : '执行对照';
  const controls = { ...pane, min, size, commit(value: number) {
    maximize(false);
    pane.commit(value);
  }};
  return <div className="ds-console" hidden={!visible} style={{height:size}}>
    <StudioSplit pane={controls} label={trace ? '执行对照高度' : shell ? '终端高度' : undefined} />
    <div className={trace ? 'ds-output ds-compare' : 'ds-output'} data-mode={tab}>
      <div className="ds-output-head" onDoubleClick={event => {
        if (!(event.target as Element).closest('button, input, [role="combobox"]')) toggleSize();
      }}>
        {shell ? <div className="ds-session-host" ref={setTabsHost} /> :
          trace ? <div className="ds-panel-tools">
            <span className="ds-panel-title">{traceTitle}</span>
            {replay ? <ReplayStatus trial={replay} /> : trial && <TrialTools trial={trial} />}
          </div> : output.run ? <OutputTools {...output} panel={id + 'console-view'} />
            : <span className="ds-panel-title">{names.console}</span>}
        <div className="ds-panel-actions">
          <button type="button" className="icon-button" aria-label={label} title={label} onClick={toggleSize}>
            {maximized ? <ChevronDown /> : <ChevronUp />}
          </button>
          <button type="button" className="icon-button" aria-label={'收起' + names[tab]}
            title="收起面板" onClick={onDismiss}><X /></button>
        </div>
      </div>
      <div className="ds-log-view" id={id + 'console-view'} role={output.run && tab === 'console' ? 'tabpanel' : 'region'}
        aria-labelledby={output.run && tab === 'console' ? id + 'console-view-tab-' + output.run.id : id + 'console'}
        hidden={tab !== 'console'}>
        <Output {...output} visible={active && tab === 'console'} />
      </div>
      {trial && <div className="ds-trace-view" id={id + 'trace-view'} role="region"
        aria-labelledby={id + 'trace'} hidden={!trace}>
        {trace && (replay ? <ReplayCompare trial={replay} /> : <TrialCompare trial={trial} />)}
      </div>}
      <div className="ds-terminal-view" id={id + 'terminal-view'} role="region" aria-labelledby={id + 'terminal'}
        hidden={!shell}>
        {terminalStarted && <Suspense fallback={<p>正在连接终端…</p>}>
          <StudioTerminal key={JSON.stringify([terminal.cwd, terminal.threadTerminal?.thread.id])}
            {...terminal} tabsHost={shell ? tabsHost : null} active={active && shell} onLastClose={() => {
              dock.endTerminal();
              if (shell && visible) onDismiss();
            }} />
        </Suspense>}
      </div>
    </div>
  </div>;
}
