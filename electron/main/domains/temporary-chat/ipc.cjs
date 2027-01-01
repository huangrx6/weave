const { ipcMain } = require('electron');
const { chatGroupCreate, chatGroupUpdate } = require('./chat-groups.cjs');
const {
  temporaryComposerResources,
  temporarySetSettings,
  temporaryCompact,
  chatDefaultModel,
  setChatDefaultModel,
  chatMemory,
  temporaryHistory,
  temporaryRead,
  temporaryModel,
  temporaryPrompt,
  renameTemporaryChat,
  setTemporaryChatArchived,
  setTemporaryChatPinned,
  setTemporaryMountedPlugins,
  deleteTemporaryChat,
  stopTemporary,
  closeTemporary,
  closeOwner,
} = require('./temporary-chat.cjs');

function registerTemporaryChatIpc() {
  const owners = new Set();
  ipcMain.handle('pi:chat-group-create', (_event, payload) => chatGroupCreate(payload));
  ipcMain.handle('pi:chat-group-update', (_event, payload) => chatGroupUpdate(payload));
  ipcMain.handle('pi:temporary-history', (_event, options) => temporaryHistory(options));
  ipcMain.handle('pi:temporary-composer-resources', (_event, input) => temporaryComposerResources(input));
  ipcMain.handle('pi:temporary-set-settings', (_event, input) => temporarySetSettings(input));
  ipcMain.handle('pi:chat-default-model', () => chatDefaultModel());
  ipcMain.handle('pi:chat-set-default-model', (_event, input) => setChatDefaultModel(input));
  ipcMain.handle('pi:temporary-read', (_event, id) => temporaryRead(id));
  ipcMain.handle('pi:room-cli-models', (_event, engine, refresh) =>
    require('./room-cli-model.cjs').roomCliModels(engine, refresh));
  ipcMain.handle('pi:temporary-model', (_event, payload) => temporaryModel(payload));
  ipcMain.handle('pi:temporary-rename', (_event, { id, title } = {}) => renameTemporaryChat(id, title));
  ipcMain.handle('pi:temporary-archive', (_event, { id, archived } = {}) => setTemporaryChatArchived(id, archived));
  ipcMain.handle('pi:temporary-pin', (_event, payload) => setTemporaryChatPinned(payload?.id, payload?.pinned));
  ipcMain.handle('pi:temporary-set-plugins', (_event, { id, pluginIds } = {}) => setTemporaryMountedPlugins(id, pluginIds));
  ipcMain.handle('pi:temporary-delete', (event, id, options) => deleteTemporaryChat(event.sender.id, id, options));
  ipcMain.handle('pi:chat-memory', (_event, payload) => chatMemory(payload));
  function trackOwner(event) {
    const owner = event.sender.id;
    if (!owners.has(owner)) {
      owners.add(owner);
      event.sender.once('destroyed', () => { owners.delete(owner); closeOwner(owner); });
    }
    return owner;
  }
  ipcMain.handle('pi:temporary-compact', (event, id) => temporaryCompact(trackOwner(event), id));
  ipcMain.handle('pi:temporary-prompt', async (event, payload) => {
    const owner = trackOwner(event);
    const send = data => {
      if (!event.sender.isDestroyed()) event.sender.send('pi:temporary-event', { id: payload.id, ...data });
    };
    await temporaryPrompt(owner, payload, send);
    return { ok: true };
  });
  ipcMain.handle('pi:temporary-stop', (event, id) => stopTemporary(event.sender.id, id));
  ipcMain.handle('pi:temporary-close', (event, id) => closeTemporary(event.sender.id, id));
}

module.exports = { registerTemporaryChatIpc };
