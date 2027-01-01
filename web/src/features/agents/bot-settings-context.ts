import { createContext, useContext } from 'react';
import type { TeamBot, TeamExecutionHost } from '../../types/team';
import type { BotManagerOptions } from '../temporary-chat/chat-space-context';

export type BotSettingsRequest = {
  origin: 'project';
  cwd: string;
  create: true;
  onCreated: (bot: TeamBot, hosts?: TeamExecutionHost[]) => void;
  onReturn: () => void;
} | ({
  origin: 'chat';
  onCreated?: (id: string) => void;
  onReturn?: () => void;
} & BotManagerOptions);

export const BotSettingsContext = createContext<{
  request: BotSettingsRequest | null;
  openBotSettings: (request: BotSettingsRequest) => void;
  finishBotSettings: () => void;
  chatWithBot: (id: string, fresh: boolean) => void;
  showBotMemory: (open: () => void) => void;
} | null>(null);

export function useBotSettings() {
  const context = useContext(BotSettingsContext);
  if (!context) throw new Error('无法打开 Bot 设置');
  return context;
}
