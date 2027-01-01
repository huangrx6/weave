// 索引色直接取自插画色板。跟随明暗主题的对比度由各场景单独控制。
function readInks() {
  const root = typeof document === 'undefined' ? undefined : getComputedStyle(document.documentElement);
  const shades = (name: string) =>
    root
      ?.getPropertyValue('--companion-' + name)
      .trim()
      .split(/\s+/) ?? [];
  return {
    coral: shades('coral'),
    lemon: shades('lemon'),
    lime: shades('lime'),
    rose: shades('rose'),
    honey: shades('honey'),
    amber: shades('amber'),
    cherry: shades('cherry'),
    indigo: shades('indigo'),
    lilac: shades('lilac'),
    red: shades('red'),
    snow: shades('snow'),
    frost: shades('frost'),
    blue: shades('blue'),
    glaze: shades('glaze'),
  };
}
export const inks = readInks();
