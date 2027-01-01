'use strict';

const { getWindow } = require('../../core/state.cjs');
const { managedDataSubdirectory, studioDataDirectory, STUDIO_MANAGED_DATA_DIR } = require('../../core/studio-paths.cjs');

const chats = new Map();

// Use Durable's monotonic local ID, never a renderer-supplied path or a
// project cwd. This is a working directory, not an operating system sandbox.
function chatDirectory(durableId, create = true) {
  if (!Number.isSafeInteger(durableId) || durableId <= 0) throw new Error('聊天目录标识无效');
  return managedDataSubdirectory(studioDataDirectory(),
    [STUDIO_MANAGED_DATA_DIR, 'chat-work', String(durableId)], { create });
}

function broadcastTemporaryEvent(payload) {
  try {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('pi:temporary-event', payload);
  } catch { /* no window during shutdown */ }
}

function forgetOwner(id, durableId) {
  try {
    require('../../services/tool-window/index.cjs').forgetToolWindowOwners(['temporary:' + id]);
  } catch { /* window may already be closed */ }
  try {
    const directory = chatDirectory(durableId, false);
    if (directory) require('node:fs').rmdirSync(directory);
  } catch { /* Preserve all non-empty directories, including user-created files. */ }
  broadcastTemporaryEvent({ id, type: 'deleted' });
}

module.exports = { chats, chatDirectory, broadcastTemporaryEvent, forgetOwner };
