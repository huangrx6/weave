const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// The anchor is measured in CSS pixels. Electron expects host-relative DIP.
function embeddedToolBounds([width, height], zoom, anchor) {
  if (!anchor) return { x: 0, y: 0, width, height };
  const x = clamp(Math.round(anchor.x * zoom), 0, width - 1);
  const y = clamp(Math.round(anchor.y * zoom), 0, height - 1);
  return {
    x, y,
    width: clamp(Math.round((anchor.x + anchor.width) * zoom) - x, 1, width - x),
    height: clamp(Math.round((anchor.y + anchor.height) * zoom) - y, 1, height - y),
  };
}

function applicationBounds(item, saved, area) {
  const large = /studio\.(excalidraw|ppt-studio)$/.test(item.extensionId);
  const task = item.extensionId.endsWith('studio.task-board');
  const width = Math.min(area.width, Math.max(440, Math.round(saved?.width || (large ? area.width * .85 : task ? 900 : 1080))));
  const height = Math.min(area.height, Math.max(340, Math.round(saved?.height || (large ? area.height * .85 : task ? 620 : 760))));
  const axis = (start, size, len, value) => Math.max(start, Math.min(start + size - len, Math.round(value ?? (start + (size - len) / 2))));
  return { width, height, x: axis(area.x, area.width, width, saved?.x), y: axis(area.y, area.height, height, saved?.y) };
}

module.exports = { embeddedToolBounds, applicationBounds };
