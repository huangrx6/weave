/**
 * 上下文用量从输入区菜单打开，仅在接近压缩阈值或正在压缩时显示独立提示。
 *
 * 读取会话最新的真实用量读数（`contextUsage`）、主进程返回的模型窗口与全局自动压缩策略
 * （`pi:context-policy`）、最近请求的分区统计（`latestTrace.stats`）以及共享会话指标中的
 * 压缩次数。真正的压缩发生在 Durable，界面只负责展示当前窗口容量与手动触发压缩。
 */
import { isComposingKey, restoreDismissedFocus } from '../../../shared/lib/keyboard-navigation';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ContextMeter, formatPct } from './ContextMeter';
import { Minimize2 } from 'lucide-react';
import { LoadingIndicator } from '../../../shared/ui/LoadingState';
import type { RequestTrace } from '../../../types/chat-types';
import { useSessionMetrics } from '../../usage/use-session-metrics';
import {
  buildContextBreakdown,
  compactTokens,
  contextUsagePresentation,
  type ContextPolicy,
  type ContextUsage,
} from './context-usage';
export type { ContextPolicy } from './context-usage';
import { InfoHint } from '../../../shared/ui/InfoHint';
import { computeAnchoredPopoverPlacement, PopoverSurface } from '../../../shared/ui/PopoverSurface';
import '../styles/context-usage.css';

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const PROGRESS_DELAY = 180;

export type ContextUsageProps = {
  sessionId?: string;
  usage: ContextUsage | null;
  policy: ContextPolicy | null;
  latestTrace?: Pick<RequestTrace, 'stats'>;
  compacting: boolean;
  disabled: boolean;
  onCompact: () => void;
  hint?: string;
  disabledReason?: string;
  onOpenPolicySettings?: () => void;
};

export function ContextUsageChip({
  sessionId,
  usage,
  policy,
  latestTrace,
  compacting,
  disabled,
  onCompact,
  hint,
  disabledReason,
  onOpenPolicySettings,
  open,
  onOpenChange,
  opener,
}: ContextUsageProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  opener: RefObject<HTMLButtonElement | null>;
}) {
  const [placement, setPlacement] = useState({ below: false, maxHeight: 560 });
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openedFromTrigger = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const prevCompacting = useRef(compacting);
  const [progress, setProgress] = useState<'idle' | 'panel' | 'toolbar'>('idle');
  const panelId = useId();
  const headingId = useId();

  // A skipped compaction can finish in one frame. Lock the action immediately,
  // but don't flash a spinner, start a fold or insert a button in the toolbar.
  useEffect(() => {
    setProgress('idle');
    if (!compacting) return;
    const timer = window.setTimeout(() => setProgress('panel'), PROGRESS_DELAY);
    return () => window.clearTimeout(timer);
  }, [compacting, sessionId]);
  useLayoutEffect(() => {
    // Once the panel is dismissed, keep the progress trigger in place even
    // when the user opens it again, so the anchor doesn't move under the mouse.
    if (!open && progress === 'panel') setProgress('toolbar');
  }, [open, progress]);

  const { summary: metricsSummary, refresh: refreshMetrics } = useSessionMetrics(sessionId, {
    active: open && Boolean(sessionId),
  });
  const compactionCount = metricsSummary && Number.isFinite(metricsSummary.compactionCount)
    ? metricsSummary.compactionCount
    : 0;

  function close(restore = false) {
    onOpenChange(false);
    if (restore && host.current?.contains(document.activeElement)) {
      restoreDismissedFocus(openedFromTrigger.current && trigger.current ? trigger.current : opener.current, true);
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    openedFromTrigger.current = document.activeElement === trigger.current;
    // 菜单在选择后卸载，用始终存在的加号找到当前分栏的输入框。
    const button = opener.current ?? trigger.current;
    if (!button) return;
    const anchor = button.closest('.weave-composer, .temporary-composer') ?? button;
    const update = () => {
      const next = computeAnchoredPopoverPlacement(anchor, {
        prefer: 'above',
        maxHeight: 560,
        minPreferredHeight: 300,
      });
      setPlacement(old => old.below === next.below && old.maxHeight === next.maxHeight ? old : next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(anchor);
    heading.current?.focus({ preventScroll: true });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, opener]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.type === 'focusin' && event.target === opener.current) return;
      if (!host.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open, opener, onOpenChange]);

  useEffect(() => {
    const wasCompacting = prevCompacting.current;
    prevCompacting.current = compacting;
    if (open && sessionId && wasCompacting && !compacting) {
      void refreshMetrics(true);
    }
  }, [open, sessionId, compacting, refreshMetrics]);

  const { known, used, percent, tone, label, detail, compactionHint, compactionSummary } = contextUsagePresentation(usage, policy);
  const effectiveWindow = policy ? policy.contextWindow : (usage?.contextWindow ?? 0);

  const breakdownRows = useMemo(
    () => open ? buildContextBreakdown(used, effectiveWindow, latestTrace?.stats) : [],
    [open, used, effectiveWindow, latestTrace?.stats],
  );
  const usedBarRows = useMemo(
    () => breakdownRows.filter((row) => row.key !== 'remaining' && row.percent > 0),
    [breakdownRows],
  );

  const showProgress = compacting && progress !== 'idle';
  const showTrigger = tone !== 'neutral' || (compacting && progress === 'toolbar');
  if (!open && !showTrigger) return null;
  const triggerLabel = showProgress ? `正在压缩上下文，${label}` : label;

  return <div className="context-usage" ref={host} data-checking={compacting && !showProgress || undefined}>
    {showTrigger && <button
      ref={trigger}
      type="button"
      className={`context-usage-trigger is-${tone}${open ? ' is-open' : ''}`}
      aria-label={triggerLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      title={usage ? `${triggerLabel}：${detail}` : triggerLabel}
      onClick={() => onOpenChange(!open)}
      onKeyDown={(event) => {
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key === 'ArrowDown') { event.preventDefault(); onOpenChange(true); }
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true); }
      }}
    >
      {showProgress ? <LoadingIndicator /> : <svg className="context-usage-ring" viewBox="0 0 18 18" aria-hidden="true">
        <circle className="context-usage-ring-track" cx="9" cy="9" r={RING_RADIUS} />
        <circle
          className="context-usage-ring-value"
          cx="9"
          cy="9"
          r={RING_RADIUS}
          strokeDasharray={`${Math.max(0, Math.min(100, percent)) / 100 * RING_LENGTH} ${RING_LENGTH}`}
        />
      </svg>}
    </button>}

    {open && <PopoverSurface
      ref={panel}
      id={panelId}
      className={`context-usage-panel${placement.below ? ' is-below' : ''}`}
      style={{ maxHeight: placement.maxHeight }}
      role="dialog"
      aria-labelledby={headingId}
      heading={
        <>
          <span id={headingId} ref={heading} tabIndex={-1}>上下文窗口</span>
          <InfoHint label={hint ?? compactionHint} />
          {compactionCount > 0 && (
            <span className="context-usage-compacted-chip">已压缩 {compactionCount} 次</span>
          )}
        </>
      }
      closeLabel="关闭上下文窗口"
      onClose={() => close(true)}
      onKeyDown={(event) => {
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); close(true); return;
        }
        if (event.key !== 'Tab') return;
        const buttons = [...panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const active = document.activeElement;
        if (event.shiftKey && (active === heading.current || active === buttons[0])) {
          event.preventDefault(); event.stopPropagation(); close(true);
        } else if (!event.shiftKey && active === buttons.at(-1)) {
          event.stopPropagation(); close(true);
        } else if (!event.shiftKey && active === heading.current) {
          event.preventDefault(); buttons[0]?.focus();
        }
      }}
    >
      <div className="context-usage-scroll">
        {usage ? (
          <>
            {known ? (
              <ContextMeter key={sessionId} used={used} capacity={effectiveWindow} compacting={showProgress} tone={tone} />
            ) : (
              <div className="context-usage-hero">
                <strong className={`context-usage-hero-pct is-${tone}`}>已用 {compactTokens(used)}</strong>
                <span className="context-usage-hero-ratio">窗口未知</span>
              </div>
            )}

            {usedBarRows.length > 0 && (
              <div className="context-stacked-bar" aria-label="最近请求上下文构成">
                {usedBarRows.map((row) => (
                  <i
                    key={row.key}
                    className={`context-tone-${row.key}`}
                    style={{ width: `${Math.max(0.4, row.percent)}%` }}
                    title={`${row.label}：${compactTokens(row.tokens)} (${formatPct(row.percent)})`}
                  />
                ))}
              </div>
            )}

            {breakdownRows.length > 0 ? (
              <ul className="context-breakdown-list" aria-label="上下文分类明细">
                {breakdownRows.map((row) => (
                  <li className="context-breakdown-row" key={row.key}>
                    <span className={`context-breakdown-swatch context-tone-${row.key}`} aria-hidden="true" />
                    <span className="context-breakdown-label">
                      <span>{row.label}</span>
                      {row.count ? <small>({row.count})</small> : null}
                    </span>
                    <span className="context-breakdown-tokens">{compactTokens(row.tokens)}</span>
                    <span className="context-breakdown-pct">{formatPct(row.percent)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="context-usage-empty">{detail}</div>
            )}
          </>
        ) : (
          <div className="context-usage-empty">尚无上下文读数，模型返回用量后可查看估算值。</div>
        )}
      </div>

      <footer className="context-usage-footer">
        <button
          type="button"
          className="settings-outline"
          disabled={disabled && !compacting}
          aria-disabled={compacting || undefined}
          aria-busy={showProgress || undefined}
          title={compacting ? undefined : disabledReason || undefined}
          onClick={() => { if (!compacting && !disabled) onCompact(); }}
        >
          {showProgress ? <LoadingIndicator /> : <Minimize2 aria-hidden="true" />}
          {showProgress ? '正在压缩' : '立即压缩'}
        </button>
        {!compacting && disabledReason && <span className="context-usage-policy-note">{disabledReason}</span>}
        {compactionSummary && (
          onOpenPolicySettings ? (
            <button
              type="button"
              className="context-usage-policy-btn"
              title={`${compactionHint} 点击前往「提示词与运行」调整压缩阈值`}
              onClick={() => { close(false); onOpenPolicySettings(); }}
            >
              {compactionSummary}
            </button>
          ) : (
            <span className="context-usage-policy-note" title={compactionHint}>
              {compactionSummary}
            </span>
          )
        )}
      </footer>
    </PopoverSurface>}
  </div>;
}
