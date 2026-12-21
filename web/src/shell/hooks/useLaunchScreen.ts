import { useEffect } from 'react';

export function useLaunchScreen(viewReady: boolean) {
  useEffect(() => {
    const screen = document.getElementById('launch-screen');
    if (!screen || !viewReady || screen.dataset.leaving) return;
    screen.dataset.leaving = 'true';

    // Wallpaper decoding and the brand intro never delay workspace access.
    const reveal = () => {
      screen.remove();
      document.getElementById('root')!.inert = false;
      window.piApi.workspaceReady?.();
    };
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches || document.documentElement.dataset.reducedMotion === 'true') {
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
