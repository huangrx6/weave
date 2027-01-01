import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, RefreshCw, Search, X } from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import type { TeamThreadDiffFile } from '../../types/team';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { FileName } from '../../shared/files/PathLabel';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { LoadingState } from '../../shared/ui/LoadingState';
import { changeStats, INITIAL_CHANGE_COUNT } from './editor-changes';
import { localPath } from './editor-workspace';
import { StudioDiagram } from './StudioDiagram';
import './styles/welcome.css';

type Props = {
  cwd: string;
  projectName: string;
  scope?: string;
  changed: TeamThreadDiffFile[];
  patches: ReadonlyMap<string, string>;
  onOpen: (path: string) => void;
  searchToken: number;
};

const entryFile = /^(?:readme(?:\.\w+)?|package\.json|pom\.xml|build\.gradle(?:\.kts)?|go\.mod|pyproject\.toml|cargo\.toml|(?:main|index|app|server|manage)\.\w+)$/i;
const statusText = { added: '已新增', modified: '已修改', deleted: '已删除' };

type Lookup = { cwd: string; query: string; paths?: string[]; error?: string };

// An empty query lists only likely entry files in the root. Never run a
// workspace-wide search on initial display or while the IME owns the text.
function useFileLookup(cwd: string, query: string | null) {
  const [revision, retry] = useState(0);
  const [result, setResult] = useState<Lookup>();
  useEffect(() => {
    if (query === null || !cwd) return;
    let live = true;
    const timer = window.setTimeout(async () => {
      try {
        const items = query
          ? (await window.piApi.searchFiles({ cwd, query })).files
          : (await window.piApi.files(cwd, '')).entries.filter(item => entryFile.test(item.name));
        const paths = items.filter(item => item.type === 'file' && localPath(item.path)).map(item => item.path);
        if (live) setResult({ cwd, query, paths });
      } catch (error) {
        if (live) setResult({ cwd, query, error: errorText(error) });
      }
    }, query ? 170 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [cwd, query, revision]);
  const current = result?.cwd === cwd && result.query === query ? result : undefined;
  return { ...current, reload: () => { setResult(undefined); retry(value => value + 1); } };
}

function FileLabel({ path }: { path: string }) {
  const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return <>
    <FileKindIcon path={path} />
    <span className="dev-welcome-label">
      <FileName keepTail name={path.slice(split + 1)} />
      {split >= 0 && <small className="dev-welcome-dir"><bdi dir="ltr">{path.slice(0, split)}</bdi></small>}
    </span>
  </>;
}

function ChangeSummary({ file, patch }: { file: TeamThreadDiffFile; patch?: string }) {
  const stats = changeStats(file, patch);
  if (!stats || !(stats.added + stats.removed) || file.binary) {
    return <span className="dev-welcome-state">{statusText[file.status]}</span>;
  }
  const { added, removed } = stats;
  return <span className="dev-welcome-delta" title={statusText[file.status] + ' · 新增 ' + added + ' 行，删除 ' + removed + ' 行'}>
    {added > 0 && <ins>+{added}</ins>}
    {removed > 0 && <del>−{removed}</del>}
  </span>;
}

export function StudioWelcome({ cwd, projectName, scope, changed: changes, patches, onOpen, searchToken }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const listId = useId();
  const lastSearch = useRef(searchToken);
  const [query, setQuery] = useState('');
  const [composing, setComposing] = useState(false);
  const [active, select] = useState(0);
  const [limit, show] = useState(INITIAL_CHANGE_COUNT);
  const term = query.trim();
  const searching = Boolean(term);
  const mac = desktopPlatform() === 'darwin';
  const hasChanges = changes.length > 0;
  const lookup = useFileLookup(cwd, composing || (!searching && hasChanges) ? null : term);
  const matches = searching && !composing ? lookup.paths ?? [] : [];
  const selected = matches[active];
  const title = searching ? '搜索结果' : hasChanges ? '工作区变更' : '项目入口文件';
  const name = projectName || cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;

  useEffect(() => {
    if (lastSearch.current === searchToken) return;
    lastSearch.current = searchToken;
    input.current?.focus();
    input.current?.select();
  }, [searchToken]);

  function update(value: string) {
    setQuery(value);
    select(0);
    if (results.current) results.current.scrollTop = 0;
  }
  function clear() {
    update('');
    input.current?.focus();
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (composing || isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      clear();
    } else if (event.key === 'Enter' && selected) {
      event.preventDefault();
      if (!event.repeat) onOpen(selected);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = menuFocusIndex(event.key, active, matches.length, true);
      if (next === null) return;
      event.preventDefault();
      select(next);
      results.current?.children[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function fileRow(path: string, file?: TeamThreadDiffFile) {
    const available = localPath(path) && file?.status !== 'deleted';
    return <button type="button" key={path} className="dev-welcome-file" title={path} disabled={!available}
      aria-label={file ? path + '，' + statusText[file.status] : path} onClick={() => onOpen(path)}>
      <FileLabel path={path} />
      {file && <ChangeSummary file={file} patch={patches.get(path)} />}
    </button>;
  }

  return <div className="dev-welcome">
    <div className="dev-welcome-body">
      <div className="dev-welcome-identity">
        <StudioDiagram />
        <div>
          <h2 title={name}>{name}</h2>
          <div className="dev-welcome-context">
            {scope && <><BranchIcon aria-hidden /><bdi dir="ltr" title={scope}>{scope}</bdi><i aria-hidden /></>}
            <span>{hasChanges ? changes.length + ' 个文件有改动' : '暂无文件改动'}</span>
          </div>
        </div>
      </div>
      <div className="search-field dev-welcome-search">
        <Search aria-hidden />
        <input ref={input} type="search" name="quick-open" role="combobox" aria-label="快速打开文件"
          aria-keyshortcuts={mac ? 'Meta+P' : 'Control+P'} aria-autocomplete="list" aria-expanded={searching}
          aria-controls={searching ? listId : undefined} aria-activedescendant={selected ? listId + '-' + active : undefined}
          placeholder="输入文件名或路径…" spellCheck={false} autoComplete="off"
          value={query} onChange={event => update(event.target.value)} onKeyDown={navigate}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={event => { setComposing(false); update(event.currentTarget.value); }} />
        {query && <button type="button" className="icon-button" aria-label="清空搜索" title="清空搜索"
          onMouseDown={event => event.preventDefault()} onClick={clear}><X /></button>}
        <kbd aria-hidden>{mac ? '⌘ P' : 'Ctrl P'}</kbd>
      </div>

      <section aria-label={title}>
        <header className="dev-welcome-heading">
          <h3 aria-live="polite">{title}{searching && lookup.paths && ' · ' + matches.length}</h3>
        </header>
        {searching ? <div ref={results} id={listId} role="listbox" aria-label="匹配的文件"
          className="dev-welcome-list" aria-busy={!lookup.paths && !lookup.error}>
          {matches.map((path, index) => <button type="button" role="option" key={path} id={listId + '-' + index}
            className="dev-welcome-file" aria-label={path} title={path} tabIndex={-1} aria-selected={active === index}
            onMouseDown={event => event.preventDefault()} onMouseMove={() => select(index)} onClick={() => onOpen(path)}>
            <FileLabel path={path} />
          </button>)}
        </div> : hasChanges ? <div className="dev-welcome-list">
          {changes.slice(0, limit).map(file => fileRow(file.path, file))}
          {changes.length > limit && <button type="button" className="dev-welcome-more" onClick={() => show(value => value + 20)}>
            <ChevronDown aria-hidden />查看更多文件 · 还剩 {changes.length - limit} 个
          </button>}
        </div> : <div className="dev-welcome-list">{lookup.paths?.map(path => fileRow(path))}</div>}

        {(searching || !hasChanges) && !composing && (
          lookup.error ? <div role="alert" className="dev-welcome-message">
            <span>{lookup.error}</span>
            <button type="button" onClick={() => { lookup.reload(); if (searching) input.current?.focus(); }}>
              <RefreshCw aria-hidden />重试
            </button>
          </div> : !lookup.paths ? <div className="dev-welcome-message">
            <LoadingState variant="row">{searching ? '正在查找文件…' : '正在读取项目文件…'}</LoadingState>
          </div> : !lookup.paths.length && <p role="status" className="dev-welcome-message">
            {searching ? '没有匹配的文件' : '未找到常用入口文件，可按名称或路径搜索。'}
          </p>
        )}
      </section>
    </div>
  </div>;
}
