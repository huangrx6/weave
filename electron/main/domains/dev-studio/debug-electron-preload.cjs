// Loaded in the user-launched Electron process only. The main inspector pauses
// before Chromium opens its CDP endpoint. Hold the initial navigation while
// the host enables Target.setAutoAttach and installs breakpoints on open pages.
// Preserve native app entry loading, process.argv, app.getAppPath and whenReady.
delete process.env.NODE_OPTIONS;
process.once('loaded', () => {
  if (process.type !== 'browser') return;
  const { app } = require('electron');
  const { existsSync } = require('node:fs');
  const readyFile = require('node:path').join(__dirname, 'attached');
  const restores = [];
  let release;
  const ready = new Promise(resolve => { release = resolve; });

  function hold(_event, contents) {
    if (contents.getType() !== 'window' && contents.getType() !== 'browserView') return;
    for (const method of ['loadFile', 'loadURL']) {
      const original = contents[method];
      const descriptor = Object.getOwnPropertyDescriptor(contents, method);
      const delayed = async function (...args) {
        await ready;
        if (!contents.isDestroyed()) return original.apply(this, args);
      };
      contents[method] = delayed;
      restores.push(() => {
        if (contents[method] !== delayed) return;
        if (descriptor) Object.defineProperty(contents, method, descriptor);
        else delete contents[method];
      });
    }
  }

  app.on('web-contents-created', hold);
  const timer = setInterval(() => {
    if (!existsSync(readyFile)) return;
    clearInterval(timer);
    app.off('web-contents-created', hold);
    for (const restore of restores) restore();
    release();
  }, 20).unref();
});
