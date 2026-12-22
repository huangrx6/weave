/** In-memory desktop responses for the real PWA entry. No network or saved devices. */
export function createBrowserRemoteStorage() {
  return { listHosts: async () => [{ hostId: 'host', hostName: '测试主机', relayOrigin: 'https://example.invalid', hostFingerprint: 'qa', scopes: ['read', 'write', 'control'] }] };
}
export function pairWithHost() { throw new Error('Unexpected pairing'); }

export class RemoteHostClient {
  constructor(private options: { onPhaseChange: (phase: string) => void; onEvent: (event: unknown) => void }) {}
  calls: { method: string; params: Record<string, string> }[] = [];
  messages: { role: string; content: string }[] = [];
  pending?: { resolve: () => void; reject: (reason: Error) => void };

  start() {
    Object.assign(window, { desktop: this });
    this.options.onPhaseChange('online');
  }
  stop() {}
  getPhase() { return 'online'; }
  request(id: string) {
    this.options.onEvent({ type: 'permission.requested', data: {
      title: id, requestId: id, category: 'read_only', remoteApprovable: true,
    } });
  }
  stream(text: string) {
    this.options.onEvent({ type: 'assistant.delta', convId: 'chat', data: { text } });
  }
  resolved(id: string) {
    this.options.onEvent({ type: 'permission.resolved', data: { requestId: id } });
  }
  reconnect() {
    this.options.onPhaseChange('offline');
    this.options.onPhaseChange('online');
  }
  async rpc(method: string, params: Record<string, string>) {
    if (method === 'models.list') return { models: [{ ref: 'test', name: '示例模型' }] };
    if (method === 'conversation.list') return { items: [{ id: 'chat', title: '测试对话', cwd: '/demo' }] };
    if (method === 'conversation.snapshot') return { messages: this.messages };
    if (method === 'conversation.submit' || method === 'permission.respond') {
      this.calls.push({ method, params });
      await new Promise<void>((resolve, reject) => { this.pending = { resolve, reject }; });
      if (method === 'conversation.submit') this.messages.push({ role: 'user', content: params.text });
    }
    return {};
  }
}
