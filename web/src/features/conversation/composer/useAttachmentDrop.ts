import { useLayoutEffect, useRef, type RefObject } from 'react';
import { localMotionEnabled, onMotionInterrupted } from '../../../shared/lib/motion';
import { fanOffset, paperCanvas, paperKind } from './attachment-paper';
import '../styles/attachment-drop.css';

const attachments = (host: HTMLElement) =>
  Array.from(host.querySelectorAll<HTMLElement>('.composer-attachments > .composer-attachment'));
const enabled = () => localMotionEnabled() && !matchMedia('(forced-colors: active)').matches;

// Keep the native drop target. Pin the paper fan to the rim, above Finder's
// pointer label, and keep it there while the selected files are being read.
function magneticEdge(host: HTMLElement, items: DataTransferItem[]) {
  const canvas = document.createElement('canvas');
  canvas.className = 'attachment-magnet';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const style = getComputedStyle(host);
  const { backgroundColor, color, borderTopColor } = style;
  const ink = style.getPropertyValue('--attachment-ink');
  const white = style.getPropertyValue('--paper-white');
  const shadow = style.getPropertyValue('--shadow-deep');
  const radius = Math.max(12, parseFloat(style.borderTopLeftRadius) || 0);
  const ratio = Math.min(2, devicePixelRatio);
  const count = Math.max(1, items.length);
  canvas.dataset.count = String(count);
  const kinds = Array.from({ length: Math.min(count, 3) }, (_, i) => paperKind(items[i]?.type || ''));
  if (items.some(item => /image|video/.test(item.type))) kinds[0] = 'photo';
  if (count >= 3) {
    kinds[1] = 'text';
    kinds[2] = 'sheet';
  }
  const papers = kinds.map(kind => paperCanvas(kind, style));
  const rim = 184;
  let x = 0, dest = 0, force = 0, height = 0, velocity = 0, width = 0;
  let frame = 0, last = 0, first = 0, tip = 0, top = 0, left = 0, tilt = 0;
  let released = false, disposed = false;
  const release = onMotionInterrupted(dispose);
  function dispose() {
    disposed = true;
    cancelAnimationFrame(frame);
    release();
    host.removeAttribute('data-file-hover');
    canvas.remove();
  }
  const paint = (now: number) => {
    if (!host.isConnected || !enabled()) return dispose();
    if (!first) first = now;
    const dt = Math.max(0, Math.min(2, (now - last) / 16.67));
    last = now;
    tilt += (Math.max(-.14, Math.min(.14, (dest - x) * .004)) - tilt) * .2 * dt;
    x += (dest - x) * (1 - Math.exp(-.32 * dt));
    velocity = (velocity + (force - height) * .16 * dt) * Math.exp(-.42 * dt);
    height += velocity * dt;
    const span = Math.min(85, width * .22);
    const light = ctx.createLinearGradient(x - span * 1.85, 0, x + span * 1.85, 0);
    light.addColorStop(0, borderTopColor);
    light.addColorStop(.5, color);
    light.addColorStop(1, borderTopColor);
    const silk = ctx.createLinearGradient(x - span * 1.7, 0, x + span * 1.7, 0);
    silk.addColorStop(0, 'transparent');
    silk.addColorStop(.5, color);
    silk.addColorStop(1, 'transparent');
    ctx.clearRect(0, 0, width, rim + 64);
    const start = Math.max(radius, x - span * 2.4);
    const end = Math.min(width - radius, x + span * 2.4);
    for (let j = 0; j < 10; j++) {
      const contour = new Path2D();
      for (let i = start; i <= end; i++) {
        const u = (i - x) / span;
        const e = Math.exp(-u * u) * Math.min(1, (i - start) / 22, (end - i) / 22);
        contour.lineTo(i, rim + .5 - e * (height - j * (1.35 + .35 * Math.sin(5 * u + now * .004))));
      }
      if (!j) {
        ctx.save();
        const fill = new Path2D(contour);
        fill.lineTo(end, rim + 2);
        fill.lineTo(start, rim + 2);
        ctx.globalAlpha = 1;
        ctx.fillStyle = backgroundColor;
        ctx.fill(fill);
        ctx.restore();
      }
      ctx.globalAlpha = j ? .32 - .03 * j : .92;
      ctx.strokeStyle = j ? silk : light;
      ctx.lineWidth = j ? .65 : 1.2;
      ctx.stroke(contour);
    }
    const appear = 1 - Math.pow(Math.max(0, 1 - Math.max(0, now - first) / 195), 3);
    const float = Math.sin(now * .0045) * (released ? 2.4 : 1.4);
    const y = rim - height - (released ? 10 : 16) + float;
    const scale = Math.min(1.05, width / 220) * (.68 + .32 * appear);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.globalAlpha = appear;
    for (let i = papers.length - 1; i >= 0; i--) {
      const side = fanOffset(i, count);
      ctx.save();
      ctx.translate(side * (15 + 9 * appear), side ? -6 : 5);
      ctx.rotate(side * .275 + tilt);
      ctx.shadowColor = shadow;
      ctx.shadowBlur = 13 * ratio;
      ctx.shadowOffsetY = 6 * ratio;
      ctx.drawImage(papers[i], -30, -37, 60, 74);
      ctx.restore();
    }
    if (count > 1) {
      ctx.beginPath();
      ctx.arc(37, -36, 11.5, 0, Math.PI * 2);
      ctx.fillStyle = white;
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.font = '600 12px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = ink;
      ctx.fillText(String(count), 37, -35, 18);
    }
    ctx.restore();
    tip = y - rim;
    frame = requestAnimationFrame(paint);
  };
  return {
    follow(rect: DOMRect, clientX: number, proximity: number) {
      if (disposed) return;
      if (width !== rect.width) {
        width = rect.width;
        canvas.width = Math.ceil(width * ratio);
        canvas.height = (rim + 64) * ratio;
        canvas.style.width = width + 'px';
        canvas.style.height = rim + 64 + 'px';
        ctx.scale(ratio, ratio);
      }
      left = rect.left;
      top = rect.top;
      canvas.style.left = left + 'px';
      canvas.style.top = top - rim + 'px';
      const inset = Math.min(width / 2, 73);
      dest = Math.max(inset, Math.min(width - inset, clientX - left));
      force = proximity * 27;
      if (!canvas.isConnected) {
        x = dest;
        host.setAttribute('data-file-hover', '');
        document.body.append(canvas);
        paint(performance.now());
      }
    },
    hold() { released = true; force = 17; velocity = -4; },
    origin() { return disposed ? undefined : { x: left + x, y: top + tip }; },
    dispose,
  };
}

function land(items: HTMLElement[], x: number, y: number) {
  const active: Animation[] = [];
  const stop = () => active.forEach(animation => animation.cancel());
  const cleanup = onMotionInterrupted(stop);
  document.addEventListener('scroll', stop, true);
  window.addEventListener('resize', stop);
  document.addEventListener('pointerdown', stop, true);
  const done = items.map((node, i) => {
    const bounds = node.getBoundingClientRect();
    const rail = node.parentElement!.getBoundingClientRect();
    if (!bounds.height || bounds.left < rail.left - 1 || bounds.right > rail.right + 1) return;
    const image = node.classList.contains('is-image');
    const sheet = paperCanvas(image ? 'photo' : paperKind(node.title || node.innerText), getComputedStyle(node));
    sheet.className = 'attachment-arriving';
    sheet.setAttribute('aria-hidden', 'true');
    const side = fanOffset(i, items.length);
    const startX = x + side * 24, startY = y + (side ? -6 : 5);
    const dx = startX - bounds.left - (image ? bounds.width / 2 : 24);
    const dy = startY - bounds.top - bounds.height / 2;
    sheet.style.left = startX - 30 + 'px';
    sheet.style.top = startY - 37 + 'px';
    document.body.append(sheet);
    const delay = Math.min(i, 5) * 92;
    const flight = sheet.animate([
      { transform: 'rotate(' + (side * 16) + 'deg)', opacity: 1 },
      { transform: 'translate(' + (-dx * .58) + 'px,' + (-dy * .58 - 24) + 'px) rotate(' + (side * 7) + 'deg) scale(.8)', offset: .32 },
      { transform: 'translate(' + (-dx) + 'px,' + (3 - dy) + 'px) scale(.48)', opacity: 1, offset: .79 },
      { transform: 'translate(' + (-dx) + 'px,' + (-dy) + 'px) scale(.4)', opacity: 0 },
    ], { duration: 465, delay, fill: 'backwards', easing: 'cubic-bezier(.27,.64,.36,1)' });
    const reveal = node.animate([
      { opacity: 0, clipPath: 'inset(0 86% 0 0 round 10px)', transform: 'translateY(-4px)' },
      { opacity: 1, clipPath: 'inset(0 0 0 0 round 10px)', transform: 'translateY(1px)', offset: .82 },
      { opacity: 1, clipPath: 'inset(0 0 0 0 round 10px)', transform: 'none' },
    ], { duration: 310, delay: delay + 188, fill: 'backwards', easing: 'cubic-bezier(.22,.7,.32,1)' });
    active.push(flight, reveal);
    const finish = () => sheet.remove();
    return Promise.all([flight.finished.then(finish, finish), reveal.finished.catch(() => {})]);
  });
  void Promise.all(done).then(() => {
    cleanup();
    document.removeEventListener('scroll', stop, true);
    window.removeEventListener('resize', stop);
    document.removeEventListener('pointerdown', stop, true);
  });
  return stop;
}

type Edge = ReturnType<typeof magneticEdge>;

export function useAttachmentDrop(ref: RefObject<HTMLElement | null>, scope: string, blocked: boolean) {
  const edge = useRef<Edge>();
  const pending = useRef<{ before: Set<HTMLElement>; x: number; y: number; fan: Edge }>();
  const stop = useRef<() => void>();
  useLayoutEffect(() => {
    if (blocked) return;
    const leave = () => { edge.current?.dispose(); edge.current = undefined; };
    const outside = (event: DragEvent) => { if (!event.relatedTarget) leave(); };
    const over = (event: DragEvent) => {
      const host = ref.current;
      if (!host || !event.dataTransfer?.types.includes('Files') || !enabled() || host.dataset.dictating) return leave();
      const r = host.getBoundingClientRect();
      const distance = r.top - event.clientY;
      if (!r.width || distance > 108 || event.clientY > r.bottom || event.clientX < r.left || event.clientX > r.right) return leave();
      if (!edge.current?.origin()) {
        edge.current = magneticEdge(host, Array.from(event.dataTransfer.items).filter(item => item.kind === 'file'));
      }
      const proximity = distance > 0 ? 1 - distance / 108 : Math.max(.42, 1 + distance / 105);
      edge.current?.follow(r, event.clientX, proximity);
    };
    window.addEventListener('dragover', over, true);
    window.addEventListener('drop', leave);
    window.addEventListener('dragleave', outside, true);
    window.addEventListener('dragend', leave, true);
    window.addEventListener('blur', leave);
    return () => {
      leave();
      window.removeEventListener('dragover', over, true);
      window.removeEventListener('drop', leave);
      window.removeEventListener('dragleave', outside, true);
      window.removeEventListener('dragend', leave, true);
      window.removeEventListener('blur', leave);
    };
  }, [ref, scope, blocked]);
  useLayoutEffect(() => () => {
    pending.current?.fan?.dispose();
    pending.current = undefined;
    stop.current?.();
  }, [scope]);
  useLayoutEffect(() => {
    const batch = pending.current;
    if (!batch || !ref.current) return;
    const added = attachments(ref.current).filter(node => !batch.before.has(node));
    if (!added.length) return;
    pending.current = undefined;
    const origin = batch.fan ? batch.fan.origin() : batch;
    batch.fan?.dispose();
    if (!enabled() || !origin) return;
    stop.current?.();
    stop.current = land(added, origin.x, origin.y);
  });
  return (event: { clientX: number; clientY: number }, importFiles: () => Promise<void>) => {
    const host = ref.current;
    if (blocked || !host || !enabled()) return void importFiles();
    const fan = edge.current;
    edge.current = undefined;
    fan?.hold();
    pending.current?.fan?.dispose();
    const batch = { before: new Set(attachments(host)), x: event.clientX, y: event.clientY, fan };
    pending.current = batch;
    void importFiles().finally(() => {
      // Allow the renderer to commit the imported items before clearing a failed batch.
      requestAnimationFrame(() => {
        if (pending.current === batch) {
          batch.fan?.dispose();
          pending.current = undefined;
        }
      });
    });
  };
}
