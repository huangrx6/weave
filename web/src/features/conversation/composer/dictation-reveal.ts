import { localMotionEnabled, onMotionInterrupted } from '../../../shared/lib/motion';
import { editorRange } from './composer-editor-dom';

// Animate native glyphs in place. Only the glint lives outside the editor.
export function revealDictation(editor: HTMLElement, start: number, text: string) {
  if (!localMotionEnabled() || !CSS.highlights || matchMedia('(forced-colors: active)').matches) return;
  if (!text.trim()) return;
  let id = 0;
  let attempts = 0;
  const glint = document.createElement('span');
  const arrival = new Highlight();
  const pending = new Highlight();
  pending.priority = 1;
  const release = onMotionInterrupted(stop);
  function stop() {
    cancelAnimationFrame(id);
    release();
    glint.remove();
    if (CSS.highlights.get('dictation-arrival') === arrival) CSS.highlights.delete('dictation-arrival');
    if (CSS.highlights.get('dictation-pending') === pending) CSS.highlights.delete('dictation-pending');
    editor.removeEventListener('beforeinput', stop);
    editor.removeEventListener('keydown', stop);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('scroll', stop, true);
    window.removeEventListener('resize', stop);
  }
  function begin(now: number) {
    if (!editor.isConnected || !localMotionEnabled()) return stop();
    const bounds = editor.getBoundingClientRect();
    const range = editorRange(editor, start, start + text.length);
    // The inline listening bar can still be hiding the editor until React commits.
    if ((!bounds.width || range.toString() !== text) && ++attempts < 4) {
      id = requestAnimationFrame(begin);
      return;
    }
    if (!bounds.width || range.toString() !== text) return stop();
    const lines = Array.from(range.getClientRects()).filter(rect =>
      rect.width && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
    if (!lines.length) return stop();

    const stops = Array.from(new Intl.Segmenter().segment(text), part => part.index);
    const width = lines.reduce((sum, rect) => sum + rect.width, 0);
    const duration = Math.min(630, 290 + width * .86);
    glint.className = 'dictation-arrival';
    glint.setAttribute('aria-hidden', 'true');
    document.body.append(glint);
    arrival.add(range);
    const remaining = range.cloneRange();
    pending.add(remaining);
    CSS.highlights.set('dictation-arrival', arrival);
    CSS.highlights.set('dictation-pending', pending);
    let last = -1;
    const draw = (at: number) => {
      const t = (at - now) / duration;
      if (t >= 1 || !editor.isConnected || !localMotionEnabled()) return stop();
      const progress = 1 - (1 - t) ** 1.6;
      const index = Math.floor(progress * stops.length);
      if (index !== last) {
        const offset = start + stops[index];
        const point = editorRange(editor, offset, offset);
        remaining.setStart(point.startContainer, point.startOffset);
        last = index;
      }
      let x = width * progress;
      for (const line of lines) {
        if (x > line.width) {
          x -= line.width;
          continue;
        }
        const tail = Math.min(x, 52);
        glint.style.width = tail + 'px';
        glint.style.opacity = String(.85 * Math.sin(Math.PI * t));
        glint.style.transform = 'translate(' + (line.left + x - tail) + 'px,' + line.bottom + 'px)';
        break;
      }
      id = requestAnimationFrame(draw);
    };
    draw(now);
  }
  editor.addEventListener('beforeinput', stop);
  editor.addEventListener('keydown', stop);
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('scroll', stop, true);
  window.addEventListener('resize', stop);
  id = requestAnimationFrame(begin);
  return stop;
}
