const { ipcMain } = require('electron');
const { networkService } = require('./network.cjs');

function registerNetworkIpc(waitForStartup) {
  const handle = (channel, run) => ipcMain.handle(channel, async (_event, payload) => {
    await waitForStartup();
    return run(networkService(), payload);
  });
  handle('pi:network-settings', network => network.snapshot());
  handle('pi:network-save', async (network, settings) => {
    const saved = await network.save(settings);
    void require('../mcp/index.cjs').refreshMcpNetwork().catch(() => {});
    return saved;
  });
  handle('pi:network-detect', (network, settings) => network.inspect(settings));
  handle('pi:network-test', (network, settings) => network.inspect(settings, true));
}

module.exports = { registerNetworkIpc };
