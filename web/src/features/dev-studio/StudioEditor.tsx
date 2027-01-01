import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import {
  lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import {
  ArrowLeft, ChevronsDownUp, Ellipsis, Download, ExternalLink, FileDiff,
  Pin, RefreshCw, Save, Search, X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import type { TrialSource, TrialHint } from './trial-model';
import type { EditorTarget, Point } from '../../types/dev-studio';
import type { TeamThreadDiffFile } from '../../types/team';
import type { CodeLocation } from '../../types/workspace';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { DeferredFilePreview } from '../../shared/files/DeferredFilePreview';
import { forgetEditorView, type SourceNavigation } from '../../shared/files/editor-state';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { WorkspaceFiles } from '../../shell/right-panel/WorkspaceFiles';
import { useDocumentFile } from '../../shell/hooks/useDocumentFile';
import { documentDrafts } from '../../shell/session/session-file';
import { workspaceFileTab, type FileTreeState } from '../../shell/session/session-layout';
import {
  bindSave, closeTab, discardDraft, documentKey, localPath, openTab, restoreTabs, saveDraft,
  onStudioSave, studioDirty, studioOwner, updateDraft,
} from './editor-workspace';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { ScrollableTabList } from '../../shared/ui/ScrollableTabList';
import { handleStudioTabKey } from './StudioSessionTabs';
import { StudioWelcome } from './StudioWelcome';
import { patchesByPath, verifiedChanges } from './editor-changes';
import '../../shared/styles/file-preview.css';
import './styles/editor.css';

export { saveAllStudioDrafts } from './editor-workspace';

const SourceEditor = lazy(async () => ({ default: (await import('../../shared/files/SourceEditor')).SourceEditor }));

type Props = {
  cwd: string;
  scope?: string;
  target?: EditorTarget;
  initialChange?: { path: string; patch: string };
  showTree: boolean;
  treeHost: HTMLDivElement | null;
  tabsHost: HTMLDivElement | null;
  fileTools: HTMLDivElement | null;
  floating: boolean;
  searchToken: number;
  points: Point[];
  verified: Point[];
  paused?: Point;
  changed: TeamThreadDiffFile[];
  patch?: string;
  onTogglePoint: (point: Point) => void;
  onActive: (path: string) => void;
  onDismissDrawer: () => void;
  onConfigure: (path: string) => void;
  onDebug: (point: Point) => void;
  projectName: string;
  onDirty: (paths: string[]) => void;
  onOpen?: (point: Point) => void;
  onCursor?: (point: Point) => void;
  onTrialSource?: (file?: TrialSource) => void;
  trialHints?: TrialHint[];
  onSaved?: () => void;
};

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

export function StudioEditor(props: Props) {
  const owner = studioOwner(props.cwd, props.scope);
  return <EditorWorkspace key={owner} owner={owner} {...props} />;
}

function EditorWorkspace({ owner, ...props }: Props & { owner: string }) {
  const { cwd, showTree, target, searchToken } = props;
  const latest = useRef(props);
  latest.current = props;
  const toast = useToast();
  const [tabs, setTabs] = useState(() => {
    let saved = null;
    try { saved = localStorage.getItem(owner); } catch { /* Layout persistence is optional. */ }
    const restored = restoreTabs(owner, saved);
    return props.initialChange ? openTab(restored, props.initialChange.path) : restored;
  });
  const [treeState, setTreeState] = useState<FileTreeState>({ mode: 'name', query: '', expanded: [] });
  const active = tabs.active;
  const [filtering, setFiltering] = useState(false);
  const searchVisible = filtering || props.floating;
  useEffect(() => {
    if (props.floating && !showTree) {
      setFiltering(false);
      setTreeState(prev => prev.query || prev.mode !== 'name' ? { ...prev, mode: 'name', query: '' } : prev);
    }
  }, [props.floating, showTree]);
  const counter = useRef(Date.now());
  const [jump, setJump] = useState<EditorTarget & { patch?: string } | undefined>(() =>
    props.initialChange ? { ...props.initialChange, line: 1, jump: counter.current } : undefined);
  const history = useRef<CodeLocation[]>([]);
  const cursor = useRef<CodeLocation>({ path: active, line: 1, column: 1 });
  const [closing, setClosing] = useState<string>();
  const tree = useRef<HTMLElement>(null);
  const indicators = useMemo(() => new Map(props.changed.map(file => [file.path, file.status === 'added' ? 'A' : 'M'])), [props.changed]);
  const patches = useMemo(() => patchesByPath(props.patch ?? ''), [props.patch]);
  useSyncExternalStore(documentDrafts.subscribe, documentDrafts.revision);
  const dirty = studioDirty(owner);
  const dirtyKey = JSON.stringify(dirty);
  useLayoutEffect(() => { latest.current.onDirty(JSON.parse(dirtyKey)); }, [dirtyKey]);
  useEffect(() => { latest.current.onActive(active); }, [active]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const stop = onStudioSave(saved => {
      if (saved !== owner) return;
      clearTimeout(timer);
      timer = setTimeout(() => latest.current.onSaved?.(), 200);
    });
    return () => { clearTimeout(timer); stop(); };
  }, [owner]);
  useEffect(() => {
    try { localStorage.setItem(owner, JSON.stringify(tabs)); } catch { /* Layout persistence is optional. */ }
  }, [owner, tabs]);

  const open = useCallback((path: string, preview = false, line?: number, column?: number, origin?: CodeLocation | null) => {
    if (!localPath(path)) return;
    const last = origin === undefined ? cursor.current : origin;
    if (last?.path && (last.path !== path || (line && line !== last.line))) {
      history.current = [...history.current.slice(-39), last];
    }
    setTabs(prev => openTab(prev, path, preview));
    setJump(line ? { path, line, column, jump: ++counter.current } : undefined);
    if (latest.current.floating && latest.current.showTree) latest.current.onDismissDrawer();
  }, []);
  const back = useCallback(() => {
    const prior = history.current.pop();
    if (prior) open(prior.path, false, prior.line, prior.column, null);
  }, [open]);

  useEffect(() => {
    if (target) open(target.path, false, target.line, target.column);
  }, [open, target?.jump, target?.path, target?.line, target?.column]);

  function focusSearch() {
    const input = tree.current?.querySelector<HTMLInputElement>('input[type="search"]');
    input?.focus();
    input?.select();
  }
  const appliedSearch = useRef(searchToken);
  useLayoutEffect(() => {
    if (appliedSearch.current === searchToken) return;
    if (active && showTree && !searchVisible) { setFiltering(true); return; }
    appliedSearch.current = searchToken;
    if (active && showTree) focusSearch();
  }, [active, showTree, searchVisible, searchToken]);
  function toggleFilter() {
    if (filtering) {
      setTreeState(prev => ({ ...prev, mode: 'name', query: '' }));
      setFiltering(false);
    } else {
      setFiltering(true);
      requestAnimationFrame(focusSearch);
    }
  }

  function pin(path: string) {
    setTabs(prev => prev.preview === path ? { ...prev, preview: undefined } : prev);
  }
  function close(path: string, discard = false) {
    const key = documentKey(owner, cwd, path);
    if (!discard && documentDrafts.get(key)) { setClosing(path); return; }
    if (discard) {
      try { discardDraft(owner, cwd, path); }
      catch (error) { toast.error(error); return; }
    }
    forgetEditorView(key);
    setTabs(prev => closeTab(prev, path));
    setClosing(undefined);
  }
  function openExternal(path: string) {
    void window.piApi.openWith({ cwd, path, source: 'workspace' }).catch(toast.error);
  }

  const files = showTree && (
      <aside className="dev-tree" ref={tree} aria-label="项目文件" data-filtering={searchVisible}
        onKeyDownCapture={event => {
          if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'search' || isComposingKey(event.nativeEvent)) return;
          if (event.key === 'Escape' && !props.floating) {
            event.preventDefault(); toggleFilter();
            tree.current?.querySelector<HTMLButtonElement>('[aria-label="查找项目文件"]')?.focus();
            return;
          }
          if (event.key === 'Enter' || event.key === 'ArrowDown') {
            const selector = treeState.mode === 'content' ? '.explorer-hit' : '.explorer-path';
            const row = tree.current?.querySelector<HTMLButtonElement>(selector);
            if (row) { event.preventDefault(); event.key === 'Enter' ? row.click() : row.focus(); }
          }
        }}>
        <header>
          <strong title={cwd}>项目文件</strong>
          {!props.floating && <button className="icon-button is-compact" title="查找项目文件" aria-label="查找项目文件"
            aria-expanded={filtering} onClick={toggleFilter}><Search /></button>}
          <button className="icon-button is-compact" title="全部折叠" aria-label="全部折叠" onClick={() => setTreeState({ mode: 'name', query: '', expanded: [] })}><ChevronsDownUp /></button>
        </header>
        <WorkspaceFiles cwd={cwd} selected={active} state={treeState}
          update={part => setTreeState(prev => ({ ...prev, ...part }))}
          previewOnClick indicators={indicators} open={open}
          actions={path => [
            { label: '固定打开', icon: Pin, run: () => open(path) },
            { label: '用系统应用打开', icon: ExternalLink, run: () => openExternal(path) },
          ]} />
      </aside>
  );
  return <section className="dev-editor" aria-label="项目源码">
    {props.treeHost && createPortal(files, props.treeHost)}
    <div className="dev-source">
      {tabs.paths.length > 0 && props.tabsHost && createPortal(<div className="dev-tabs">
        <ScrollableTabList className="dev-file-tabs" activeId={active} label="打开的文件" onKeyDown={handleStudioTabKey}>
          {tabs.paths.map(path => {
            const name = fileName(path);
            const duplicates = tabs.paths.some(other => other !== path && fileName(other) === name);
            const label = duplicates ? path.split('/').slice(-2).join('/') : name;
            return <div key={path} className="dev-tab workbench-tab" data-active={active === path} data-current-tab={active === path || undefined} data-preview={tabs.preview === path}>
              <button type="button" className="workbench-tab-hit" role="tab" title={path + (tabs.preview === path ? ' · 双击固定' : '')}
                aria-label={path + (dirty.includes(path) ? '，未保存' : '')} aria-selected={active === path} tabIndex={active === path ? 0 : -1}
                onClick={() => open(path, true)} onDoubleClick={() => pin(path)}>
                <FileKindIcon path={path} /><span className="workbench-tab-label">{label}</span>
                {dirty.includes(path) && <i aria-hidden="true" />}
              </button>
              <button type="button" className="tab-close" aria-label={'关闭 ' + path} title="关闭" onClick={() => close(path)}>
                <X aria-hidden="true" />
              </button>
            </div>;
          })}
        </ScrollableTabList>
      </div>, props.tabsHost)}
      {active ? <ActiveDocument key={active} {...props} owner={owner} path={active}
        filePatch={patches.get(active) ?? ''} open={open} jump={jump?.path === active ? jump : undefined}
        hasBack={history.current.length > 0} back={back} pin={() => pin(active)}
        openExternal={() => openExternal(active)}
        positionChanged={(line, column) => {
          cursor.current = { path: active, line, column };
          props.onCursor?.({ path: active, line });
        }} />
        : <StudioWelcome cwd={cwd} projectName={props.projectName} scope={props.scope}
          patches={patches} searchToken={searchToken} changed={props.changed}
          onOpen={path => props.onOpen ? props.onOpen({ path, line: 1 }) : open(path)} />}
    </div>
    {closing && <DetailDialog size="xs" label="关闭未保存的文件" className="dev-draft-dialog" onClose={() => setClosing(undefined)}>{dismiss => <>
      <DetailHeader title="关闭前保存更改？" onClose={dismiss} />
      <p className="detail-body">{closing} 有未保存的编辑。放弃后将无法恢复。</p>
      <footer className="detail-footer">
        <button className="settings-outline" onClick={dismiss}>取消</button>
        <button className="settings-outline is-danger-hover" onClick={() => close(closing, true)}>放弃更改</button>
        <button className="settings-save" onClick={() => void saveDraft(owner, cwd, closing)
          .then(() => close(closing)).catch(toast.error)}>保存并关闭</button>
      </footer>
    </>}</DetailDialog>}
  </section>;
}

function exportDraft(path: string, text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.download = fileName(path) + '.draft.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

type DocumentProps = Props & {
  owner: string; path: string; filePatch: string; jump?: EditorTarget & { patch?: string };
  open: (path: string, preview?: boolean, line?: number, column?: number, origin?: CodeLocation) => void;
  hasBack: boolean; back: () => void; openExternal: () => void; pin: () => void;
  positionChanged: (line: number, column: number) => void;
};

function ActiveDocument(props: DocumentProps) {
  const { owner, cwd, path, jump, filePatch, points, verified, paused, open, back } = props;
  const toast = useToast();
  const tab = useMemo(() => workspaceFileTab(cwd, path), [cwd, path]);
  const key = documentKey(owner, cwd, path);
  const { file, error, refresh, save } = useDocumentFile(owner, tab);
  const draft = documentDrafts.get(key);
  const [position, setPosition] = useState({ line: 1, column: 1 });
  const [confirm, setConfirm] = useState<'discard' | 'compare'>();
  const [diff, setDiff] = useState(false);
  const [fileMenu, setFileMenu] = useState<HTMLButtonElement>();
  const [saving, setSaving] = useState(false);
  const conflict = !!draft && (error || (file && (file.kind !== 'text' || file.truncated || file.text !== draft.base.text)));
  const text = draft?.text ?? file?.text;
  const editable = !!draft || (!!file && !error && file.kind === 'text' && !file.truncated && typeof text === 'string');
  const dirty = !!draft;
  useLayoutEffect(() => {
    const publish = props.onTrialSource;
    if (!publish || !editable || text === undefined) return;
    publish({ path, source: text, dirty });
    return () => publish(undefined);
  }, [props.onTrialSource, editable, path, text, dirty]);
  const changes = useMemo(() => dirty || !editable ? [] : verifiedChanges(filePatch, text ?? ''), [filePatch, text, dirty, editable]);
  // Locate a past edit in the document actually being displayed. Never trust a transcript line number.
  const initialLine = useMemo(() => jump?.patch && !dirty && editable
    ? verifiedChanges(jump.patch, text ?? '')[0]?.start ?? 1 : jump?.line, [jump, text, dirty, editable]);
  const lines = useMemo(() => text?.split('\n') ?? [], [text]);
  const symbol = useMemo(() => {
    for (let i = position.line - 1; i >= Math.max(0, position.line - 100); i--) {
      const match = lines[i]?.match(/^\s*(?:(?:export|default|public|private|protected|static|async|abstract|final|override)\s+)*(?:(?:class|interface|function|def|func|fun|type)\s+([\w$]+)|(?:let|const|var)\s+([\w$]+)\s*=\s*(?:async\s+)?\(|(?:[\w<>[\].,?]+\s+)?([\w$]+)\s*\([^;]*\)\s*(?:\{|:))/);
      const name = match?.[1] || match?.[2] || match?.[3];
      if (name && !/^(?:if|else|while|for|switch|catch|with)$/.test(name)) return name;
    }
  }, [position.line, lines]);

  useEffect(() => bindSave(key, async (value, expected) => {
    try { await save(value, expected); }
    catch (cause) { await refresh(); throw cause; }
  }), [key, save, refresh]);
  useEffect(() => { setDiff(false); }, [jump?.jump]);
  useEffect(() => {
    const check = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('focus', check);
    const timer = file?.kind === 'text' && !file.truncated && file.size < 512 * 1024
      ? window.setInterval(() => { if (document.hasFocus()) check(); }, 5000) : undefined;
    return () => { window.removeEventListener('focus', check); window.clearInterval(timer); };
  }, [refresh, file?.kind, file?.truncated, file?.size]);

  async function saveFile() {
    if (!draft || conflict || saving) return;
    setSaving(true);
    try { await saveDraft(owner, cwd, path); }
    catch (cause) { toast.error(cause); }
    finally { setSaving(false); }
  }
  const navigation: SourceNavigation | undefined = /\.[cm]?[jt]sx?$/i.test(path) ? {
    supportsSide: false,
    query: (kind, line, column) => kind === 'tokens' ? Promise.resolve({ tokens: [] })
      : window.piApi.workspaceCode({ cwd, path, kind, line, column, drafts: documentDrafts.inWorkspace(owner, cwd) }),
    open: (origin, target) => open(target.path, false, target.line, target.column, origin),
    back,
  } : undefined;
  const canRead = (file?.kind === 'text' || draft) && typeof text === 'string';
  const pausedHere = paused?.path === path ? paused.line : undefined;

  const directory = path.split('/').join('  ›  ');
  return <>
    {props.fileTools && createPortal(<header className="dev-crumb">
      <button className="icon-button is-compact" title="返回上一位置" aria-label="返回上一位置" disabled={!props.hasBack} onClick={back}><ArrowLeft /></button>
      <bdi dir="ltr" title={path}>{directory}{symbol && <strong>{directory && '  ›  '}{symbol}</strong>}</bdi>
      {canRead && <small title="光标位置">{position.line}:{position.column}</small>}
      {filePatch && <button className="icon-button is-compact" aria-label="查看代码变更" title="查看代码变更"
        aria-pressed={diff} onClick={() => setDiff(value => !value)}><FileDiff /></button>}
      {draft && !conflict && <button className="icon-button is-compact" aria-label="另存草稿"
        title="另存草稿 · 未保存的内容只保留至当前窗口关闭或重载" onClick={() => exportDraft(path, draft.text)}><Download /></button>}
      {editable && <button className="icon-button is-compact" aria-label="保存文件" title="保存文件" disabled={!draft || !!conflict || saving}
        onClick={() => void saveFile()}><Save /></button>}
      <button className="icon-button is-compact" aria-label="更多文件操作" title="更多文件操作" aria-haspopup="menu"
        aria-expanded={!!fileMenu} onClick={event => setFileMenu(fileMenu ? undefined : event.currentTarget)}><Ellipsis /></button>
      {fileMenu && <ActionMenu anchor={fileMenu} placement="above" align="end" onClose={() => setFileMenu(undefined)} items={[
        { label: '复制相对路径', run: () => { void navigator.clipboard.writeText(path).catch(toast.error); } },
        { label: '用系统应用打开', run: props.openExternal },
        { label: '配置当前文件启动', run: () => props.onConfigure(path) },
        ...(editable && !dirty && !diff && /\.(?:[cm]?[jt]sx?|vue|pyw?|java)$/i.test(path)
          ? [{ label: '在此调试', run: () => props.onDebug({ path, line: position.line }) }] : []),
      ]} />}
    </header>, props.fileTools)}
    {(conflict || error || file?.truncated) && <div className="dev-source-notice" role="alert">
      <span>{error || (conflict ? '磁盘文件已改变，已保留草稿。' : '仅预览部分内容，请用系统应用打开完整文件。')}</span>
      {error && <button className="icon-button is-compact" aria-label="重试读取" title="重试读取" onClick={() => void refresh()}><RefreshCw /></button>}
      {draft && <>
        {!error && typeof file?.text === 'string' && <button onClick={() => setConfirm('compare')}>并排比较</button>}
        <button onClick={() => exportDraft(path, draft.text)}>另存草稿</button>
        <button onClick={() => setConfirm('discard')}>{error ? '放弃草稿' : '采用磁盘版本'}</button>
      </>}
    </div>}
    {pausedHere && draft && <div className="dev-source-notice" role="status">当前位置有未保存的编辑，运行中的行号可能不同。</div>}
    {diff && filePatch ? <pre className="dev-patch" aria-label="变更前后">{filePatch.split('\n').map((row, index) =>
      <span key={index} data-change={row[0]}>{row + '\n'}</span>)}</pre>
      : canRead ? <Suspense fallback={<LoadingState variant="panel">正在加载源码…</LoadingState>}>
        <SourceEditor path={path} label={path} text={text} editing={editable} lineNumbers reading
          view={{
            documentId: key, viewId: key, navigation, initialLine, initialColumn: jump?.column, jump: jump?.jump,
            markers: {
              points: points.filter(p => p.path === path).map(p => ({
                line: p.line, verified: verified.some(v => v.path === path && v.line === p.line),
              })),
              paused: pausedHere, changes, hints: props.trialHints,
              toggle: line => props.onTogglePoint({ path, line }),
              onPosition: (line, column) => { setPosition({ line, column }); props.positionChanged(line, column); },
            },
          }}
          onChange={value => {
            const base = draft?.base ?? file;
            if (!base || !editable) return;
            props.pin();
            updateDraft(owner, cwd, path, base, value);
          }}
          onSave={() => void saveFile()} />
      </Suspense> : file ? <DeferredFilePreview file={file} onOpenExternal={props.openExternal} />
        : !error && <LoadingState variant="panel">正在读取文件…</LoadingState>}
    {confirm && draft && <DetailDialog label={confirm === 'compare' ? '并排比较' : '放弃当前草稿'}
      size={confirm === 'compare' ? 'xl' : 'xs'}
      className={confirm === 'compare' ? 'dev-draft-dialog dev-draft-compare' : 'dev-draft-dialog'}
      onClose={() => setConfirm(undefined)}>{dismiss => <>
        <DetailHeader title={confirm === 'compare' ? '并排比较' : '放弃当前草稿？'} onClose={dismiss} />
        {confirm === 'compare' ? <div className="dev-draft-cols">
          <section><strong>磁盘版本</strong><pre>{file?.text}</pre></section>
          <section><strong>我的草稿</strong><pre>{draft.text}</pre></section>
        </div> : <p className="detail-body">将丢弃 {path} 的未保存内容。此操作无法撤销。</p>}
        <footer className="detail-footer">
          <button className="settings-outline" onClick={() => exportDraft(path, draft.text)}>另存草稿</button>
          <button className="settings-outline" onClick={dismiss}>保留草稿</button>
          {confirm === 'compare' ? <button className="settings-save" onClick={() => setConfirm('discard')}>采用磁盘版本</button>
            : <button className="settings-save danger-button" onClick={() => {
              try { discardDraft(owner, cwd, path); setConfirm(undefined); void refresh(); }
              catch (cause) { toast.error(cause); }
            }}>放弃草稿</button>}
        </footer>
      </>}</DetailDialog>}
  </>;
}
