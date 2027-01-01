import type { MotionSuite } from '../../lib/preferences';

export type Companion = Exclude<MotionSuite, 'custom'>;
export type SceneVariant = 'portrait' | 'actor' | 'corner' | 'rail' | 'loading' | 'success';
export type SceneAction = 'blink' | 'run' | 'cast' | 'sleep';

export interface SceneProps {
  suite: Companion;
  variant: SceneVariant;
  rank?: number;
  /** Physical location and ticks belong to the current model, independent of the illustration tier. */
  position?: number;
  stops?: readonly number[];
  dragging?: boolean;
  action?: SceneAction;
  replay?: number;
  reduced?: boolean;
  typing?: number;
  focused?: boolean;
  busy?: boolean;
  /** The selected turn is emitting visible text. No answer content enters the scene. */
  streaming?: boolean;
  className?: string;
}

const titles = {
  sakura: ['花间小憩', '纸鹤传书', '折扇春庭', '朱月鹤舞', '千羽樱吹雪'],
  pikachu: ['午后小憩', '电击', '电球', '电光一闪', '十万伏特'],
  gojo: ['小憩', '无下限', '术式顺转「苍」', '术式反转「赫」', '虚式「茈」'],
};

export function skillTitle(suite: MotionSuite, rank: number) {
  return suite === 'custom' ? '' : (titles[suite][rank] ?? '');
}

// Presentation only. Never infer an actual model setting from the animation.
export function motionRank(level?: string | null): number {
  switch (level) {
    case 'off':
      return 0;
    case 'minimal':
    case 'low':
      return 1;
    case 'high':
      return 3;
    case 'max':
    case 'xhigh':
      return 4;
    default:
      return 2;
  }
}
