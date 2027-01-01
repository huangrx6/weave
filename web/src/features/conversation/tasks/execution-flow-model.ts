import type { ChatMessage, ToolCallBlock } from '../../../types/chat-types.ts';
import { activityKind, type ActivityEntry } from '../transcript/turn-content.ts';

export type ConversationImage = {
  src: string;
  alt?: string;
};

export type PhaseCategory =
  | 'plan'
  | 'explore'
  | 'edit'
  | 'command'
  | 'web'
  | 'verify'
  | 'agent'
  | 'image'
  | 'other';

export type PhaseStatus = 'running' | 'done' | 'error' | 'incomplete';

export type ExecutionPhase = {
  id: string;
  category: PhaseCategory;
  title: string;
  entries: ActivityEntry[];
  images: ConversationImage[];
  status: PhaseStatus;
  errorCount: number;
  incompleteCount: number;
  toolCount: number;
};

const BROWSER_MCP_TOOLS = new Set([
  'new_page',
  'list_pages',
  'select_page',
  'close_page',
  'navigate_page',
  'take_snapshot',
  'take_screenshot',
  'click',
  'fill',
  'fill_form',
  'press_key',
  'evaluate_script',
  'wait_for',
  'hover',
  'resize_page',
  'drag',
  'upload_file',
  'get_console_message',
  'list_console_messages',
  'list_network_requests',
  'get_network_request',
]);

const PHASE_TITLES: Record<PhaseCategory, string> = {
  plan: '规划思考',
  explore: '探索源码',
  edit: '编写修改',
  command: '执行命令',
  web: '网页检索',
  verify: '界面验证',
  agent: '子智能体',
  image: '图像生成',
  other: '工具调用',
};

function classifyToolCategory(
  call: ToolCallBlock,
  hasImages: boolean,
): PhaseCategory {
  if (hasImages) return 'verify';
  const kind = activityKind({ kind: 'tool', key: call.id, call, live: false });
  if (kind === 'explore') return 'explore';
  if (kind === 'write' || kind === 'edit') return 'edit';
  if (kind === 'command') return 'command';
  if (kind === 'search' || kind === 'fetch') return 'web';
  if (kind === 'browser') return 'verify';
  if (kind === 'agent') return 'agent';
  if (kind === 'image') return 'image';
  const baseName = call.name.split('__').at(-1) || call.name;
  if (BROWSER_MCP_TOOLS.has(baseName)) return 'verify';
  return 'other';
}

export function buildExecutionPhases(
  entries: ActivityEntry[],
  results: Map<string, ChatMessage>,
  toolImages?: ReadonlyMap<string, ConversationImage[]>,
): ExecutionPhase[] {
  const buckets: Array<{ id: string; category: PhaseCategory; entries: ActivityEntry[]; images: ConversationImage[] }> = [];
  let pendingThoughts: ActivityEntry[] = [];

  for (const entry of entries) {
    if (entry.kind === 'thinking') {
      pendingThoughts.push(entry);
      continue;
    }
    const images = toolImages?.get(entry.call.id) ?? [];
    const category = classifyToolCategory(entry.call, images.length > 0);
    const previous = buckets.at(-1);
    if (previous && previous.category === category) {
      if (pendingThoughts.length > 0) {
        previous.entries.push(...pendingThoughts);
        pendingThoughts = [];
      }
      previous.entries.push(entry);
      if (images.length > 0) previous.images.push(...images);
    } else {
      const bucketEntries = [...pendingThoughts, entry];
      const anchorId = (pendingThoughts[0] ?? entry).key;
      pendingThoughts = [];
      buckets.push({
        id: `phase-${anchorId}`,
        category,
        entries: bucketEntries,
        images: [...images],
      });
    }
  }

  if (pendingThoughts.length > 0) {
    buckets.push({
      id: `phase-${pendingThoughts[0].key}`,
      category: 'plan',
      entries: pendingThoughts,
      images: [],
    });
  }

  return buckets.map(bucket => {
    let running = false;
    let toolCount = 0;
    let errorCount = 0;
    let incompleteCount = 0;
    for (const entry of bucket.entries) {
      if (entry.live) running = true;
      if (entry.kind !== 'tool') continue;
      toolCount++;
      if (entry.live) continue;
      const result = results.get(entry.call.id);
      if (!result) incompleteCount++;
      else if (result.isError) errorCount++;
    }
    return {
      ...bucket,
      title: bucket.category === 'plan' && running ? '正在思考' : PHASE_TITLES[bucket.category],
      status: running ? 'running' : errorCount ? 'error' : incompleteCount ? 'incomplete' : 'done',
      toolCount, errorCount, incompleteCount,
    };
  });
}
