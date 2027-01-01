/** In-memory editor, explorer and Git data. No desktop calls or real Git operations. */
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/features/git/styles/statusbar-git-chip.css';
import '../../../web/src/features/dev-studio/styles/studio.css';
import '../../../web/src/features/dev-studio/styles/editor.css';
import { StudioWelcome } from '../../../web/src/features/dev-studio/StudioWelcome';
import { WorkspaceFiles } from '../../../web/src/shell/right-panel/WorkspaceFiles';
import GitWorkspaceDialog from '../../../web/src/features/git/GitWorkspaceDialog';
import GitCommitDiffDialog from '../../../web/src/features/git/GitCommitDiffDialog';
import { PanelProvider, PanelOutlet } from '../../../web/src/shared/ui/PanelDock';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';

const cwd = '/workspace/product/design-system';
const branch = 'feature/workspace/navigation/improve-keyboard-selection-and-search-results';
const name = '工作台 · 组件库';
const paths = ['src/components/navigation/WorkspaceNavigationKeyboardShortcuts.test.tsx', 'src/components/search/SearchResults.tsx',
  'src/components/navigation/index.ts', 'src/components/search/index.ts', 'src/theme/colors.css', 'README.md',
  'src/WorkspaceNavigationKeyboardShortcuts.test.tsx', ...Array.from({ length: 27 }, (_, i) => 'src/views/WorkspacePanel' + (i + 1) + '.tsx')];
const files = paths.map(path => ({ type: 'file', path, name: path.split('/').pop() }));
const root = createRoot(document.getElementById('root')!);
const head = 'a4ee07ad';
const entries = ['src', 'docs', 'scripts'].map(path => ({ name: path, type: 'directory', path }));
const noop = () => {};
function History() {
  const commit = { hash: head, message: '改进键盘导航与文件筛选', author: 'Studio', date: '2026-12-20T12:00:00Z',
    files: paths.map(path => ({ path, code: 'M' })) };
  return <PanelProvider><div className="app"><div className="spatial-shell"><div className="spatial-stage">
    <header className="spatial-header" />
    <div className="spatial-workspace"><GitCommitDiffDialog cwd={cwd} commit={commit} onClose={noop} /></div>
    <PanelOutlet />
  </div></div></div></PanelProvider>;
}

function Explorer({ project, directory }: { project: boolean; directory: string }) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [state, update] = useState({ expanded: ['src'] });
  return <div className={project ? 'spatial-files-tree' : 'dev-tree'} data-filtering="true" style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100%' }}>
    <WorkspaceFiles cwd={directory} project={project ? { searchRef, onLocate: noop } : undefined} state={state} update={patch => update(old => ({ ...old, ...patch }))}
    open={noop} actions={() => []} />
  </div>;
}

window.showExample = (page: string, empty: boolean, theme: string, directory = cwd) => {
  let retried = false;
  document.documentElement.dataset.theme = theme;
  window.piApi = {
    files: async (root, path) => {
      if (root !== cwd) {
        if (retried) return { entries: [files[5]] };
        retried = true;
        throw new Error('无法打开目录 /workspace/samples/long-directory-without-permissions/' + root);
      }
      return { entries: empty ? [] : !path ? [...entries, files[5]] : path === 'src' ? files.slice(6) : [] };
    },
    searchFiles: async ({ query }) => ({ files: files.filter(file => file.path.includes(query)) }),
    searchFileContents: async ({ query }) => ({ count: 5, files: paths.slice(0, 5).map((path, i) => ({ path, count: 1,
      rows: [{ line: i + 1, parts: [{ text: 'export const ' }, { match: true, text: query }, { text: ' = true;' }] }] })) }),
    cancelFileContentSearch: noop,
    gitWorkspaceRead: async (_cwd, read) => {
      switch (read.kind) {
        case 'state': return { head, branch, remotes: ['origin'], files: empty ? [] :
          paths.map((path, i) => ({ path, worktree: i < 4 ? ' ' : 'M', index: i < 4 ? 'M' : ' ' })) };
        case 'diff': return { path: read.path, label: read.path, patch: '@@ -4,4 +4,4 @@\n export function selectRow(index: number) {\n-  const row = rows[index];\n+  const row = rows.at(index);\n   return row;\n }',
          completeCounts: true, added: 1, removed: 1 };
        case 'remoteInfo': return { pushUrls: ['example'], version: '1' };
        case 'syncPreview': return { head, branch, target: branch, address: 'example.test/workspace/design-system',
          operation: read.operation, outgoing: read.operation === 'push' ? 2 : 0, incoming: read.operation === 'pull' ? 2 : 0, remoteHead: 'e19ddf97' };
        case 'syncCommits': return [{ hash: head, subject: '改进键盘导航与文件筛选' }, { hash: 'cb317a91', subject: '校准目录层级与文件图标' }];
        default: throw Error('Unexpected read: ' + read.kind);
      }
    },
  };
  flushSync(() => root.render(<ToastProvider key={[theme, page, empty].join('-')}>
    {page === 'studio' ? <div style={{ display: 'flex', height: '100vh' }}>
      <StudioWelcome cwd={cwd} projectName={name} scope={branch} changed={empty ? [] : paths.map((path, i) =>
        ({ path, status: 'modified', added: 42 - i, removed: 2 + i }))} patches={new Map()} onOpen={noop} searchToken={0} />
    </div> : page === 'files' || page === 'tree' ? <Explorer directory={directory} project={page === 'tree'} />
      : page === 'history' ? <History /> : <GitWorkspaceDialog cwd={cwd} repository={{ id: 'example', name, root: cwd }} page={page} onClose={noop} />}
  </ToastProvider>));
};
