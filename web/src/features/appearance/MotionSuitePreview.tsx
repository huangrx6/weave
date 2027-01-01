import { useState } from 'react';
import { Play } from 'lucide-react';
import { CompanionLoadingGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { MotionScene } from '../../shared/ui/motion/MotionScene';
import { motionRank, type Companion, type SceneAction } from '../../shared/ui/motion/suites';
import { useToast } from '../../shared/ui/Toast';
import type { ConcreteThinkingLevel, ThinkingLevel } from '../../types/model-types';
import { ThinkingIntensitySlider } from '../models/ThinkingIntensitySlider';
import { SegmentedOptions } from './appearance-controls';

const previewViews = [
  { value: 'slider', label: '思考滑块' },
  { value: 'actor', label: '角色动作' },
] as const;

const actions = [
  { id: 'blink', label: '眨眨眼' },
  { id: 'run', label: '跑一圈' },
  { id: 'cast', label: '出招' },
  { id: 'sleep', label: '打个盹' },
] as const;

function CharacterPreview({ suite, rank, reduced }: { suite: Companion; rank: number; reduced: boolean }) {
  const [playback, setPlayback] = useState<{ action?: SceneAction; replay: number }>({ replay: 0 });
  const greeting = { sakura: '眨眨眼', pikachu: '抖耳朵', gojo: '拨眼罩' }[suite];
  return <>
    <div className="appearance-suite-actor">
      <MotionScene variant="actor" suite={suite} rank={rank} reduced={reduced} {...playback} />
    </div>
    {!reduced && <div className="appearance-suite-actions" role="group" aria-label="试播角色动作">
      {actions.map(({ id, label }) => (
        <button key={id} type="button" className="settings-outline appearance-compact-btn"
          onClick={() => setPlayback(prev => ({ action: id, replay: prev.replay + 1 }))}>
          {id === 'blink' ? greeting : label}
        </button>
      ))}
    </div>}
  </>;
}

/** 试用档位和输入内容只在设置页生效。 */
export function MotionSuitePreview({ suite, reduced, levels }: {
  suite: Companion;
  reduced: boolean;
  levels: ThinkingLevel[];
}) {
  const toast = useToast();
  const [view, setView] = useState<typeof previewViews[number]['value']>('slider');
  const [level, setLevel] = useState<ConcreteThinkingLevel>('max');
  const [typing, setTyping] = useState(0);
  const [focused, setFocused] = useState(false);
  const rank = motionRank(level);
  return <div className="appearance-suite-preview">
    <div className="appearance-suite-tools">
      <SegmentedOptions label="套装预览" value={view} options={previewViews} onChange={setView} />
      <div className="appearance-suite-feedback">
        <small><CompanionLoadingGlyph suite={suite} reduced={reduced} status />加载预览</small>
        <button type="button" className="settings-outline appearance-compact-btn"
          onClick={() => toast.celebrate('确认成功 · 动效预览')}>
          <Play size={12} aria-hidden="true" />试播提示
        </button>
      </div>
    </div>
    {view === 'slider' ? (
      <div className="general-thinking-live-preview" aria-label="思考滑块交互预览">
        <ThinkingIntensitySlider title="思考强度" levels={levels} value={level} effectiveLevel={level}
          defaultLevel="medium" suiteOverride={suite}
          onSelect={next => { if (next !== 'default') setLevel(next); }} />
      </div>
    ) : <CharacterPreview key={suite} suite={suite} rank={rank} reduced={reduced} />}
    <div className="appearance-atmosphere-preview">
      <input aria-label="试用输入框氛围" autoComplete="off" placeholder="试试打字，这里的内容不会发送或保存"
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={event => setTyping(event.currentTarget.value.length)} />
      <div className="appearance-suite-corner">
        <MotionScene suite={suite} variant="corner" rank={rank} reduced={reduced} focused={focused} typing={typing} />
      </div>
    </div>
  </div>;
}
