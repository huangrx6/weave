import type { ControlState } from '../../../menubar/scripts/controls.mjs';

export const awakeActions = {
  start15: { method: 'startDuration', params: { minutes: 15 } },
  start45: { method: 'startDuration', params: { minutes: 45 } },
  extend15: { method: 'extend', params: { minutes: 15 } },
  extend60: { method: 'extend', params: { minutes: 60 } },
  forever: { method: 'startIndefinite' },
  stop: { method: 'stop' },
  retry: { method: 'retry' },
} as const;

type AwakeData = {
  mode?: string;
  active?: boolean;
  paused?: boolean;
  error?: string;
  endsAt?: number;
  startedAt?: number;
};

export function awakeSummary(value: unknown, busy: boolean, failed: boolean, now = Date.now()): ControlState['awake'] {
  const data = value as AwakeData | null;
  const on = !!data?.mode && data.mode !== 'off';
  const endsAt = Number(data?.endsAt);
  const started = Number(data?.startedAt);
  const timed = on && Number.isFinite(endsAt) && endsAt > 0;
  const minutes = timed ? Math.ceil((endsAt - now) / 60_000) : 0;
  const paused = !!data?.paused;
  const problem = failed || !!data?.error || (on && !paused && !data?.active);
  const status = problem ? 'error' : paused ? 'paused' : !on ? 'off' : timed ? 'timer' : 'forever';
  const short = problem ? '异常' : paused ? '暂停' : !on ? '' : !timed ? '∞' : minutes > 0 ? minutes + 'm' : '到期';
  const detail = problem ? '状态异常，点击查看详情' : paused ? '电池供电已暂停，插电后恢复'
    : !on ? busy ? '正在读取…' : '未开启' : !timed ? '持续开启，直至手动结束'
    : minutes <= 0 ? '正在确认结束状态…'
    : '剩余 ' + minutes + ' 分钟 · ' + new Date(endsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' 结束';
  const choice = (action: keyof typeof awakeActions, label: string) => ({ action, label });
  const duration = [choice('start15', '15 分钟'), choice('start45', '45 分钟')];
  const forever = choice('forever', '持续开启');
  const stop = choice('stop', '结束防休眠');
  const choices = problem ? [choice('retry', '重试'), ...(on ? [stop] : [])]
    : paused ? [stop] : !on ? [...duration, forever] : !timed ? [...duration, stop]
    : [choice('extend15', '+15 分钟'), choice('extend60', '+1 小时'), forever];
  const progress = timed && started < endsAt ? Math.max(0, Math.min(100, 100 * (endsAt - now) / (endsAt - started))) : on ? 100 : 0;
  return { on, busy, choices, short, detail, status, progress };
}
