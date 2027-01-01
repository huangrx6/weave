import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { MotionScene, useMotionSuite } from '../../shared/ui/motion/MotionScene';
import { motionRank, skillTitle } from '../../shared/ui/motion/suites';
import {
  THINKING_SLIDER_STYLES,
  type MotionSuite,
  type ThinkingSliderStyle,
} from '../../shared/lib/preferences';
import {
  thinkingLabels,
  type ConcreteThinkingLevel,
  type ThinkingLevel,
} from '../../types/model-types';
import {
  createEffectPhysicsState,
  createGrainPattern,
  readThinkingEffectRamp,
  renderThinkingEffectFrame,
  stepEffectPhysics,
  type AnimatedThinkingStyle,
  type ThinkingEffectVisualTier,
} from './thinking-slider-effects';
import { motionGrabOffset, motionStops, seekMotionRail } from './thinking-motion-rail';
import './styles/thinking-slider.css';

export type ThinkingVisualTier = ThinkingEffectVisualTier;

const TIER_DESCRIPTIONS: Record<ConcreteThinkingLevel, string> = {
  off: '关闭深度思考，最快直出',
  minimal: '极简校验，轻量快速响应',
  low: '适度推演，兼顾速度与准确',
  medium: '均衡思考，适合日常复杂任务',
  high: '深度链式推理，处理疑难与架构',
  xhigh: '超深度推演，极限推理预算',
  max: '极致全速思考，拉满推理深度',
};

const VALID_STYLES = new Set<string>(THINKING_SLIDER_STYLES.map((item) => item.id));

export function resolveThinkingVisualTier(level: ConcreteThinkingLevel | ThinkingLevel): ThinkingVisualTier {
  if (level === 'max' || level === 'xhigh') return 'max';
  if (level === 'high') return 'high';
  if (level === 'medium') return 'medium';
  if (level === 'low') return 'low';
  if (level === 'minimal') return 'minimal';
  return 'off';
}

function readThinkingStyle(): ThinkingSliderStyle {
  const style = document.documentElement.dataset.thinkingStyle;
  return style && VALID_STYLES.has(style) ? style as ThinkingSliderStyle : 'none';
}

function useThinkingStyle(override?: ThinkingSliderStyle) {
  const [style, setStyle] = useState(readThinkingStyle);
  useEffect(() => {
    if (override) return;
    const sync = () => setStyle(readThinkingStyle());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributeFilter: ['data-thinking-style'] });
    return () => observer.disconnect();
  }, [override]);
  return override ?? style;
}

/** 计算每个离散档位在光带舞台上的归一化前缘位置（右侧留白确保 Max 也能展示完整前沿光效）。 */
function computeStopPositions(levels: ConcreteThinkingLevel[]): number[] {
  const count = levels.length;
  if (count === 0) return [];
  if (count === 1) return levels[0] === 'off' ? [0] : [0.88];

  const startsWithOff = levels[0] === 'off';
  const minActive = startsWithOff ? 0.22 : 0.20;
  const maxActive = 0.90;

  return levels.map((lvl, idx) => {
    if (lvl === 'off') return 0;
    if (startsWithOff) {
      const activeCount = count - 1;
      if (activeCount <= 1) return maxActive;
      return minActive + ((idx - 1) / (activeCount - 1)) * (maxActive - minActive);
    }
    return minActive + (idx / (count - 1)) * (maxActive - minActive);
  });
}

/** 通用 Canvas 光效渲染舞台（供主滑块与设置页缩略图复用）。 */
function ThinkingEffectCanvas({
  style,
  targetFill,
  tier,
  dragging = false,
  hoverRatio = null,
  animate = true,
  className = 'thinking-bands-canvas',
}: {
  style: AnimatedThinkingStyle;
  targetFill: number;
  tier: ThinkingVisualTier;
  dragging?: boolean;
  hoverRatio?: number | null;
  animate?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const styleRef = useRef(style);
  const targetFillRef = useRef(targetFill);
  const tierRef = useRef(tier);
  const draggingRef = useRef(dragging);
  const hoverRatioRef = useRef<number | null>(hoverRatio);
  const animateRef = useRef(animate);
  const physicsRef = useRef(createEffectPhysicsState(targetFill));
  const wakeRef = useRef<(() => void) | null>(null);
  const refreshRampRef = useRef<(() => void) | null>(null);

  styleRef.current = style;
  targetFillRef.current = targetFill;
  tierRef.current = tier;
  draggingRef.current = dragging;
  hoverRatioRef.current = hoverRatio;
  animateRef.current = animate;

  useEffect(() => {
    refreshRampRef.current?.();
    wakeRef.current?.();
  }, [style, targetFill, tier, dragging, hoverRatio, animate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ramp = readThinkingEffectRamp(canvas);
    let grainPattern = createGrainPattern(ctx, ramp.dark);
    let rafId = 0;
    let stopped = false;
    let lastMs = performance.now();

    const scheduleFrame = () => {
      if (stopped || rafId !== 0) return;
      rafId = window.requestAnimationFrame(renderFrame);
    };
    wakeRef.current = scheduleFrame;
    refreshRampRef.current = () => {
      ramp = readThinkingEffectRamp(canvas);
      grainPattern = createGrainPattern(ctx, ramp.dark);
    };

    const themeObserver = new MutationObserver(records => {
      if (records.some(record => record.attributeName === 'data-theme')) refreshRampRef.current?.();
      scheduleFrame();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-reduced-motion'],
    });
    motionPreference.addEventListener('change', scheduleFrame);

    const renderFrame = (nowMs: number) => {
      rafId = 0;
      if (stopped) return;

      const dt = Math.min(0.05, Math.max(0.004, (nowMs - lastMs) * 0.001));
      lastMs = nowMs;

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const staticMode = !animateRef.current || motionPreference.matches
        || document.documentElement.dataset.reducedMotion === 'true';
      const anyMoving = stepEffectPhysics(
        physicsRef.current,
        targetFillRef.current,
        dt,
        draggingRef.current,
        staticMode,
      );

      renderThinkingEffectFrame({
        ctx,
        width,
        height,
        timeSec: staticMode ? 1.85 : nowMs * 0.001,
        style: styleRef.current,
        tier: tierRef.current,
        ramp,
        state: physicsRef.current,
        grainPattern,
        hoverRatio: hoverRatioRef.current,
        dragging: draggingRef.current,
        reducedMotion: staticMode,
      });

      if (!staticMode && (tierRef.current !== 'off' || anyMoving)) {
        scheduleFrame();
      }
    };

    scheduleFrame();
    return () => {
      stopped = true;
      wakeRef.current = null;
      refreshRampRef.current = null;
      themeObserver.disconnect();
      motionPreference.removeEventListener('change', scheduleFrame);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

/** 供设置页样式选择器使用的单卡缩略预览：默认静态零开销，选中或悬停时平滑播放动效。 */
export function ThinkingStyleSwatch({
  style,
  active,
}: {
  style: ThinkingSliderStyle;
  active: boolean;
}) {
  const [hovered, setHovered] = useState(false);

  if (style === 'none') {
    return (
      <span className="thinking-style-swatch thinking-style-swatch--none" aria-hidden="true">
        <span className="thinking-style-swatch-bar">
          <span className="thinking-style-swatch-fill" />
        </span>
      </span>
    );
  }

  return (
    <span
      className="thinking-style-swatch"
      aria-hidden="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <ThinkingEffectCanvas
        style={style}
        targetFill={0.62}
        tier="high"
        animate={active || hovered}
      />
    </span>
  );
}

export function ThinkingIntensitySlider({
  title,
  modelRef,
  levels,
  value,
  effectiveLevel,
  defaultLevel,
  implicitDefault = false,
  disabled = false,
  saving = false,
  styleOverride,
  suiteOverride,
  onSelect,
}: {
  title: string;
  modelRef?: string;
  levels: ThinkingLevel[];
  value: ThinkingLevel;
  effectiveLevel: ConcreteThinkingLevel;
  defaultLevel: ConcreteThinkingLevel;
  implicitDefault?: boolean;
  disabled?: boolean;
  saving?: boolean;
  styleOverride?: ThinkingSliderStyle;
  suiteOverride?: MotionSuite;
  onSelect: (level: ThinkingLevel) => void;
}) {
  const sliderStyle = useThinkingStyle(styleOverride);
  const activeSuite = useMotionSuite();
  const suite = suiteOverride ?? activeSuite;
  const illustrated = suite !== 'custom';
  const hasDefaultOption = levels.includes('default');
  const concreteLevels = useMemo(
    () => levels.filter((level): level is ConcreteThinkingLevel => level !== 'default'),
    [levels],
  );
  const stopPositions = useMemo(
    () => illustrated ? motionStops(concreteLevels) : computeStopPositions(concreteLevels),
    [concreteLevels, illustrated],
  );

  const propConcrete: ConcreteThinkingLevel = value === 'default'
    ? (concreteLevels.includes(effectiveLevel) ? effectiveLevel : concreteLevels[0] ?? 'off')
    : (concreteLevels.includes(value) ? value : concreteLevels[0] ?? 'off');

  const [dragLevel, setDragLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [pendingTarget, setPendingTarget] = useState<ThinkingLevel | null>(null);
  const [replay, setReplay] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const grabOffset = useRef(0);
  const activePointerId = useRef<number | null>(null);
  const latestDragLevelRef = useRef<ConcreteThinkingLevel | null>(null);

  // Keep the rail's canvas and physics alive across model changes, but never
  // commit the previous model's drag or optimistic choice to the next one.
  useLayoutEffect(() => {
    if (modelRef === undefined) return;
    const pointer = activePointerId.current;
    const stage = stageRef.current;
    activePointerId.current = null;
    latestDragLevelRef.current = null;
    if (pointer !== null && stage?.hasPointerCapture(pointer)) stage.releasePointerCapture(pointer);
    setDragging(false);
    setDragLevel(null);
    setHoverRatio(null);
    setPendingTarget(null);
  }, [modelRef]);

  useEffect(() => {
    if (pendingTarget !== null && value === pendingTarget) {
      setPendingTarget(null);
    }
  }, [value, pendingTarget]);

  useEffect(() => {
    if (pendingTarget === null) return;
    const timer = window.setTimeout(() => setPendingTarget(null), 1_500);
    return () => window.clearTimeout(timer);
  }, [pendingTarget]);

  const effectivePendingConcrete: ConcreteThinkingLevel | null = pendingTarget === null
    ? null
    : pendingTarget === 'default'
      ? (concreteLevels.includes(defaultLevel) ? defaultLevel : propConcrete)
      : (concreteLevels.includes(pendingTarget) ? pendingTarget : propConcrete);

  const displayedLevel = dragLevel ?? effectivePendingConcrete ?? propConcrete;
  const activeIndex = Math.max(0, concreteLevels.indexOf(displayedLevel));
  const targetFill = stopPositions[activeIndex] ?? 0;
  const plainRatio = concreteLevels.length > 1
    ? activeIndex / (concreteLevels.length - 1)
    : (displayedLevel === 'off' ? 0 : 1);
  const tier = resolveThinkingVisualTier(displayedLevel);
  const effectiveValue = pendingTarget ?? value;
  const isFollowingDefault = effectiveValue === 'default' && dragLevel === null;
  const automatic = implicitDefault && isFollowingDefault;
  const levelName = automatic ? '自动' : thinkingLabels[displayedLevel];
  const description = automatic ? '由引擎自动决定，选择档位可手动指定。' : TIER_DESCRIPTIONS[displayedLevel];
  const isPlainMode = !illustrated && sliderStyle === 'none';
  const rank = automatic ? 0 : motionRank(displayedLevel);
  const skill = illustrated && !automatic ? skillTitle(suite, rank) : '';
  const position = automatic ? 0 : targetFill;

  const resolveFromClientX = useCallback((clientX: number, initial = false): { level: ConcreteThinkingLevel; ratio: number } => {
    const stage = stageRef.current;
    if (!stage || concreteLevels.length === 0) return { level: propConcrete, ratio: targetFill };
    const rect = stage.getBoundingClientRect();
    const rawRatio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));

    if (illustrated) {
      if (initial) grabOffset.current = motionGrabOffset(rawRatio, position);
      const { index, ratio } = seekMotionRail(rawRatio, stopPositions, grabOffset.current);
      return { level: concreteLevels[index], ratio };
    }

    if (isPlainMode) {
      const idx = Math.round(rawRatio * (concreteLevels.length - 1));
      return { level: concreteLevels[Math.max(0, Math.min(concreteLevels.length - 1, idx))], ratio: rawRatio };
    }

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < stopPositions.length; i += 1) {
      const dist = Math.abs(rawRatio - stopPositions[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return { level: concreteLevels[bestIdx], ratio: rawRatio };
  }, [concreteLevels, illustrated, isPlainMode, position, propConcrete, stopPositions, targetFill]);

  function commitSelection(next: ThinkingLevel) {
    if (disabled) return;
    if (effectiveValue === next && pendingTarget === null) return;
    setPendingTarget(next);
    onSelect(next);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || activePointerId.current !== null) return;
    event.preventDefault();
    event.stopPropagation();
    activePointerId.current = event.pointerId;
    if (illustrated) event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const { level, ratio } = resolveFromClientX(event.clientX, true);
    latestDragLevelRef.current = level;
    setDragLevel(level);
    setHoverRatio(ratio);
    setDragging(true);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (illustrated && activePointerId.current !== event.pointerId) return;
    const { level, ratio } = resolveFromClientX(event.clientX);
    if (activePointerId.current === event.pointerId) {
      setHoverRatio(ratio);
      if (level !== latestDragLevelRef.current) {
        latestDragLevelRef.current = level;
        setDragLevel(level);
      }
    } else if (!disabled) {
      setHoverRatio(ratio);
    }
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>, shouldCommit: boolean) {
    if (activePointerId.current !== event.pointerId) return;
    activePointerId.current = null;
    const picked = latestDragLevelRef.current;
    latestDragLevelRef.current = null;
    setDragging(false);
    if (shouldCommit && !disabled && picked && concreteLevels.includes(picked)) {
      setPendingTarget(picked);
      setDragLevel(null);
      if (value !== picked) onSelect(picked);
    } else {
      setDragLevel(null);
    }
  }

  function handleSliderKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || dragging || concreteLevels.length <= 1) return;
    let nextIndex = activeIndex;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      nextIndex = automatic ? 0 : Math.min(concreteLevels.length - 1, activeIndex + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      nextIndex = Math.max(0, activeIndex - 1);
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = concreteLevels.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const picked = concreteLevels[nextIndex];
    if (picked) commitSelection(picked);
  }

  if (concreteLevels.length === 0) return null;

  const hint = [
    illustrated ? '拖动时预览，松开后选择档位。' : '拖动或点击切换思考强度。',
    illustrated && motionRank(concreteLevels.at(-1)) === 4 ? '在最右端按住半秒可蓄力，松开后释放。' : '',
    implicitDefault ? '选择默认时由引擎决定。' : hasDefaultOption ? `默认跟随模型配置（${thinkingLabels[defaultLevel]}）。` : '',
    illustrated ? '' : '可在「设置 · 外观」中自定义滑块样式。',
  ].join('');

  return (
    <div
      className={`thinking-effort${isPlainMode ? ' is-plain' : ''}${dragging ? ' is-dragging' : ''}${disabled ? ' is-disabled' : ''}${saving ? ' is-syncing' : ''}`}
      data-tier={tier}
      data-slider-style={sliderStyle}
      data-motion-suite={illustrated ? suite : undefined}
    >
      <div className="thinking-effort-head">
        <div className="thinking-effort-heading">
          <span className="thinking-effort-label">{title}</span>
          <strong className="thinking-effort-value" data-tier={tier}>
            {levelName}
          </strong>
        </div>
        <div className="thinking-effort-tools">
          {hasDefaultOption && (
            <button
              type="button"
              className={`thinking-default-chip${isFollowingDefault ? ' is-active' : ''}`}
              aria-pressed={isFollowingDefault}
              disabled={disabled}
              title={implicitDefault ? '跟随引擎默认设置' : `恢复跟随默认（${thinkingLabels[defaultLevel]}）`}
              onClick={() => {
                if (!isFollowingDefault) commitSelection('default');
              }}
            >
              默认
            </button>
          )}
          <InfoHint align="end" label={hint} />
        </div>
      </div>

      <div
        ref={stageRef}
        className={illustrated ? 'thinking-motion-stage' : isPlainMode ? 'thinking-plain-stage' : 'thinking-bands-stage'}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={concreteLevels.length - 1}
        aria-valuenow={activeIndex}
        aria-valuetext={`${levelName}，${skill ? skill + '，' : ''}${description}`}
        aria-disabled={disabled}
        style={isPlainMode ? { '--plain-pos': automatic ? 0 : plainRatio } as CSSProperties : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={event => finishDrag(event, true)}
        onPointerCancel={event => finishDrag(event, false)}
        onLostPointerCapture={event => finishDrag(event, false)}
        onPointerLeave={() => {
          if (activePointerId.current === null) setHoverRatio(null);
        }}
        onKeyDown={handleSliderKeyDown}
      >
        {illustrated ? (
          <MotionScene
            suite={suite}
            variant="rail"
            rank={rank}
            stops={stopPositions}
            position={dragging ? hoverRatio ?? position : position}
            dragging={dragging}
            replay={replay}
            reduced={disabled}
          />
        ) : sliderStyle === 'none' ? <>
          <div className="thinking-plain-track" aria-hidden="true">
            <span className="thinking-plain-fill" />
          </div>
          {!automatic && <span className="thinking-plain-thumb" aria-hidden="true" />}
        </> : <>
          <ThinkingEffectCanvas
            style={sliderStyle}
            targetFill={position}
            tier={tier}
            dragging={dragging}
            hoverRatio={hoverRatio}
          />

          <div className="thinking-bands-ticks" aria-hidden="true">
            {concreteLevels.map((lvl, idx) => {
              const pos = stopPositions[idx] ?? 0;
              const isDefaultStop = !implicitDefault && hasDefaultOption && lvl === defaultLevel;
              const isCurrent = !automatic && idx === activeIndex;
              const isPassed = !automatic && idx <= activeIndex && tier !== 'off';
              return (
                <span
                  key={lvl}
                  className={`thinking-band-tick${isDefaultStop ? ' is-default' : ''}${isPassed ? ' is-passed' : ''}${isCurrent ? ' is-current' : ''}`}
                  style={{ '--stop-pos': pos } as CSSProperties}
                />
              );
            })}
          </div>
        </>}
      </div>

      <div className="thinking-level-tabs" role="group" aria-label="快捷选择思考档位">
        {concreteLevels.map((lvl, idx) => {
          const isCurrent = !automatic && idx === activeIndex;
          const isDefaultStop = !implicitDefault && hasDefaultOption && lvl === defaultLevel;
          return (
            <button
              key={lvl}
              type="button"
              className={`thinking-level-tab${isCurrent ? ' is-active' : ''}${isDefaultStop ? ' is-default' : ''}`}
              aria-pressed={isCurrent}
              disabled={disabled}
              onClick={() => {
                if (illustrated && isCurrent) setReplay(count => count + 1);
                commitSelection(lvl);
              }}
            >
              <span>{thinkingLabels[lvl]}</span>
            </button>
          );
        })}
      </div>

      <div className="thinking-effort-foot">
        <span className="thinking-effort-desc">{description}</span>
        {!implicitDefault && hasDefaultOption && isFollowingDefault && (
          <span className="thinking-effort-rec">默认推荐</span>
        )}
      </div>
    </div>
  );
}
