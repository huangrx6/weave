// Pass to locator.evaluateAll. Sample solid CSS surfaces, including translucent
// overlays. For images, supply the fixture's lightest and darkest backing colors.
export function textContrast(elements, backing = 'white') {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function channels(color) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  }
  function blend([r, g, b, a], base, opacity = 1) {
    const alpha = a / 255 * opacity;
    return [r, g, b].map((v, i) => v * alpha + base[i] * (1 - alpha));
  }
  function luminance(rgb) {
    return rgb.reduce((total, channel, i) => {
      const x = channel / 255;
      return total + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  return elements.map(element => {
    const style = getComputedStyle(element);
    const fg = channels(style.color);
    const stack = [];
    for (let node = element; node; node = node.parentElement) stack.push(getComputedStyle(node));
    const composite = text => {
      const result = channels(backing).slice(0, 3);
      function paint(index, base) {
        if (index < 0) return text ? blend(fg, base) : base;
        const layer = stack[index];
        const surface = blend(channels(layer.backgroundColor), base);
        return blend([...paint(index - 1, surface), 255], base, +layer.opacity);
      }
      return paint(stack.length - 1, result);
    };
    const bg = composite(false);
    const a = luminance(composite(true)), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
