// Read fixed CSS lengths during placement, before mutating the surface. The menu
// offset and the free space used to choose a side must use the same distance.
function currentSpacing() {
  const style = getComputedStyle(document.documentElement);
  return (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
}

export function readPopoverSpacing() {
  const px = currentSpacing();
  return {
    gap: px('--popover-gap'),
    inset: px('--popover-inset'),
    menuGap: px('--menu-gap'),
    edge: px('--content-gutter'),
    canvasInset: px('--space-2-5'),
  };
}

// The image viewer computes slide positions in JS and accepts numeric pixels.
export function readLightboxSpacing() {
  const px = currentSpacing();
  return {
    thumbnailPadding: px('--space-half'),
    thumbnailGap: px('--space-2'),
    diagramPadding: 2 * px('--space-6'),
    imagePadding: 2 * px('--space-8'),
  };
}
