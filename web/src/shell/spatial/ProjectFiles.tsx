import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, CodeXml, File, FileSearch, Folder, Folders } from 'lucide-react';
import { DeferredFilePreview } from '../../shared/files/DeferredFilePreview';
import { ApplicationsMenu, type FileOpenWith } from '../../shared/files/FilePreviewMenu';
import { revealFileLabel } from '../../shared/lib/desktop-platform';
import { RightSplitGrip } from '../../shared/ui/RightPanelGrip';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { createPanelWidthPreference, usePanelAvailable, usePreferredWidth } from '../../shared/ui/usePanelWidth';
import { useToast } from '../../shared/ui/Toast';
import { WorkspaceFiles } from '../right-panel/WorkspaceFiles';
import { useDocumentFile } from '../hooks/useDocumentFile';
import type { DocumentPreview } from '../session/session-file';
import { workspaceFilePath, workspaceFileTab, type FileTreeState, type FileTab } from '../session/session-layout';

const MIN_TREE_WIDTH = 180;
const MIN_PREVIEW_WIDTH = 280;
const treeWidth = createPanelWidthPreference('studio.files.tree.width', MIN_TREE_WIDTH);

// Keep resizing local so pointer moves don't re-render the file list or reader.
function FileTreePane({ id, collapsed, children }: { id: string; collapsed: boolean; children: ReactNode }) {
  const [tree, setTree] = useState<HTMLDivElement | null>(null);
  const available = usePanelAvailable(tree?.parentElement);
  const { preferred, save } = usePreferredWidth(treeWidth);
  const max = Math.max(MIN_TREE_WIDTH, available - MIN_PREVIEW_WIDTH);
  const auto = Math.max(204, Math.min(250, Math.round(available * 0.27)));
  const width = Math.min(preferred ?? auto, max);
  return <>
    <div ref={setTree} id={id} className="spatial-files-tree" style={{ width }} data-collapsed={collapsed || undefined}>
      {children}
    </div>
    {!collapsed && <RightSplitGrip className="spatial-files-split" label="调整项目目录宽度" controls={id}
      min={MIN_TREE_WIDTH} max={max} width={width} save={save} />}
  </>;
}

function OpenFile({ file, tab, inStudio }: { file: DocumentPreview; tab: FileTab; inStudio?: () => void }) {
  const toast = useToast();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const openWith = useMemo<FileOpenWith>(() => {
    const target = { cwd: tab.cwd, path: file.actionPath, source: file.source, sessionId: tab.sessionId };
    const open = (appPath?: string) => { void window.piApi.openWith({ ...target, appPath }).catch(toast.error); };
    return {
      openDefault: () => open(),
      reveal: { label: revealFileLabel(), icon: Folder, run: () => { void window.piApi.revealFile(target).catch(toast.error); } },
      async loadApplications() {
        const { apps } = await window.piApi.fileActions(target);
        return apps.map(app => ({ label: app.name, iconUrl: app.icon, run: () => open(app.path) }));
      },
    };
  }, [file.actionPath, file.source, tab.cwd, tab.sessionId, toast]);
  return <div className="project-file-open">
    {inStudio && <button type="button" title="在开发中打开" aria-label="在开发中打开" onClick={inStudio}>
      <CodeXml aria-hidden="true" /><span>打开</span>
    </button>}
    <button type="button" title="打开方式" aria-label="打开方式" aria-haspopup="menu"
      aria-expanded={!!anchor} aria-controls={anchor ? id : undefined}
      onClick={event => setAnchor(anchor ? undefined : event.currentTarget)}>
      {!inStudio && '打开'}<ChevronDown aria-hidden="true" />
    </button>
    {anchor && <ApplicationsMenu anchor={anchor} id={id} openWith={openWith} onClose={() => setAnchor(undefined)} />}
  </div>;
}

function Preview({ tab, toolbar, onStudio, onPath }: {
  tab: FileTab; toolbar: HTMLElement; onStudio?: (path: string) => void; onPath: (path: string) => void;
}) {
  const { file, error, refresh } = useDocumentFile('project:' + tab.cwd, tab);
  const lastFileRef = useRef<DocumentPreview | null>(null);
  if (file) lastFileRef.current = file;
  const [slowLoading, setSlowLoading] = useState(false);

  useEffect(() => {
    if (file || error) {
      setSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 180);
    return () => window.clearTimeout(timer);
  }, [tab.id, file, error]);

  const activeFile = file ?? (error || slowLoading ? null : lastFileRef.current);
  // For Markdown links use the canonical path returned by the preview service,
  // never the original link or the file still visible during a tab switch.
  const root = workspaceFilePath(tab.cwd, tab.cwd).replace(/\/$/, '') + '/';
  const resolved = file && !error ? workspaceFilePath(tab.cwd, file.path) : '';
  const studioPath = !resolved ? '' : tab.source === 'workspace' ? tab.path
    : resolved.startsWith(root) ? resolved.slice(root.length) : '';
  useEffect(() => { onPath(studioPath); }, [onPath, studioPath]);
  const path = studioPath ? (root.split('/').at(-2) || '') + '/' + studioPath : resolved;
  const directory = path.split('/').slice(0, -1).join(' / ');
  return (
    <DeferredFilePreview
      toolbarHost={toolbar}
      toolbarDirectory={directory}
      toolbarEnd={file && !error && <OpenFile key={tab.id} tab={tab} file={file}
        inStudio={studioPath && onStudio ? () => onStudio(studioPath) : undefined} />}
      emptyTitle={tab.title}
      file={activeFile}
      loading={!activeFile && !error}
      initialLine={tab.line}
      sourceOnOpen={!!tab.line}
      refreshError={error ? { message: error, onRetry: refresh } : undefined}
    />
  );
}

export default function ProjectFiles({
  cwd,
  onClose,
  request,
  onStudio,
  consume,
}: {
  cwd: string;
  onClose: () => void;
  request?: FileTab | 'tree';
  consume: (value: undefined) => void;
  onStudio?: (path: string) => void;
}) {
  const [state, setState] = useState<FileTreeState>({ mode: 'name', query: '', expanded: [] });
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<FileTab>();
  const [selectedPath, setSelectedPath] = useState('');
  const [hideTree, setHideTree] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const treeId = useId();
  const rootName = workspaceFilePath(cwd, cwd).split('/').filter(Boolean).at(-1) || cwd;
  const searching = state.mode === 'content';
  const showPath = useCallback((path: string) => {
    setSelectedPath(path);
    const parents = path.split('/').slice(0, -1);
    if (parents.length) setState(prev => {
      const expanded = new Set(prev.expanded);
      parents.forEach((_, index) => expanded.add(parents.slice(0, index + 1).join('/')));
      return expanded.size === prev.expanded.length ? prev : { ...prev, expanded: [...expanded] };
    });
  }, []);

  useEffect(() => {
    if (!request) return;
    if (request === 'tree') {
      setHideTree(false);
      setSelected(undefined);
    } else if (request.cwd === cwd) setSelected(request);
    consume(undefined);
  }, [cwd, request, consume]);

  function toggleSearch() {
    setHideTree(false);
    setState(prev => ({ ...prev, mode: searching && !hideTree ? 'name' : 'content' }));
    requestAnimationFrame(() => searchRef.current?.select());
  }

  function locate() {
    setState(prev => ({ ...prev, mode: 'name', query: '' }));
    showPath(selectedPath);
  }

  return (
    <SideDrawer
      id="spatial-files"
      label="项目文件" title={selected?.title || '打开文件'}
      icon={selected ? File : Folders}
      itemKey={cwd} layout="workspace"
      className="spatial-files"
      closeLabel="关闭文件栏"
      heading={<>
        {selected ? <>
          <button type="button" className="icon-button project-file-back" title="返回文件树" aria-label="返回文件树"
            onClick={() => setSelected(undefined)}><ArrowLeft aria-hidden="true" /></button>
          <div className="project-preview-tools" ref={setToolbar} data-title={selected.title} />
        </> : <span className="project-file-path" title={cwd}>/</span>}
        <button className="icon-button project-file-search" type="button" aria-label="搜索文件内容"
          title={searching && !hideTree ? '切换到文件名筛选' : '搜索文件内容'} aria-pressed={searching && !hideTree}
          aria-controls={treeId} onClick={toggleSearch}><FileSearch aria-hidden="true" /></button>
        <button className="icon-button project-file-toggle" type="button" aria-label="项目目录"
          title={hideTree ? '展开项目目录' : '收起项目目录'} aria-expanded={!hideTree} aria-controls={treeId}
          onClick={() => setHideTree(value => !value)}><Folders aria-hidden="true" /></button>
      </>}
      onClose={onClose}
      beforeEscape={() => {
        if (state.query && document.activeElement === searchRef.current) {
          setState((prev) => ({ ...prev, query: '' }));
          return true;
        }
        if (selected) {
          setSelected(undefined);
          setHideTree(false);
          return true;
        }
        if (state.query || searching) {
          setState(prev => ({ ...prev, mode: 'name', query: '' }));
          return true;
        }
        return false;
      }}
    >
      <div className="panel-body" data-preview={!!selected || undefined}>
        <FileTreePane id={treeId} collapsed={hideTree}>
          <div className="project-file-root">
            <strong title={cwd}><Folder aria-hidden="true" /><span>{rootName}</span></strong>
          </div>
          <WorkspaceFiles
            cwd={cwd}
            project={{ searchRef, onLocate: locate }}
            selected={selected && selectedPath}
            state={state}
            update={patch => setState(prev => ({ ...prev, ...patch }))}
            open={(path, _preview, line) => setSelected({ ...workspaceFileTab(cwd, path), line })}
            actions={path => [
              { label: '预览文件', run: () => setSelected(workspaceFileTab(cwd, path)) },
              ...(onStudio ? [{ label: '在开发中打开', run: () => onStudio(path) }] : []),
              { label: '复制相对路径', run: () => void navigator.clipboard.writeText(workspaceFileTab(cwd, path).path) },
            ]}
          />
        </FileTreePane>
        <div className="spatial-files-preview">
          {selected ? (
            toolbar && <Preview tab={selected} toolbar={toolbar} onStudio={onStudio} onPath={showPath} />
          ) : (
            <div className="spatial-files-preview-empty">
              <Folders aria-hidden="true" />
              <strong>打开文件</strong>
              <span>从工作区目录树中选择文件</span>
            </div>
          )}
        </div>
      </div>
    </SideDrawer>
  );
}
