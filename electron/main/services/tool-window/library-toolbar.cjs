// The host owns all labels, icons and commands. Never accept callbacks, HTML or arbitrary IPC names.
const tools = {
  assets: ['sidebar', 'filters', 'sort', 'grid', 'gallery', 'list', 'import'],
  notes: ['sidebar', 'outline', 'focus'],
};
const count = value => Number.isSafeInteger(value) && value > 0 ? Math.min(value, 9999999) : 0;

function libraryToolbar(item, value) {
  if (!item.view || !value || typeof value !== 'object') return;
  const sidebar = value.sidebar === true;
  const id = item.extensionId.split(':').at(-1);
  if (id === 'studio.notes-library' && value.kind === 'notes') {
    return { kind: 'notes', sidebar, outline: value.outline === true, editable: value.editable === true, focus: value.focus === true };
  }
  if (id === 'studio.asset-library' && value.kind === 'assets') {
    return {
      kind: 'assets', sidebar, title: typeof value.title === 'string' ? value.title.slice(0, 40) : '',
      count: count(value.count), filters: count(value.filters), pending: count(value.pending),
      mode: ['grid', 'list'].includes(value.mode) ? value.mode : 'gallery',
    };
  }
}

function acceptsTool(active, key, action) {
  return !!active?.toolbar && active.mode === 'window' && active.tabId === key &&
    tools[active.toolbar.kind].includes(action);
}

module.exports = { libraryToolbar, acceptsTool };
