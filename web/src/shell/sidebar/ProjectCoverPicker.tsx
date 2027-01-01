import { useState } from 'react';
import { Check, ImageOff, Shuffle } from 'lucide-react';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { projectArtwork, projectCoverGroups, type ProjectCover } from '../spatial/project-covers';

export function ProjectCoverPicker({ value, onChange }: {
  value?: ProjectCover;
  onChange: (cover?: ProjectCover) => void;
}) {
  const [{ group, theme }, browse] = useState({ group: value?.group ?? 0, theme: value?.theme ?? 0 });
  const { themes } = projectCoverGroups[group];
  const { choices, title } = themes[theme];

  function select(cover: ProjectCover) {
    browse({ group: cover.group, theme: cover.theme });
    onChange(cover);
  }

  function shuffle() {
    const pool = choices.filter(art => art !== value);
    if (pool.length) onChange(pool[Math.floor(Math.random() * pool.length)]);
  }

  return <section className="cover-picker" aria-label="项目配图">
    <ChoiceGroup className="settings-segments cover-picker-styles" role="radiogroup" aria-label="配图风格">
      {projectCoverGroups.map((style, index) => <button type="button" key={style.name}
        role="radio" aria-checked={group === index} onClick={() => {
          if (group !== index) browse({ group: index, theme: value?.group === index ? value.theme : 0 });
        }}>
        <img src={style.themes[0].choices[0].src} alt="" draggable={false} />
        {style.name}
      </button>)}
    </ChoiceGroup>
    <div className="cover-picker-bar">
      <ChoiceGroup className="cover-picker-themes" role="radiogroup" aria-label="配图主题">
        {themes.map((item, index) => <button type="button" key={item.title}
          role="radio" aria-checked={theme === index} onClick={() => browse({ group, theme: index })}>
          {item.title}
        </button>)}
      </ChoiceGroup>
      <div className="cover-picker-actions dialog-row-actions">
        <button type="button" title={'在「' + title + '」中随机选择'} aria-label="随机" onClick={shuffle}>
          <Shuffle aria-hidden="true" /><span>随机</span>
        </button>
        <button type="button" title="移除配图" aria-label="移除配图" disabled={!value} onClick={() => onChange()}>
          <ImageOff aria-hidden="true" /><span>移除配图</span>
        </button>
      </div>
    </div>
    <div className="cover-picker-content">
      <div className="project-cover" aria-live="polite" aria-atomic="true">
        {value ? <>
          <img src={value.src} draggable={false} alt="" />
          <span className="cover-picker-caption">{value.label}</span>
        </> : <span>仅显示项目名称和进展</span>}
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
          const index = projectArtwork.indexOf(choices[current]);
          const next = projectArtwork[(index + step + projectArtwork.length) % projectArtwork.length];
          select(next);
          requestAnimationFrame(() => grid.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus());
        }}>
        {choices.map((art, index) => <button type="button" key={art.id} title={art.label}
          tabIndex={art === value || (index === 0 && (!value || !choices.includes(value))) ? 0 : -1}
          aria-pressed={art === value} aria-label={art.label} onClick={() => onChange(art)}>
          <img src={art.src} alt="" draggable={false} />
          {art === value && <Check aria-hidden="true" />}
        </button>)}
      </div>
    </div>
  </section>;
}
