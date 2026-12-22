// One in-memory outbox per paired host. A conversation snapshot must never
// turn an unconfirmed local submission into an ordinary transcript entry.
export type Submission = {
  clientRequestId: string;
  text: string;
  startedAt: number;
  status: 'sending' | 'failed' | 'unknown';
  error: string;
};

type Receipt = { deduplicated?: boolean; status?: string };

// Leave a margin before the desktop's 24-hour idempotency window expires.
const retryWindow = 23 * 60 * 60 * 1000;

export class ConversationSubmissions {
  private entries = new Map<string, Submission>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get(convId: string) {
    return this.entries.get(convId);
  }

  private update(convId: string, entry?: Submission) {
    if (entry) this.entries.set(convId, entry);
    else this.entries.delete(convId);
    for (const listener of this.listeners) listener();
  }

  dismiss(convId: string) {
    if (this.get(convId)?.status !== 'sending') this.update(convId);
  }

  async send(
    convId: string,
    text: string,
    newId: () => string,
    submit: (params: { convId: string; text: string; clientRequestId: string }) => Promise<Receipt>,
  ): Promise<Receipt | undefined> {
    const previous = this.get(convId);
    if (previous?.status === 'sending' || (previous && previous.text !== text)) return;
    if (previous && Date.now() - previous.startedAt >= retryWindow) {
      this.update(convId, { ...previous, error: '已超过安全重试时限，请核对桌面端记录后再发送。' });
      return;
    }
    const entry: Submission = {
      text, clientRequestId: previous?.clientRequestId ?? newId(),
      startedAt: previous?.startedAt ?? Date.now(), status: 'sending', error: '',
    };
    this.update(convId, entry);
    try {
      const result = await submit({ convId, text, clientRequestId: entry.clientRequestId });
      if (result.status === 'rejected' || result.status === 'failed') {
        this.update(convId, { ...entry, status: 'failed', error: '桌面端未接受消息，请核对后重新编辑。' });
        return;
      }
      this.update(convId);
      return result;
    } catch (cause) {
      // No response can also mean the server accepted the message before disconnect.
      const rejected = cause instanceof Error && 'code' in cause && Boolean(cause.code);
      const reason = cause instanceof Error ? cause.message : '';
      this.update(convId, {
        ...entry,
        status: rejected ? 'failed' : 'unknown',
        error: rejected ? `发送失败，${reason}` : '尚未确认送达，请先核对桌面端记录。',
      });
    }
  }
}
