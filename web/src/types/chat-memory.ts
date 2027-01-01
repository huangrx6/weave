/** Private, confirmed preferences used only in personal conversations with one Bot. */
export interface ChatMemoryItem {
  id: string;
  text: string;
  updatedAt: number;
  sourceChatId?: string;
  sourceRequestId?: string;
  /** A confirmed writing instruction, never the selected answer itself. */
  style?: boolean;
  /** More than one conversation contributed to the active preference. */
  multipleSources?: boolean;
  /** The current version can be reverted until edited/forgotten or its source is deleted. */
  canUndo?: boolean;
}

export interface ChatMemorySuggestion extends ChatMemoryItem {
  replaces?: { id: string; text: string };
}

export interface ChatMemoryReceipt {
  requestId: string;
  /** Retired text is read-only and returned only for the explicitly opened request. */
  items: { id: string; text?: string; historical?: boolean; hidden?: boolean }[];
}

export interface ChatMemoryView {
  botId: string;
  revision: number;
  paused: boolean;
  hasHistory: boolean;
  items: ChatMemoryItem[];
  suggestions: ChatMemorySuggestion[];
  /** Only for the requested chat, never other conversations. */
  receipts: ChatMemoryReceipt[];
}

export type ChatMemoryRequest = { botId: string; chatId?: string } & (
  | { action?: 'read'; receiptRequestId?: string }
  | ({ revision: number } & (
    | { action: 'save'; id?: string; text: string; sourceRequestId?: string; style?: boolean }
    | { action: 'accept'; id: string; text?: string }
    | { action: 'ignore' | 'undo'; id: string }
    | { action: 'forget'; id: string; keepHistory?: boolean }
    | { action: 'pause'; paused: boolean }
    | { action: 'clear'; keepHistory?: boolean }
    | { action: 'clearHistory' }
  ))
);
