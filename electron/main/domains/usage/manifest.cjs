const {
  METRICS_FOOTER_SOURCE_ID,
  METRICS_SOURCE_ID,
} = require('./runtime.cjs');

module.exports = Object.freeze([
  {
    id: 'studio-metrics',
    tier: 'optional',
    name: 'Studio 指标',
    version: '1.0.0',
    description: '在回复旁显示本轮用量，点击查看会话指标、吞吐趋势和调用记录。',
    runtimeName: 'studio-metrics',
    runtimeNames: ['studio-metrics'],
    permissions: ['ui.panels', 'ui.data'],
    requires: [],
    contributes: {
      panels: [
        {
          id: 'metrics-chip',
          title: '回复指标',
          description: '回复完成后显示本轮指标，具体项目取决于引擎提供的数据。',
          slots: ['session.header', 'composer.above', 'composer.below'],
          icon: 'activity',
          color: 'neutral',
          size: 'compact',
          priority: 20,
          details: 'metrics-detail',
          // 保留会话数据源契约。回复下方的摘要只读取本轮完成事件。
          visibility: 'always',
          content: [{
            kind: 'dataView',
            sourceId: METRICS_FOOTER_SOURCE_ID,
            emptyText: '等待首次模型请求',
          }],
        },
        {
          id: 'metrics-detail',
          title: '回复指标',
          description: '当前会话的模型请求和 Durable 任务指标。',
          slot: 'session.detail',
          icon: 'activity',
          color: 'neutral',
          size: 'regular',
          content: [{
            kind: 'dataView',
            sourceId: METRICS_SOURCE_ID,
            emptyText: '暂无指标数据',
            fallback: [{
              kind: 'emptyState',
              title: '等待首次运行',
              text: '发送消息后显示 TPS、TTFT、Token、缓存命中率、成本与任务阶段。',
            }],
          }],
        },
      ],
      dataSources: [
        {
          id: 'live',
          title: '实时会话指标',
          description: '来自 Pi AI 与 Pi Durable 的无内容遥测。',
        },
        {
          id: 'summary',
          title: '实时会话指标摘要',
          description: '扩展卡片和会话摘要使用的紧凑指标。',
        },
      ],
    },
  },
]);
