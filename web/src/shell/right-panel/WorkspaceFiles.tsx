import { LoadingState } from '../../shared/ui/LoadingState';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { CaseSensitive, ChevronRight, ListFilter, LocateFixed, Regex, Search, TextSearch, WholeWord } from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { FileName } from '../../shared/files/PathLabel';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { errorText } from '../../shared/lib/error-text';
import type { FileContentMatches, FileContentResults, FileSearchOptions } from '../../types/workspace';
import type { FileTreeState } from '../session/session-layout';
import { WorkspaceFileTree } from './WorkspaceFileTree';
import './styles/workspace-files.css';

type Open = (path: string, preview: boolean, line?: number) => void;
const flags = [['caseSensitive', '区分大小写', CaseSensitive], ['wholeWord', '全字匹配', WholeWord], ['regex', '正则表达式', Regex]] as const;
const defaultOptions: FileSearchOptions = {};
const defaultExpanded: string[] = [];

function ExplorerPath({ path }: { path: string; picker?: boolean }) {
  const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return <><FileKindIcon path={path} /><FileName className="explorer-basename" name={path.slice(split + 1)} />
    {split >= 0 && <small className="explorer-dirname"><bdi dir="ltr">{path.slice(0, split)}</bdi></small>}</>;
}

function MatchGroup({ file, open }: { file: FileContentMatches; open: Open }) {
  const [expanded, setExpanded] = useState(true);
  return <section className="explorer-match-group">
    <button type="button" className="explorer-path" aria-expanded={expanded} title={file.path} onClick={() => setExpanded(value => !value)}>
      <i className="explorer-disclosure"><ChevronRight aria-hidden /></i>
      <ExplorerPath path={file.path} /><small className="explorer-count">{file.count}</small>
    </button>
    <Disclosure open={expanded}>{() => file.rows.map((row, index) => <button type="button" key={index} className="explorer-hit"
      title={file.path + ':' + row.line} onClick={() => open(file.path, true, row.line)} onDoubleClick={() => open(file.path, false, row.line)}>
      <span className="explorer-line">{row.line}</span><code>{row.parts.map((part, at) => part.match
        ? <mark key={at}>{part.text}</mark> : part.text)}</code>
    </button>)}</Disclosure>
  </section>;
}

function SearchResults({ cwd, mode, query, options, open }: {
  cwd: string; mode: FileTreeState['mode']; query: string; options: FileSearchOptions; open: Open;
}) {
  const [result, setResult] = useState<FileContentResults | string[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true, started = false;
    const requestId = crypto.randomUUID();
    const timer = setTimeout(async () => {
      started = true;
      try {
        const next = mode === 'content'
          ? await window.piApi.searchFileContents({ cwd, query, options, requestId })
          : (await window.piApi.searchFiles({ cwd, query })).files.filter(file => file.type === 'file').map(file => file.path);
        if (active) setResult(next);
      } catch (cause) {
        if (active) setError(errorText(cause));
      }
    }, 170);
    return () => {
      active = false;
      clearTimeout(timer);
      if (started && mode === 'content') window.piApi.cancelFileContentSearch(requestId);
    };
  }, [cwd, mode, query, options]);
  if (error) return <p className="explorer-message" role="alert">{error}</p>;
  if (!result) return <p className="explorer-message"><LoadingState variant="row">正在搜索…</LoadingState></p>;
  const count = Array.isArray(result) ? result.length : result.count;
  if (!count) return <p className="explorer-message" role="status">没有匹配结果</p>;
  return <div className="explorer-results">
    {Array.isArray(result) ? result.map(path => <button key={path} type="button" className="explorer-path" title={path}
      onClick={() => open(path, true)} onDoubleClick={() => open(path, false)}><ExplorerPath path={path} /></button>) : <>
      <p className="explorer-summary" role="status">{result.truncated && '仅显示前 '}{count} 处匹配 · {result.files.length} 个文件</p>
      {result.files.map(file => <MatchGroup key={file.path} file={file} open={open} />)}
    </>}
  </div>;
}

export function WorkspaceFiles({ cwd, selected, open, state, update, actions, previewOnClick, indicators, project }: {
  project?: { searchRef: RefObject<HTMLInputElement>; onLocate: () => void };
  previewOnClick?: boolean; indicators?: ReadonlyMap<string, string>;
  actions: (path: string) => import('../../shared/ui/ActionMenu').MenuAction[];
  cwd: string; selected?: string; open: Open; state?: FileTreeState; update: (patch: Partial<FileTreeState>) => void;
}) {
  const { mode = 'name', query = '', expanded = defaultExpanded, options = defaultOptions } = state ?? {};
  const [filters, setFilters] = useState(Boolean(options.include || options.exclude));
  const localInput = useRef<HTMLInputElement>(null);
  const input = project?.searchRef ?? localInput;
  const [collapsed, setCollapsed] = useState(false);
  const [revealRequest, setRevealRequest] = useState(0);
  const term = mode === 'content' ? query : query.trim();
  const updateOptions = (patch: FileSearchOptions) => update({ options: { ...options, ...patch } });
  if (!cwd) return <div className="panel-empty">选择工作区后可浏览文件。</div>;
  return <div className="panel-file-browser workspace-files">
    <div className="explorer-fields">
      <div className="explorer-search-row">
        <div className="search-field explorer-search">
          <Search aria-hidden="true" />
          <input ref={input} type="search" autoComplete="off" spellCheck={false} aria-label="搜索工作区文件"
            placeholder={mode === 'content' ? '搜索文件内容…' : project ? '筛选文件…' : '查找文件…'}
            value={query} onChange={event => update({ query: event.target.value })} />
          {mode === 'content' && <div className="explorer-flags">{flags.map(([key, title, Icon]) =>
            <button type="button" key={key} aria-pressed={Boolean(options[key])} title={title} aria-label={title}
              onClick={() => { updateOptions({ [key]: !options[key] }); input.current?.focus(); }}><Icon /></button>)}</div>}
        </div>
        {project && selected && <button type="button" className="icon-button explorer-locate" title="定位当前文件" aria-label="定位当前文件"
          onClick={() => {
            setCollapsed(false);
            setRevealRequest(value => value + 1);
            project.onLocate();
          }}><LocateFixed aria-hidden="true" /></button>}
        {!project && <button type="button" className="icon-button dev-search-mode" aria-pressed={mode === 'content'}
          title={mode === 'content' ? '切换到文件名搜索' : '搜索文件内容'} aria-label="搜索文件内容"
          onClick={() => { update({ mode: mode === 'name' ? 'content' : 'name' }); input.current?.focus(); }}>
          <TextSearch aria-hidden="true" />
        </button>}
        {mode === 'content' && <button type="button" className="icon-button explorer-filter-toggle" aria-label="筛选文件范围" title="筛选文件范围"
          aria-expanded={filters} data-filtered={Boolean(options.include || options.exclude) || undefined}
          onClick={() => setFilters(value => !value)}><ListFilter /></button>}
      </div>
      <Disclosure open={filters && mode === 'content'}><div className="explorer-filters">
        <label>包含文件<input placeholder="例如 src/**/*.ts" value={options.include ?? ''} onChange={e => updateOptions({ include: e.target.value })} /></label>
        <label>排除文件<input placeholder="例如 **/*.test.ts" value={options.exclude ?? ''} onChange={e => updateOptions({ exclude: e.target.value })} /></label>
      </div></Disclosure>
    </div>
    {term ? <SearchResults key={JSON.stringify([cwd, mode, term, options])} cwd={cwd} mode={mode} query={term} options={options} open={open} />
      : mode === 'name' ? <>
        {project && <button type="button" className="explorer-section" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
          <i className="explorer-disclosure"><ChevronRight aria-hidden="true" /></i>所有文件
        </button>}
        {!collapsed && <WorkspaceFileTree key={cwd} cwd={cwd} selected={selected} expanded={expanded} open={open} actions={actions}
          project={project ? { revealRequest } : undefined}
          previewOnClick={previewOnClick} indicators={indicators} rowHeight={project ? 28 : 29}
          toggle={path => update({ expanded: expanded.includes(path) ? expanded.filter(item => item !== path) : [...expanded, path] })} />}
      </>
      : <p className="explorer-message">输入关键词，搜索工作区文件内容。</p>}
  </div>;
}
