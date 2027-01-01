import type { ThinkingLevel } from './model-types';

export type ChatBotInput = {
  id?: string;
  revision?: number;
  name: string;
  avatarId?: string;
  description: string;
  instructions?: string;
  personality?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel | '';
  harnessProfileId?: string;
  memoryEnabled?: boolean;
  skills?: string[] | null;
  mcpServers?: string[] | null;
  toolProfileId?: string;
  permissionProfileId?: string;
  usePreferences?: boolean;
};

export type BotChatDefaults = Omit<ChatBotInput, 'id' | 'revision' | 'name' | 'description' | 'avatarId' | 'instructions' | 'personality'>;

export type ChatBot = Required<ChatBotInput> & {
  pinned: boolean;
  unavailable?: string;
  hasPreferences: boolean;
};

export type ChatBotUsage = {
  chats: number;
  memories: number;
  rooms: { projectKey: string; project: string; title: string }[];
};
