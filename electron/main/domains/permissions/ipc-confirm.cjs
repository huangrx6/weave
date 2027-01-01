/**
 * IPC：工具权限确认。
 * 为主窗口注册待确认快照及响应监听，请求也会主动推送。
 */

const { ipcMain } = require('electron');
const { registerConfirmationIpc } = require('./confirmations.cjs');

function registerConfirmIpc() {
  registerConfirmationIpc(ipcMain);
}

module.exports = { registerConfirmIpc };
