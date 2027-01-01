import { AlertTriangle, Clock3, Layers, Receipt, Terminal } from 'lucide-react';
import type { ExternalTurnUsage, UsageCurrency } from '../../types/usage-types';
import type { ExternalTurn } from './external-turn';
import { TokenComposition } from './RequestCharts';
import { formatCurrencyAmount, formatEventTime, formatExactTokens, formatLatency, formatOutcome } from './request-events-presentation';
import './styles/request-events.css';

const toolLabels = new Map([
  ['command_execution', '执行命令'], ['mcp_tool_call', '调用 MCP 工具'], ['read', '读取文件'],
  ['edit', '编辑文件'], ['write', '写入文件'], ['shell', '执行命令'], ['bash', '执行命令'],
  ['file_change', '文件变更'], ['web_search', '网页搜索'], ['collab_tool_call', '智能体协作'],
]);

export function ExternalTurnDetail({ turn, usage, displayCurrency = 'USD', usdToCnyRate = 1 }: {
  turn: ExternalTurn;
  usage?: ExternalTurnUsage;
  displayCurrency?: UsageCurrency;
  usdToCnyRate?: number;
}) {
  const item = usage && usage.eventId === turn.eventId && usage.threadId === turn.threadId ? usage : turn;
  const { metrics, at, durationMs, model, tools, protocol, scope } = item;
  const status = formatOutcome(item.outcome);
  const legacy = item.engineId === 'codex' && !scope && metrics.totalTokens != null;
  const parts = [
    { key: 'input', label: '普通输入', count: metrics.inputTokens },
    { key: 'cacheRead', label: '缓存读取', count: metrics.cacheReadTokens },
    { key: 'cacheWrite', label: '缓存写入', count: metrics.cacheWriteTokens },
    { key: 'output', label: '输出', count: metrics.outputTokens },
  ].flatMap(part => part.count == null ? [] : [{ ...part, count: part.count }]);
  const complete = metrics.totalTokens && parts.reduce((n, part) => n + part.count, 0) === metrics.totalTokens;
  const cost = metrics.costUsd;
  return <div className="req-detail-body req-external-detail">
    <div className="req-detail-scroll">
      {item.errorMessage && <section className="req-detail-error-card" role="alert">
        <header><span><AlertTriangle aria-hidden="true" />失败详情</span></header>
        <pre>{item.errorMessage}</pre>
      </section>}
      <dl className="req-metrics-grid panel-block">
        <div><dt><Clock3 aria-hidden="true" />执行耗时</dt><dd>{formatLatency(durationMs)}</dd></div>
        <div><dt><Layers aria-hidden="true" />{legacy ? '历史上报' : 'Token 总量'}</dt>
          <dd>{metrics.totalTokens == null ? '未上报' : formatExactTokens(metrics.totalTokens)}</dd></div>
        {!!tools?.length && <div><dt><Terminal aria-hidden="true" />工具记录</dt><dd>{tools.length} 条</dd></div>}
        {cost != null && <div><dt><Receipt aria-hidden="true" />费用</dt>
          <dd>{formatCurrencyAmount(cost * (displayCurrency === 'CNY' ? usdToCnyRate : 1), displayCurrency)}</dd></div>}
      </dl>
      <section className="req-detail-section panel-block">
        <h4>执行信息<span className={`req-outcome-pill is-${status.tone}`}><i aria-hidden="true" />{status.label}</span></h4>
        <dl className="req-timing-legend">
          <div><dt>引擎</dt><dd>{turn.engine}{protocol === 'acp' ? ' · ACP（历史记录）' : protocol === 'stream-json' ? ' · CLI' : ''}</dd></div>
          {model && <div><dt>模型</dt><dd>{model}</dd></div>}
          <div><dt>开始时间</dt><dd>{formatEventTime(at)}</dd></div>
          {durationMs != null && <div><dt>结束时间</dt><dd>{formatEventTime(at + durationMs)}</dd></div>}
          <div><dt>执行 ID</dt><dd>{item.eventId}</dd></div>
        </dl>
        <p className="req-detail-note">{turn.engine} 按轮次上报，未提供每次模型请求的耗时和原始报文。</p>
      </section>
      <section className="req-detail-section panel-block">
        <h4>Token 构成</h4>
        {legacy && <p className="req-detail-note">这条历史记录可能包含之前轮次的用量，无法单独核算本轮。</p>}
        {complete ? <TokenComposition rows={parts} currency={displayCurrency} />
          : parts.length ? <dl className="req-timing-legend">{parts.map(part =>
            <div key={part.key}><dt>{part.label}</dt><dd>{formatExactTokens(part.count)}</dd></div>)}</dl>
          : <p className="req-detail-note">{scope === 'unavailable'
            ? '无法核实本轮的独立用量，已省略累计值。'
            : metrics.totalTokens != null ? '引擎仅上报了总量，未提供输入和输出明细。' : '这次执行没有记录 Token 用量。'}</p>}
        {metrics.reasoningOutputTokens != null &&
          <p className="req-detail-note">输出中含 {formatExactTokens(metrics.reasoningOutputTokens)} 个推理 Token。</p>}
      </section>
      {!!tools?.length && <section className="req-detail-section panel-block req-external-tools">
        <h4>工具记录<span className="req-pricing-badge">{tools.length === 120 ? '最近 ' : ''}{tools.length} 条</span></h4>
        <ol>{tools.map((tool, index) => <li key={index}>
          <span><b title={tool.name}>{toolLabels.get(tool.name) || tool.name}</b>
            {tool.durationMs != null && <span> · {formatLatency(tool.durationMs)}</span>}{tool.summary && <code>{tool.summary}</code>}</span>
          <span className={tool.status === 'failed' ? 'is-failed' : undefined}>
            {tool.exitCode != null && <span>退出码 {tool.exitCode} · </span>}
            {tool.status === 'completed' ? '已完成' : tool.status === 'failed' ? '失败' : '未确认'}
          </span>
        </li>)}</ol>
      </section>}
    </div>
  </div>;
}
