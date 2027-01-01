export type ChatHandoff = { target: 'chat' | 'project'; text: string };

const subscribers = new Set<(draft: ChatHandoff) => void>();

export function listenForExcerpt(listener: (draft: ChatHandoff) => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

function stage(target: ChatHandoff['target'], text: string) {
  if (text.trim()) subscribers.forEach(listener => listener({ target, text }));
}

export function stageProjectExcerpt(text: string) { stage('project', text); }
export function stageChatExcerpt(text: string) { stage('chat', text); }
