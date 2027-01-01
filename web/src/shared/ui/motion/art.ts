import castUrl from './art/sakura.webp';
import senseiUrl from './art/gojo.webp';
import landUrl from './art/landscapes.webp';

// Loaded with the optional renderer, never by the default controls.
function sprite(url: string) {
  const image = new Image();
  image.src = url;
  return image;
}
export const castArt = sprite(castUrl);
export const senseiArt = sprite(senseiUrl);
export const landArt = sprite(landUrl);
export const ready = Promise.allSettled([castArt, senseiArt, landArt].map((image) => image.decode()));
