import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { ProjectLauncherModal } from '../../../web/src/shell/sidebar/ProjectLauncherModal';
import { PlanEditor } from '../../../web/src/features/plans/PlanEditor';
import { RemoteWorkspaceBrowserDrawer } from '../../../web/src/features/remote-hosts/RemoteWorkspaceBrowserDrawer';
import { DiffView } from '../../../web/src/shared/ui/DiffView';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

const workspace = { id: 'demo', hostId: 'host', name: '示例', remotePath: '/demo', description: '', createdAt: 1, updatedAt: 1 };
const calls: string[] = [];
Object.assign(window, { calls, piApi: {
  planPreview: async () => null,
  remoteHostsList: async () => ({ hosts: [{ id: 'host', name: '示例主机', host: 'example.invalid', lastStatus: 'unknown' }] }),
  remoteWorkspacesList: async () => [],
  remoteWorkspaceSave: async ({ remotePath }: { remotePath: string }) => {
    calls.push(remotePath);
    return { ...workspace, remotePath };
  },
  remoteWorkspaceListDir: async () => ({ ok: true, path: '', entries: [] }),
} });

const noop = () => {};
const patch = '@@ -1 +1 @@\n-' + 'old'.repeat(100) + '\n+' + 'new'.repeat(100);
const views = {
  '#project': <ProjectLauncherModal workspaces={[]} activeWorkspace="" covers={new Map()} onSaveCover={noop}
    onClose={noop} onChooseLocalFolder={noop} onSelectLocalWorkspace={noop} onOpenRemoteWorkspace={noop}
    onOpenRemoteTerminal={noop} onManageRemoteHosts={noop} />,
  '#plan': <PlanEditor initial={{}} workspaces={[]} currentWorkspace="" onChooseWorkspace={async () => null} onClose={noop} />,
  '#file': <RemoteWorkspaceBrowserDrawer workspace={workspace} onClose={noop} />,
  '#diff': <div style={{ width: 720 }}>
    <button>开始</button>
    {(['split', 'unified'] as const).map(layout => <DiffView key={layout} embedded
      file={{ path: 'example.ts', label: 'example.ts', status: 'modified', added: 1, removed: 1, patch }}
      options={{ layout, wrap: false, wordDiff: false, hideImports: false }} />)}
    <button>结束</button>
  </div>,
};

createRoot(document.getElementById('root')!).render(<ToastProvider>{views[location.hash as keyof typeof views]}</ToastProvider>);
