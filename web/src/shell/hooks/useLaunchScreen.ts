import { useEffect } from 'react';
import { stopLaunchScreen } from '../launch/launch-screen';

// A window may remount the workspace after the error boundary offers a retry.
let workspaceRevealed = false;

export function dismissLaunchScreen() {
  stopLaunchScreen();
  document.getElementById('launch-screen')?.remove();
  document.getElementById('root')!.inert = false;
}

export function useLaunchScreen(viewReady: boolean) {
  useEffect(() => {
    const screen = document.getElementById('launch-screen');
    if (!viewReady || workspaceRevealed || screen?.dataset.leaving) return;

    // A fallback may have removed the screen while the fade was running.
    // Only a ready workspace can consume preload's queued navigation.
    const reveal = () => {
      if (workspaceRevealed || (screen && !screen.isConnected)) return;
      workspaceRevealed = true;
      dismissLaunchScreen();
      window.piApi.workspaceReady?.();
    };
    if (!screen) return reveal();
    screen.dataset.leaving = 'true';
    stopLaunchScreen();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!screen.dataset.visible || document.hidden || reducedMotion.matches
      || window.matchMedia('(forced-colors: active)').matches || document.documentElement.dataset.reducedMotion === 'true') {
      reveal();
      return;
    }
    const fade = screen.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 120,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards',
    });
    const skipFade = () => { if (reducedMotion.matches) fade.finish(); };
    reducedMotion.addEventListener('change', skipFade);
    const finish = () => {
      reducedMotion.removeEventListener('change', skipFade);
      reveal();
    };
    void fade.finished.then(finish, finish);
  }, [viewReady]);
}
