import { type CSSProperties, useId, useState } from 'react';
import { Check, Dices, RotateCcw } from 'lucide-react';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { avatarEntries, avatarId, avatars, DEFAULT_AVATAR } from './role-avatars';
import { colors, defaultPorcelain, eyes, materials, parsePorcelain, porcelainId, shapes, type Porcelain, type Shape } from './porcelain-avatars';
import { ExpressionSample, MaterialSample, PorcelainAvatar, ShapeSample } from './PorcelainAvatar';
import { SubagentAvatar } from './SubagentAvatar';
import './styles/agent-avatar-grid.css';

const modes = [{ value: 'porcelain', label: '钧瓷' }, { value: 'portrait', label: '人物' }] as const;
const basic = new Set<Shape>(['pebble', 'arch', 'square', 'cloud', 'drop', 'hex', 'diamond', 'ears', 'capsule', 'bud', 'shield', 'orb']);
const shapeKeys = Object.keys(shapes) as Shape[];
const shapeRows = [
  { title: '基础轮廓', choices: shapeKeys.filter(id => basic.has(id)) },
  { title: '趣味轮廓', choices: shapeKeys.filter(id => !basic.has(id)) },
];
const controls = [
  { key: 'eyes', label: '表情', choices: eyes },
  { key: 'color', label: '颜色', choices: colors },
  { key: 'material', label: '材质', choices: materials },
] as const;

function pick<T>(items: readonly T[]) {
  return items[Math.floor(Math.random() * items.length)];
}

function randomFace(): Porcelain {
  const shape = pick(shapeKeys);
  const color = pick(Object.keys(colors) as Porcelain['color'][]);
  // Keep more exaggerated expressions available for deliberate choices.
  const expressions = basic.has(shape) ? ['focus', 'smile', 'round', 'crescent'] as const
    : ['smile', 'wink', 'round', 'sparkle', 'heart'] as const;
  return { shape, color, eyes: pick(expressions), material: pick(Object.keys(materials) as Porcelain['material'][]) };
}

export function AgentAvatarGrid({ value, roleName, label, onChange, onConfirm, externalPreview }: {
  value: string;
  roleName: string;
  label: string;
  onChange: (id: string) => void;
  onConfirm?: () => void;
  externalPreview?: boolean;
}) {
  const name = useId();
  const current = avatarId(value);
  const portrait = Object.hasOwn(avatars, current);
  const face = parsePorcelain(current) ?? defaultPorcelain(roleName);
  const controlsLabel = {
    eyes: eyes[face.eyes], color: colors[face.color],
  };
  const [previous, setPrevious] = useState<string>();
  function switchMode() {
    setPrevious(current);
    onChange(previous ?? (portrait ? DEFAULT_AVATAR : avatarEntries[0][0]));
  }
  function changeFace(next: Porcelain) {
    onChange(porcelainId(next));
  }
  return <div className="agent-avatar-picker" role="group" aria-label={label}>
    <div className="agent-avatar-tools">
      <SegmentedControl label="头像类型" options={modes} value={portrait ? 'portrait' : 'porcelain'} onChange={switchMode} />
      <div>
        {!portrait && <button type="button" className="icon-button" aria-label="随机搭配" title="随机搭配"
          onClick={() => changeFace(randomFace())}>
          <Dices />
        </button>}
        <button type="button" className="text-button" disabled={current === DEFAULT_AVATAR}
          onClick={() => {
            if (portrait) setPrevious(current);
            onChange(DEFAULT_AVATAR);
          }}><RotateCcw />恢复默认</button>
        {onConfirm && <button type="button" className="text-button" onClick={onConfirm}>完成</button>}
      </div>
    </div>
    {portrait ? <div className="agent-avatar-grid" role="radiogroup" aria-label="人物头像">
      {avatarEntries.map(([id, title]) => (
        <label key={id} title={title}>
          <input type="radio" name={name} aria-label={title} checked={id === current}
            onChange={() => onChange(id)}
            onClick={event => {
              if (event.detail > 0) onConfirm?.();
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onChange(id);
                onConfirm?.();
              }
            }} />
          <SubagentAvatar id={id} />
          {id === current && <Check aria-hidden="true" />}
        </label>
      ))}
    </div> : <div className="agent-face-editor" data-inline={!externalPreview || undefined}>
      {!externalPreview && <button type="button" className="agent-face-preview" aria-label="逗一逗头像" title="逗一逗">
        <PorcelainAvatar {...face} playful />
      </button>}
      <div className="agent-face-options">
        <div className="agent-face-shapes" role="radiogroup" aria-label="轮廓">
          {shapeRows.map(({ title, choices }) => <div className="agent-face-row" key={title} data-part="shape">
            <span>{title}{choices.includes(face.shape) && <small>{shapes[face.shape]}</small>}</span>
            <div className="agent-avatar-grid" style={{ '--shape-count': choices.length } as CSSProperties}>
              {choices.map(shape => <label key={shape} title={shapes[shape]}>
                <input type="radio" name={name + 'shape'} aria-label={shapes[shape]} checked={face.shape === shape}
                  onChange={() => changeFace({ ...face, shape })} />
                <ShapeSample shape={shape} />
              </label>)}
            </div>
          </div>)}
        </div>
        {controls.map(({ key, label, choices }) => <div key={key} className="agent-face-row" data-part={key}>
          <span>{label}{key !== 'material' && <small>{controlsLabel[key]}</small>}</span>
          <div className="agent-avatar-grid" role="radiogroup" aria-label={label}>
            {Object.entries(choices).map(([id, title]) => {
              const next = { ...face, [key]: id };
              return <label key={id} title={key === 'material' ? undefined : title}>
                <input type="radio" name={name + key} aria-label={title} checked={face[key] === id}
                  onChange={() => changeFace(next)} />
                {key === 'eyes' && <ExpressionSample eyes={next.eyes} />}
                {key === 'material' && <>
                  <MaterialSample material={next.material} color={face.color} />
                  {title}
                </>}
                {key === 'color' && <span className="agent-face-swatch" style={{ background: `var(--porcelain-${id})` }} />}
              </label>;
            })}
          </div>
        </div>)}
      </div>
    </div>}
  </div>;
}
