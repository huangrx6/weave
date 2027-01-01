/**
 * Host hooks for rendered markdown.
 *
 * The renderer stays shared: chat, subagent transcripts and temporary chats all
 * mount the same markdown component, so file and link behaviour is injected
 * once by the app shell instead of being threaded through every view.
 */
import { createContext, type ComponentType } from 'react';

export type MarkdownActionsValue = {
  /** Conversation working directory used to resolve relative paths. */
  cwd?: string;
  /** Optional turn-scoped resolver for relative tokens such as `docs/PLAN.md` inside nested project folders. */
  resolvePath?: (token: string) => string | undefined;
  /** Open a local file preview in the right panel. */
  openFile?: (path: string) => void;
  /** Preview a user-selected local reference in the surface hosting the message. */
  openLocalFile?: (path: string, cwd?: string) => void;
  /** Open an http(s) link (the in-app browser or the system browser). */
  openLink?: (url: string) => void;
};

/** Only resolved, unambiguous names can address a message. */
export const MarkdownMentions = createContext<{
  names: readonly string[];
  action: (name: string) => (() => void) | undefined;
} | undefined>(undefined);

export const MarkdownActions = createContext<MarkdownActionsValue>({});

/** Apply the same opening preference to explicit links and detected paths. */
export async function openMarkdownFile({ cwd, openLocalFile, openFile, openLink }: MarkdownActionsValue, path: string) {
  if (!openLocalFile) return openFile?.(path);
  try {
    const settings = await window.piApi.browserAdvancedSettings?.();
    if (settings?.localLinkOpenTarget === 'system') {
      await window.piApi.openWith({ cwd, path, source: 'external' });
      return;
    }
  } catch {
    // Keep the local preview available if the preferred application fails.
  }
  if (/\.html?$/i.test(path) && openLink) return openLink(path);
  openLocalFile(path, cwd);
}

/** The host chooses which fence languages are machine-readable payloads. */
export const MarkdownCodeDisclosure = createContext<ReadonlyMap<string, string> | null>(null);

// Only the conversation mounts this provider; file and settings previews retain their own image handling.
export const MarkdownImageRenderer = createContext<ComponentType<{ src: string; alt: string; cwd?: string; linked: boolean }> | null>(null);
