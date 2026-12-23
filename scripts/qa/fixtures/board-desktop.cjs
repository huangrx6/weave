'use strict';

// Launch the real app with its native keychain. Only the parent QA process
// can request a snapshot. No new bridge is exposed to the renderer.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
if (!process.send || !process.env.PI_STUDIO_USER_DATA || app.isPackaged) throw Error('Requires an isolated board QA process');
app.setAppPath(path.resolve(__dirname, '../../..'));
// Samples alone can miss a window that flashed between two captures.
const hiddenRun = process.argv.includes('--weave-qa-hidden');
let surfaced = false;
if (hiddenRun) app.on('browser-window-created', (_, window) => {
  const remember = () => { surfaced = true; };
  if (window.isVisible() || window.isFocused()) remember();
  window.once('show', remember);
  window.once('focus', remember);
});
require('../../../electron/main/index.cjs');
const { getWindow } = require('../../../electron/main/core/state.cjs');
const output = path.dirname(process.env.PI_STUDIO_USER_DATA);
process.on('message', async ({ rect, file }) => {
  try {
    const win = getWindow();
    const hidden = !win.isVisible() && !win.isFocused();
    if (hiddenRun && (surfaced || !hidden)) throw Error('QA window was shown or focused');
    if (rect) {
      if (![output, path.join(output, 'frames')].includes(path.dirname(file)) || !file.endsWith('.png')) throw Error('Invalid capture path');
      const frame = await win.webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
      if (frame.isEmpty()) throw Error('Empty board capture');
      await fs.writeFile(file, frame.resize({ width: rect.width }).toPNG());
    }
    process.send({ hidden });
  } catch (error) {
    process.send({ error: error.message });
  }
});
