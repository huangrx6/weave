// Only number sibling plugin views that are currently in the floating window.
// Document and native tool titles belong to their respective views.
function applicationTabs(sessions) {
  const counts = new Map();
  return sessions.map(({ item, tabId, title, itemId }) => {
    let label = title || item.title;
    if (item.view && !itemId && !title) {
      const count = (counts.get(item.id) || 0) + 1;
      counts.set(item.id, count);
      if (count > 1) label += ' ' + count;
    }
    return { key: tabId, id: item.id, icon: item.iconDataUrl, title: label };
  });
}

module.exports = { applicationTabs };
