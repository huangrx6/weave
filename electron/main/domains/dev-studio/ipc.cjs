const { ipcMain } = require('electron');
const { getWindow } = require('../../core/state.cjs');
const { devStudioRequest, devStudioTrial, devStudioTerminal, pickLaunchPath } = require('./index.cjs');

function registerDevStudioIpc() {
  const guarded = handle => (event, request) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents
      || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('只允许主窗口操作开发视图');
    }
    return handle(event.sender, request);
  };
  ipcMain.handle('pi:dev-studio', guarded(devStudioRequest));
  ipcMain.handle('pi:dev-studio-pick-path', guarded(pickLaunchPath));
  ipcMain.handle('pi:dev-studio-trial', guarded(devStudioTrial));
  ipcMain.handle('pi:dev-studio-terminal-create', guarded(devStudioTerminal));
}

module.exports = { registerDevStudioIpc };
