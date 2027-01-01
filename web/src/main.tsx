import { TitleHints } from './shared/ui/TitleHints';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppErrorBoundary } from './shared/ui/AppErrorBoundary';
import { dismissLaunchScreen } from './shell/hooks/useLaunchScreen';
import { desktopPlatform } from './shared/lib/desktop-platform';
import { getRendererLogReporter, installGlobalRendererErrorLogging } from './shared/lib/renderer-log-reporter';
import { ToastProvider } from './shared/ui/Toast';
import './styles/dsh-scrollbar.css';
import './styles/app.css';

document.documentElement.dataset.platform = desktopPlatform();
installGlobalRendererErrorLogging({ sourceLabel: 'main' });

async function start() {
  try {
    const [{ App }] = await Promise.all([import('./App'), window.piApi.waitForStartup?.()]);
    const status = document.getElementById('launch-status');
    if (status) status.textContent = '正在恢复对话';
    ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode>
      <AppErrorBoundary surface="main" onFallback={dismissLaunchScreen}>
        <ToastProvider><App /><TitleHints /></ToastProvider>
      </AppErrorBoundary>
    </React.StrictMode>);
  } catch (error) {
    getRendererLogReporter().reportError({
      level: 'error',
      event: 'renderer.startup_failed',
      msg: 'Renderer startup failed',
      error,
      meta: { surface: 'main' },
    });
    console.error('[pi-studio] renderer startup failed', error);
    dismissLaunchScreen();
    const root = document.getElementById('root')!;
    root.setAttribute('role', 'alert');
    root.textContent = '启动失败，请重新打开应用。';
  }
}

void start();
