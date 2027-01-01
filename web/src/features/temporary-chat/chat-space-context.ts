import { createContext, useContext } from 'react';
import type { TemporaryChatSummary } from '../../types/chat-types';
import type { ChatBot, useChatBots } from './chat-bot-library';
import type { MemorySelection } from './ChatMemory';
import type { useTemporaryHistory } from './useTemporaryHistory';

export type BotManagerOptions = { create?: boolean; botId?: string; createFrom?: string; template?: import('./chat-bot-templates').ChatBotTemplate };
export type ChatSpaceHistory = ReturnType<typeof useTemporaryHistory>;
export type ChatSource = { chatId: string; requestId: string; answer?: import('../../types/chat-types').ChatQuote };
type Space = {
  history: ChatSpaceHistory;
  library: ReturnType<typeof useChatBots>;
  bot?: ChatBot;
  botLabel: (bot: ChatBot) => string;
  manage: (options?: BotManagerOptions) => void;
  newGroup: (botId?: string) => void;
  newGroupFromHere: (excerpt?: string) => void;
  newGroupWithMembers: (chat: TemporaryChatSummary) => void;
  manageGroup: () => void;
  openCalls: () => void;
  openMemory: (botId: string, selection?: MemorySelection) => void;
  quote: (text: string) => void;
  locate?: ChatSource;
  showSource: (source: ChatSource) => void;
  clearLocation: () => void;
  deleteChat: (chat: TemporaryChatSummary) => Promise<void>;
};

export const ChatSpaceContext = createContext<Space | null>(null);
export function useChatSpace() {
  const space = useContext(ChatSpaceContext);
  if (!space) throw new Error('无法打开聊天空间');
  return space;
}
