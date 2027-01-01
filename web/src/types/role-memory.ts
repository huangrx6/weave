import type { RoleSpace } from './role-spaces';

export type RoleMemorySection = 'soul' | 'user' | 'project' | 'team' | 'tasks' | 'pending';
export type RoleDocumentRequest = { action: 'reveal' | 'copy' } | {
  action: 'export';
  section: Exclude<RoleMemorySection, 'pending'>;
  roleId: string;
  threadId?: string;
  projectKey?: string;
};

export type CliMemorySelection = { ticket: string; ids: string[] };

export type CliMemoryPreview = {
  ticket: string;
  project: string;
  role: string;
  engine: string;
  model: string;
  customized: boolean;
  items: { id: string; text: string; shared: boolean }[];
};

export type RoleMemoryRequest = ({ threadId: string } | { roleId: string; cwd?: string }) & {
  action?: 'list' | 'settings' | 'save' | 'accept' | 'forget' | 'clear';
  expectedRoleId?: string;
  projectKey?: string;
  learning?: boolean;
  paused?: boolean;
  id?: string;
  revision?: number;
  text?: string;
  sourceEventId?: string;
  shared?: boolean;
};

export type RoleMemoryItem = {
  id: string;
  revision: number;
  text: string;
  project: string;
  projectKey: string;
  shared: boolean;
  status: 'pending' | 'active';
  createdAt: number;
  updatedAt: number;
  sourceThreadId?: string;
  sourceEventId?: string;
  sourceTitle?: string;
  replaces?: string;
  readOnly?: boolean;
  redacted?: boolean;
};

export type RoleMemoryView = {
  threadId?: string;
  profile?: { personality: string; instructions: string; memory: string };
  spaces: RoleSpace[];
  roleId: string;
  roleName: string;
  project: string;
  projectKey: string;
  external: boolean;
  remote: boolean;
  canReview: boolean;
  learning: boolean;
  paused: boolean;
  items: RoleMemoryItem[];
};
