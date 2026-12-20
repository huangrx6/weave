import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Shuffle } from 'lucide-react';
import { projectArtwork, type ProjectCover } from '../spatial/project-covers';

const perPage = 12;
const pages = Math.ceil(projectArtwork.length / perPage);

export function ProjectCoverPicker({ value, onChange }: {
  value: ProjectCover;
  onChange: (cover: ProjectCover) => void;
}) {
  const [page, setPage] = useState(() => Math.floor(projectArtwork.indexOf(value) / perPage));
  const start = page * perPage;
  const choices = projectArtwork.slice(start, start + perPage);
  function shuffle() {
    const offset = 1 + Math.floor(Math.random() * (projectArtwork.length - 1));
    const index = (projectArtwork.indexOf(value) + offset) % projectArtwork.length;
    onChange(projectArtwork[index]);
    setPage(Math.floor(index / perPage));
  }

  return <section className="cover-picker" aria-label="项目配图">
    <div className="cover-picker-bar">
      <h3>项目配图</h3>
      <span aria-live="polite">{value.label}</span>
      <button type="button" className="cover-shuffle" onClick={shuffle}><Shuffle />随机</button>
      <button type="button" aria-label="上一组配图" onClick={() => setPage((page + pages - 1) % pages)}><ChevronLeft /></button>
      <span aria-live="polite">{page + 1} / {pages}</span>
      <button type="button" aria-label="下一组配图" onClick={() => setPage((page + 1) % pages)}><ChevronRight /></button>
    </div>
    <div className="cover-picker-content">
      <div className="project-cover" aria-label="配图预览">
        <img src={value.src} draggable={false} alt={value.label} />
      </div>
      <div className="cover-picker-grid" role="group" aria-label="选择配图"
        onKeyDown={event => {
          const grid = event.currentTarget;
          const buttons = [...grid.querySelectorAll('button')];
          const current = buttons.indexOf(event.target as HTMLButtonElement);
          const cols = buttons.filter(btn => btn.offsetTop === buttons[0].offsetTop).length;
          const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[event.key];
          if (!step || current < 0) return;
          event.preventDefault();
          const next = (start + current + step + projectArtwork.length) % projectArtwork.length;
          setPage(Math.floor(next / perPage));
          onChange(projectArtwork[next]);
          requestAnimationFrame(() => grid.querySelectorAll('button')[next % perPage]?.focus());
        }}>
        {choices.map((art, index) => <button type="button" key={art.id} title={art.label}
          tabIndex={art === value || (index === 0 && !choices.includes(value)) ? 0 : -1}
          aria-pressed={art === value} aria-label={art.label} onClick={() => onChange(art)}>
          <img src={art.src} alt="" draggable={false} />
          {art === value && <Check aria-hidden="true" />}
        </button>)}
      </div>
    </div>
  </section>;
}
