export interface ConversationSummary {
  id: string;
  cwd: string;
  workspaceName: string;
  title: string;
  running: boolean;
  updatedAt: number;
  pinned: boolean;
}

export interface MessageContentBlock {
  type: string;
  text?: string;
  name?: string;
  thinking?: string;
  arguments?: unknown;
  input?: unknown;
  [key: string]: unknown;
}

export interface ConversationMessage {
  id?: string;
  role: string;
  content: string | MessageContentBlock[];
  timestamp?: number;
  [key: string]: unknown;
}

// Keep the desktop's conversation order within each workspace.
export function groupConversations(items: readonly ConversationSummary[], query: string) {
  const q = query.trim().toLowerCase();
  const groups = new Map<string, ConversationSummary[]>();
  for (const item of items) {
    if (q && !item.title?.toLowerCase().includes(q) && !item.workspaceName?.toLowerCase().includes(q)) continue;
    const workspace = item.workspaceName || item.cwd || '默认工作区';
    const list = groups.get(workspace);
    if (list) list.push(item);
    else groups.set(workspace, [item]);
  }
  return [...groups];
}

export function conversationTime(ts: number, formatDate: (date: Date) => string) {
  if (!ts) return '';
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d` : formatDate(new Date(ts));
}
