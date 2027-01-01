import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatBot } from '../../types/chat-bot';

export type { ChatBot };

export function useChatBots() {
  const [bots, setBots] = useState<ChatBot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const rows = await window.piApi.chatBots();
      if (request !== sequence.current) return;
      setBots(rows);
      setError('');
    } catch (e) {
      if (request === sequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const unsubscribe = window.piApi.onTeamStateChanged(e => {
      if (e.kind === 'bot') void refresh();
    });
    return () => { ++sequence.current; unsubscribe(); };
  }, [refresh]);
  return { bots, refresh, error, loading };
}

export function pinChatBot(id: string, pinned: boolean) {
  return window.piApi.chatBotPin(id, pinned);
}
