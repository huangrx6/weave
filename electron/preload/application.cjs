const { contextBridge, ipcRenderer } = require('electron');

// Only the local host page sees these capabilities. The sandbox speaks the existing view protocol.
contextBridge.exposeInMainWorld('applicationHost', {
  read: () => ipcRenderer.invoke('pi:application-view', 'read'),
  close: () => ipcRenderer.invoke('pi:application-view', 'close'),
  reference: text => ipcRenderer.invoke('pi:application-view', 'reference', text),
  toolbar: state => ipcRenderer.invoke('pi:application-view', 'toolbar', state),
  onToolbar: listener => {
    const receive = (_, value) => listener(value);
    ipcRenderer.on('pi:library-toolbar', receive);
    return () => ipcRenderer.removeListener('pi:library-toolbar', receive);
  },
});
contextBridge.exposeInMainWorld('piApi', {
  openExtensionDataView: ({ sourceId, viewParams }) => ipcRenderer.invoke('pi:extension-data-view-open', { sourceId, viewParams }),
  closeExtensionDataView: id => ipcRenderer.invoke('pi:extension-data-view-close', id),
  invokeExtensionView: payload => ipcRenderer.invoke('pi:extension-view-invoke', payload),
  onExtensionDataView: listener => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on('pi:extension-data-view', handler);
    return () => ipcRenderer.removeListener('pi:extension-data-view', handler);
  },
  onExtensionsChanged: listener => {
    const handler = () => listener();
    ipcRenderer.on('pi:extensions-changed', handler);
    return () => ipcRenderer.removeListener('pi:extensions-changed', handler);
  },
});
contextBridge.exposeInMainWorld('applicationBar', {
  command: (action, key) => ipcRenderer.invoke('pi:application-bar', action, key),
  subscribe: listener => {
    const receive = (_, state) => listener(state);
    ipcRenderer.on('pi:application-tabs', receive);
    return () => ipcRenderer.removeListener('pi:application-tabs', receive);
  },
});
