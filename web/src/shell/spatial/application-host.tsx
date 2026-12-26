import { ApplicationBar } from './ApplicationBar';
import { createRoot } from 'react-dom/client';
import { ExtensionViewPanel } from '../../features/extensions/ExtensionViewPanel';
import type { ExtensionViewUiDescriptor } from '../../types/extension-types';
import { applyWindowAppearance, loadPreferences, setActivePreferences } from '../../shared/lib/preferences';
import { toast, ToastProvider } from '../../shared/ui/Toast';
import '../../styles/app.css';

declare global {
  interface Window {
    applicationHost: {
      read(): Promise<{ title: string; view: ExtensionViewUiDescriptor }>;
      close(): void;
      reference(text: string): void;
      toolbar(state: unknown): Promise<void>;
      onToolbar(listener: (event: { attached: boolean; action?: string }) => void): () => void;
    };
  }
}

function refresh() {
  const preferences = loadPreferences();
  setActivePreferences(preferences);
  applyWindowAppearance(preferences);
}
refresh();
window.addEventListener('storage', refresh);
window.addEventListener('focus', refresh);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refresh);

const root = createRoot(document.getElementById('root')!);
const host = window.applicationHost;
if (location.search.startsWith('?bar=')) {
  document.documentElement.dataset.applicationBar = '';
  root.render(<ApplicationBar />);
}
else void host.read().then(({ title, view }) => {
  document.title = title;
  root.render(<ToastProvider><ExtensionViewPanel title={title} view={view} generation={0} workspaces={[]}
    onNotify={({ message, tone }) => toast(message, tone === 'success' || tone === 'warning' || tone === 'error' ? tone : 'info')}
    onSendPrompt={text => host.reference(text)}
    onOpenTemporaryChat={options => host.reference(options?.prompt ?? '')}
    onClose={() => host.close()} /></ToastProvider>);
}).catch(() => root.render(<div role="alert">应用已不可用，请重新打开。</div>));
