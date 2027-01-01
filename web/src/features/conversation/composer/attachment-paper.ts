// The drag data store exposes types and a count before drop, not file bytes.
// Render representative monochrome sheets; only real attachments get thumbnails.
export type Paper = 'photo' | 'sheet' | 'text';
export function paperKind(type: string): Paper {
  if (/image|video|\.(jpe?g|gif|webp|png|mp4|mov|webm)$/i.test(type)) return 'photo';
  return /spreadsheet|excel|csv|\.(xlsx?|tsv)$/i.test(type) ? 'sheet' : 'text';
}

export function paperCanvas(kind: Paper, style: CSSStyleDeclaration) {
  const paper = style.getPropertyValue('--paper-white');
  const ink = style.getPropertyValue('--attachment-ink');
  const canvas = document.createElement('canvas');
  canvas.width = 180;
  canvas.height = 222;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(3, 3);
  ctx.translate(30, 37);
  ctx.beginPath();
  ctx.roundRect(-27, -34, 54, 68, 5);
  ctx.fillStyle = paper;
  ctx.fill();
  const edge = ctx.createLinearGradient(-25, -35, 26, 38);
  edge.addColorStop(0, paper);
  edge.addColorStop(1, ink);
  ctx.globalAlpha = .2;
  ctx.fillStyle = edge;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.stroke();
  ctx.fillStyle = ink;
  if (kind === 'photo') {
    ctx.beginPath();
    ctx.roundRect(-23, -30, 46, 60, 2);
    ctx.clip();
    const sky = ctx.createLinearGradient(0, -30, 0, 31);
    sky.addColorStop(0, ink);
    sky.addColorStop(.68, paper);
    sky.addColorStop(1, ink);
    ctx.fillStyle = sky;
    ctx.globalAlpha = .53;
    ctx.fillRect(-23, -30, 46, 60);
    ctx.globalAlpha = .93;
    ctx.fillStyle = paper;
    ctx.beginPath();
    ctx.arc(8, -14, 6.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(-23, 31);
      for (let x = -23; x <= 23; x += .5) {
        ctx.lineTo(x, 1.1 + i * 6 + Math.sin(x * .14 + i * 2.56) * 5 + Math.cos(x * .29 - i * 1.37) * 1.9
          + Math.sin(x * 1.7) * .48 + Math.cos(x * 3.6) * .38);
      }
      ctx.lineTo(23, 31);
      ctx.globalAlpha = .25 + .19 * i;
      ctx.fill();
    }
  } else if (kind === 'text') {
    ctx.globalAlpha = .82;
    ctx.fillRect(-19, -24, 28, 3);
    ctx.globalAlpha = .38;
    [36, 31, 37, 35, 24, 0, 37, 32, 36, 17].forEach((w, i) => ctx.fillRect(-19, -15 + 4.5 * i, w, 1.6));
  } else {
    ctx.globalAlpha = .72;
    ctx.fillRect(-19, -24, 38, 8);
    for (let j = 0; j < 6; j++) for (let k = 0; k < 3; k++) {
      ctx.globalAlpha = k ? .13 : .28;
      ctx.fillRect(-19 + k * 13, -14 + j * 6.8, 11.7, 5);
    }
  }
  return canvas;
}

export function fanOffset(index: number, count: number) {
  return count === 1 ? 0 : count === 2 ? (index ? -1 : .45) : [0, -1, 1][index % 3];
}
