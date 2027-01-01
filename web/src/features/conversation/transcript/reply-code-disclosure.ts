const explicit = new Map([['pi-result', '交接数据'], ['pi-dag', '任务分工']]);
const legacy = new Map([...explicit, ['json', '交接数据'] as const]);

// Older delivery records may predate the explicit pi-result label. Only fold
// a single trailing JSON receipt in that context. Never rewrite the source or
// use a model's summary to infer a task's status.
export function replyCodeDisclosure(text: string, deliveryRecord: boolean): {
  labels: ReadonlyMap<string, string>;
  summary?: string;
} {
  const normal = { labels: explicit };
  if (!deliveryRecord) return normal;
  const body = text.trim();
  const fence = /^```(pi-dag|pi-result|json)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/im.exec(body);
  if (!fence || fence.index + fence[0].length !== body.length ||
      /(?:```|~~~)/.test(body.slice(0, fence.index))) return normal;
  try {
    const packet = JSON.parse(fence[2]);
    const language = fence[1].toLowerCase();
    if (typeof packet?.summary !== 'string' || !packet.summary.trim()) return normal;
    if (language === 'pi-dag') {
      if (!Array.isArray(packet.nodes) || !packet.nodes.length) return normal;
    } else {
      if (typeof packet.key !== 'string' || !packet.key.trim() ||
        !packet.data || typeof packet.data !== 'object' || Array.isArray(packet.data)) return normal;
      if (language === 'json' && Object.keys(packet).some(key =>
        !['key', 'summary', 'data', 'artifacts'].includes(key))) return normal;
    }
    return {
      labels: language === 'json' ? legacy : explicit,
      summary: fence.index === 0 ? packet.summary.trim() : undefined,
    };
  } catch {
    return normal;
  }
}
