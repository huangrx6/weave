import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BotSettingsContext, type BotSettingsRequest } from './bot-settings-context';

// Requests belong to a single visit. Keep callbacks in the renderer so a
// picker can keep its draft without putting it in history or persisted settings.
export function BotSettingsProvider({ children, visible, onOpen, onClose, onChat }: {
  children: ReactNode;
  visible: boolean;
  onOpen: () => void;
  onClose: (enterChat: boolean) => Promise<boolean> | void;
  onChat: (id: string, fresh: boolean) => void;
}) {
  const [request, setRequest] = useState<BotSettingsRequest | null>(null);
  const wasVisible = useRef(visible);
  const afterClose = useRef<() => void>();
  useLayoutEffect(() => {
    // Also handle Back, Escape and the settings close button.
    if (!visible && wasVisible.current) {
      setRequest(null);
      request?.onReturn?.();
      // Let the new chat space mount before resuming its history or memory.
      const resume = afterClose.current;
      afterClose.current = undefined;
      resume?.();
    }
    wasVisible.current = visible;
  }, [visible, request]);

  async function finish(enterChat?: () => void) {
    afterClose.current = enterChat;
    if (await onClose(!!enterChat) === false) afterClose.current = undefined;
  }
  return <BotSettingsContext.Provider value={{
    request,
    openBotSettings: next => {
      setRequest(next);
      onOpen();
    },
    finishBotSettings: () => void finish(),
    chatWithBot: (id, fresh) => void finish(() => onChat(id, fresh)),
    showBotMemory: open => void finish(open),
  }}>{children}</BotSettingsContext.Provider>;
}
