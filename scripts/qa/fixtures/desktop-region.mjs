import { mkdir } from 'node:fs/promises';
import path from 'node:path';

// Record only a region of the isolated renderer. File names preserve real
// frame arrival times for scripts/qa/encode-desktop-frames.swift.
export async function recordDesktopRegion(app, output, bounds) {
  const frames = path.join(output, 'frames');
  await mkdir(frames);
  await app.evaluate(({ BrowserWindow }, { frames, bounds }) => {
    const view = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('renderer/index.html')).webContents;
    const fs = process.getBuiltinModule('fs');
    let last = -1;
    view.beginFrameSubscription(false, image => {
      const time = Date.now();
      if (time === last || image.isEmpty()) return;
      last = time;
      const scale = image.getSize().width / bounds.viewport;
      const crop = {};
      for (const key of ['x', 'y', 'width', 'height']) crop[key] = Math.round(bounds[key] * scale);
      fs.writeFileSync(frames + '/' + time + '.jpg', image.crop(crop).toJPEG(93));
    });
  }, { frames, bounds });
  return () => app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('renderer/index.html')).webContents.endFrameSubscription();
  });
}
