import { pasteExceedsBudget } from '../conversation/composer/composer-budget.ts';
import { composerMenuAt, type ComposerMenuState } from '../conversation/composer/composer-menu.ts';

type TextFile = { name: string; text: string };

// Keep the user's question in the editor when attaching a pasted batch.
// The same limits apply to files already attached by dropping or picking them.
export function longChatText(text: string, files: TextFile[], base = '') {
  if (!text.trim() || !pasteExceedsBudget(base, text)) return;
  if (files.length >= 8 || files.reduce((size, file) => size + file.text.length, text.length) > 100_000) {
    return { error: '文本附件最多 8 份，合计最多 10 万字。长文本已保留在正文中。' } as const;
  }
  if (text.includes('\0')) return { error: '文本包含空字符，已保留在正文中。' } as const;
  let name = '长文本.txt';
  for (let i = 2; files.some(file => file.name === name); i++) name = '长文本 ' + i + '.txt';
  return { file: { name, text } } as const;
}

// Slash is a shortcut into the chat's filtered catalog. Project commands
// cannot run here, and a filesystem path must not open a command picker.
export function chatComposerMenu(value: string, caret: number, previous?: ComposerMenuState | null): ComposerMenuState | null {
  const menu = composerMenuAt(value, caret, previous, { kinds: ['capability', 'secret', 'slash'] });
  if (menu?.kind !== 'slash') return menu;
  if (menu.start || !/^[\p{L}\p{M}\p{N}_-]*$/u.test(menu.query)) return null;
  if (previous?.kind === 'capability' && previous.start === menu.start && value[0] === '/') {
    return { ...previous, end: caret, query: menu.query };
  }
  return { ...menu, kind: 'capability', capabilityType: 'skill' };
}

export type TemporaryChatSubmissionState = {
  draft: string;
  imageCount: number;
  textFileCount?: number;
  modelRef: string;
  unavailable?: boolean;
  busy?: boolean;
  readingImages?: boolean;
};

/** A prompt needs a usable model and actual user content. */
export function temporaryChatCanSubmit(input: TemporaryChatSubmissionState): boolean {
  return !input.busy
    && !input.readingImages
    && Boolean(input.modelRef)
    && !input.unavailable
    && Boolean(input.draft.trim() || input.imageCount > 0 || input.textFileCount);
}

/** Enter sends; Shift+Enter and every IME-owned key remain native text input. */
export function temporaryChatEnterAction(
  input: TemporaryChatSubmissionState & {
    key: string;
    shiftKey?: boolean;
    altKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  },
): 'send' | 'wait' | 'none' {
  if (input.key !== 'Enter' || input.shiftKey || input.altKey || input.isComposing || input.keyCode === 229) return 'none';
  if (input.readingImages) return 'wait';
  return temporaryChatCanSubmit(input) ? 'send' : 'none';
}
