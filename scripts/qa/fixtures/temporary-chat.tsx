// Exercise real temporary conversation switching with an in-memory history.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ModelPickerContext } from '../../../web/src/features/models/model-picker-context';
import { PanelOutlet, PanelProvider } from '../../../web/src/shared/ui/PanelDock';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { TemporaryChat } from '../../../web/src/features/temporary-chat/TemporaryChat';
import { ChatFixtureHeader, ChatSettingsShell } from './chat-settings-shell';
import { listenForExcerpt } from '../../../web/src/features/temporary-chat/chat-project-handoff';
import type { ChatMemoryRequest, ChatMemoryView } from '../../../web/src/types/chat-memory';
import { peekTemporary, updateTemporary } from '../../../web/src/features/temporary-chat/temporary-chat-store';
import { useTemporaryHistory } from '../../../web/src/features/temporary-chat/useTemporaryHistory';
import { createEmptyModelSelection } from '../../../web/src/types/model-types';

const model = { ...createEmptyModelSelection(), modelRef: 'test/model', label: '聊天空间 · 长名称模型', supportsImages: true };
const probe = { compressed: [] as string[], sent: [] as Array<{ text: string; images: unknown[] }>, failRead: true, emptyCatalog: false, offlineBot: false,
  requestScopes: [] as string[], botCreates: 0, connections: 0, refreshes: 0, previews: 0 };
const weekly = { id: 'weekly', title: '五月第一周', botId: 'writer' };
const listeners = new Set<(event: { kind: string; id: string }) => void>();
const editor = { id: 'editor', name: '周报编辑' };
const reviewer = { id: 'reviewer', name: '事实核对 · ' + '长名称'.repeat(12) };
const groups = ['周报讨论', '另一期周报'].map((title, index) => ({
  id: 'group-' + index, title, group: { revision: 1, members: [
    editor, reviewer, ...(index ? [{ id: 'copy', name: '周报编辑 2' }] : []),
  ] },
}));
const memory: ChatMemoryView = { botId: weekly.botId, paused: false, revision: 1, items: [], receipts: [], suggestions: [] };
Object.assign(probe, { prepareReplyNotes() {
  memory.receipts.push({ requestId: 'request-1', items: [{ id: 'style', text: '周报先列本周小结。' }] });
  memory.suggestions.push({ id: 'idea', text: '同时列出下周计划。', updatedAt: Date.now(), sourceChatId: weekly.id, sourceRequestId: 'request-1' });
} });
listenForExcerpt(excerpt => Object.assign(probe, { excerpt }));
const archiveResult = Promise.withResolvers<void>();
Object.assign(probe, { finishArchive: archiveResult.resolve });
let catalogRead: Promise<void> | undefined;
Object.assign(probe, { holdCatalog() {
  const gate = Promise.withResolvers<void>();
  catalogRead = gate.promise;
  Object.assign(probe, { releaseCatalog(error?: string) {
    catalogRead = undefined;
    if (error) gate.reject(new Error(error));
    else gate.resolve();
  } });
} });
const messages = Array.from({ length: 24 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user',
  timestamp: 1000 * (i + 1),
  content: [{ type: 'text', text: i % 2 ? '我会先确认发布范围，再核对时间表和验收标准。' : '第 ' + (i / 2 + 1) + ' 轮讨论发布计划' }],
}));
Object.assign(window, { probe, piApi: {
  platform: 'darwin', onTemporary: () => () => {}, async temporaryClose() {},
  onRequestEventRecorded(listener: (notice: { conversationPublicId: string }) => void) {
    Object.assign(probe, { recorded: (id: string) => listener({ conversationPublicId: 'temp:' + id }) });
    return () => { Object.assign(probe, { recorded: undefined }); };
  },
  async usageRequestEvents({ conversationId, query }: { conversationId: string; query?: string }) {
    probe.requestScopes.push(conversationId);
    const items = (conversationId === 'temp:group-0' ? ['chat', 'discussion', 'discussion:legacy'] : ['chat', 'title'])
      .filter(role => !query || role.includes(query))
      .map(role => ({
        requestId: role + ':' + conversationId, sourceKind: role === 'title' ? 'title' : 'temporary',
        conversationPublicId: conversationId, hasTrace: role === 'discussion',
        modelId: 'model', providerId: 'test', providerName: '测试', displayName: conversationId,
        startedAt: 1000, finishedAt: 2500, durationMs: 1500, outcome: 'done', status: 'done',
        pricingStatus: 'unpriced', inputTokens: 18, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0,
      }));
    return { items, totalCount: items.length };
  },
  async usageRequestEventDetail({ requestId }: { requestId: string }) {
    if (requestId !== 'discussion:temp:group-0') throw Error('没有快照的记录不应请求载荷');
    return { trace: { requestId, tools: [], messages: [
      { index: 0, role: 'system', content: [{ type: 'text', text: '只为房间选择下一位发言人。' }] },
      { index: 1, role: 'user', content: [{ type: 'text', text: '{"question":"本周有几条建议？"}' }] },
    ], stats: { estimatedChars: 36 } } };
  },
  teamBotsList: () => window.piApi.chatBots(),
  teamSettings: async () => ({ engines: {}, defaultEngineId: 'pi-studio' }),
  teamHosts: async () => [],
  teamBotResources: async () => ({ engines: [{ id: 'pi-studio', available: true, protocol: 'durable', supportsChat: true }],
    hosts: [], defaults: { allowedTools: [] }, models: [], mcpServers: [], tools: [], harnesses: [], skills: [] }),
  chatBots: async () => probe.botCreates ? [{ id: weekly.botId, name: '周报助手', description: '整理周报',
    revision: 1 }] : [],
  onTeamStateChanged: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  async teamSaveBot(bot: { name: string }) {
    if (bot.name !== '周报助手') throw Error('预期使用周报模板');
    probe.botCreates++;
    for (const listener of listeners) listener({ kind: 'bot', id: weekly.botId });
    return { id: weekly.botId };
  },
  async discoverProviderModels(id: string, preview: { apiKey: string }) {
    probe.previews++;
    if (id !== 'deepseek' || preview.apiKey !== 'fixture-only') throw Error('连接失败，请核对 API Key。');
    return { models: [
      { id: 'embedding', name: '嵌入模型', capabilities: {} },
      { id: 'chat', name: '对话模型', capabilities: { chat: true } },
      { id: 'other', name: '其他模型', capabilities: { chat: true } },
    ] };
  },
  async addProvider(input: { providerId: string; initialModel: { id: string } }) {
    if (input.providerId !== 'deepseek' || input.initialModel.id !== 'chat') throw Error('未选择对话模型');
    probe.connections++;
    return { projection: { status: 'error', message: '刷新失败' } };
  },
  async refreshModels(_cwd?: string, force?: boolean) {
    if (force) return { models: await this.models() };
    probe.refreshes++;
    probe.emptyCatalog = false;
  },
  temporaryHistory: async () => [weekly, ...groups],
  async chatMemory(input: ChatMemoryRequest) {
    if (input.botId !== weekly.botId || input.chatId !== weekly.id) throw Error('本次读取超出示例 Bot 范围');
    if (input.action === 'save') {
      if (input.revision !== memory.revision) throw Error('记忆版本已更新');
      Object.assign(probe, { saved: input });
      memory.items.push({ id: 'pref', text: input.text, updatedAt: Date.now(),
        sourceChatId: input.chatId, sourceRequestId: input.sourceRequestId });
      memory.revision++;
    }
    return structuredClone(memory);
  },
  async temporaryArchive() { await archiveResult.promise; return { archived: true }; },
  async temporaryDelete() {},
  async models() {
    if (catalogRead) await catalogRead;
    return { models: probe.emptyCatalog ? [] : [
      { id: model.modelRef, provider: 'test', providerName: '示例来源', model: 'model', name: model.label },
      { id: 'test/text', provider: 'test', providerName: '示例来源', model: 'text', name: '纯文字模型' },
    ] };
  },
  async temporaryRead(id: string) {
    if (id === 'rich-replies') return { id, modelRef: model.modelRef, messages: [
      { ...messages[0], content: [{ type: 'text', text: '能把这周收到的意见和下一步行动整理一下吗？'.repeat(4) }] },
      { ...messages[1], content: [{ type: 'thinking', thinking: '核对建议的数量。' }, { type: 'text', text: '本周共收到 12 条建议，其中 2 条正在回访。'.repeat(5) }] },
      { ...messages[2], content: [{ type: 'text', text: '列个表格和示例吧。' }] },
      { ...messages[3], content: [{ type: 'text', text:
        '| 分类 | 数量 |\n|---|---|\n| 回访 | 2 |\n\n~~~js\nconst example = "' + 'abc'.repeat(60) + '";\n~~~' }] },
    ] };
    const group = groups.find(row => row.id === id);
    if (group) return { ...group, modelRef: model.modelRef, messages: [
      { ...messages[0], chatRequestId: 'q1', chatRecipients: [editor, reviewer], content: [{ type: 'text', text: '核对本周建议' }] },
      { ...messages[1], chatRequestId: 'q1', chatSpeaker: editor,
        content: [{ type: 'text', text: '本周收到 **12** 条建议，见[详情](https://example.com/hidden-note)。待定 \x602\x60 条。' }] },
      { ...messages[3], chatRequestId: 'q1', chatSpeaker: reviewer, content: [{ type: 'thinking', thinking: '', redacted: true }, { type: 'text', text: '其中 2 条建议待回访。' }] },
      { ...messages[4], chatRequestId: 'q2', chatRecipients: [editor], content: [{ type: 'text', text: 'hello，下一步呢？' }] },
      { ...messages[5], chatRequestId: 'q2', chatSpeaker: editor, content: [{ type: 'text', text: '下周回访。' }] },
    ] };
    if (id === weekly.id) return { ...weekly, modelRef: model.modelRef, messages: [
      { ...messages[0], chatRequestId: 'request-1', textFiles: [{ name: '素材.txt', text: '五月第一周工作' }] },
      { ...messages[1], content: [{ type: 'thinking', thinking: 'Review the weekly notes.' }, ...messages[1].content] },
    ] };
    if (id === 'missing' && probe.failRead) {
      probe.failRead = false;
      throw Error('加载失败 ' + 'record'.repeat(24));
    }
    return { id, modelRef: id === 'missing' ? 'test/removed' : model.modelRef, messages,
      mountedPlugins: ['整理文稿和审阅长名称插件', '会议记录', '发布计划'].map((name, i) => ({ id: String(i), name })) };
  },
  async temporaryModel(choice?: { modelRef?: string; botId?: string; chatId?: string }) {
    if (probe.emptyCatalog || (choice?.botId && probe.offlineBot && !choice.modelRef)) throw Error('请选择一个已配置的模型');
    if (choice?.chatId === 'missing' && choice.modelRef === 'test/text') throw Error('聊天记录中有图片，请选用支持图片的模型。');
    if (choice?.modelRef === 'test/removed') throw Error('原模型已移除');
    return model;
  },
  async temporaryCompact(id: string) { probe.compressed.push(id); return 'skipped'; },
  onExtensionsChanged: () => () => {},
  async temporarySetSettings(input: unknown) { return input; },
  async temporaryComposerResources({ botId }: { botId?: string }) {
    return { capabilities: [
      { type: 'skill', id: 'summary', name: botId ? '周报摘要' : '整理摘要', description: '概括文章', source: '个人技能' },
      { type: 'mcp-server', id: 'notes', name: '笔记', description: '本地笔记', source: '个人' },
      { type: 'mcp', id: 'notes-search', serverId: 'notes', server: '笔记', name: '查询笔记', description: '查询', source: '个人' },
    ] };
  },
  async temporaryPrompt(input: typeof probe.sent[number]) {
    probe.sent.push(input);
    throw Error('模拟发送失败');
  },
} });

function Scratch() {
  const history = useTemporaryHistory(true);
  const [setup, setSetup] = useState(0);
  const onManage = () => { probe.emptyCatalog = false; setSetup(previous => previous + 1); };
  const { open, activeId, startNew, archive, remove, resumeDraft } = history;
  Object.assign(probe, { open, startNew, archive, remove, resumeDraft, activeId,
    roomProgress() {
      const members = [editor, { ...reviewer, name: '资料研究', work: { title: '核对复现步骤', from: editor.name } }, { id: 'review', name: '代码审阅' }];
      const start = Date.now() - 8000;
      const chatRequestId = 'room-progress';
      updateTemporary(activeId, {
        group: { members, revision: 1 }, run: 2, busy: true, recipientIds: undefined, draft: '',
        speaking: { speaker: members[1], index: 2, total: members.length },
        messages: [
          { role: 'user', timestamp: start, chatRequestId, chatRecipients: members,
            content: [{ type: 'text', text: '发布前还有哪些事要确认？' }] },
          { role: 'assistant', timestamp: start + 1000, chatRequestId, chatSpeaker: editor, model: '示例模型',
            content: [{ type: 'text', text: '本周收到 12 条建议，已经处理了 10 条。剩下两条都和导出有关，请 @资料研究 核对复现步骤。' }] },
          { role: 'assistant', timestamp: start + 5000, chatRequestId, chatSpeaker: members[1], model: '示例模型', streaming: true,
            content: [{ type: 'text', text: '可以复现。导出时，行内代码 `@周报编辑` 和链接 [@周报编辑](https://example.com) 都被当成了点名。\n\n请 @代码审阅 看一下解析逻辑。' }] },
        ],
      });
    },
    replyPhase(phase: 'wait' | 'thinking' | 'text' | 'long' | 'next' | 'review' | 'summary' | 'disputed' | 'done') {
      const chat = peekTemporary(activeId)!;
      const timestamp = chat.messages[0]?.chatRequestId === 'in-flight' ? chat.messages[0].timestamp! : Date.now() - 3000;
      const selected = chat.group?.members[1];
      const summary = phase === 'summary' || phase === 'disputed';
      const speaker = phase === 'review' ? undefined : selected && summary
        ? { ...selected, summary: true, disagreement: phase === 'disputed' } : selected;
      updateTemporary(activeId, {
        busy: phase !== 'done',
        run: 1,
        choosing: phase === 'next' ? 2 : phase === 'review' ? 1 : undefined,
        reviewing: phase === 'review',
        considering: phase === 'review' ? chat.group?.members.slice(0, 2).map(member => member.id) : undefined,
        speaking: speaker && phase !== 'next' && phase !== 'done' ? { speaker, index: 1 } : undefined,
        messages: [
          { role: 'user', timestamp, chatRequestId: 'in-flight', chatRecipients: speaker ? [speaker] : undefined,
            content: [{ type: 'text', text: '帮我整理今天的讨论。' }] },
          ...phase === 'wait' || phase === 'review' ? [] : [{
            role: 'assistant' as const, timestamp: timestamp + 1000, chatSpeaker: speaker,
            streaming: phase === 'thinking' || phase === 'text' || phase === 'long' || summary,
            chatRequestId: 'in-flight', content: phase === 'thinking'
              ? [{ type: 'thinking' as const, thinking: '核对发言顺序。' }]
              : [{ type: 'text' as const, text: phase === 'long' ? '今天讨论了两个问题。'.repeat(180) : '今天讨论了两个问题。' }],
          }],
        ],
      });
    },
  });
  return <ChatSettingsShell history={history}><div className="app">
    <div className="spatial-shell">
      <div className="spatial-stage" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <ChatFixtureHeader />
        <div className="spatial-body">
          <div className="spatial-scratch">
            <main className="main shell-canvas temporary-main-canvas">
              <ModelPickerContext.Provider value={{ models: [], quotaProviders: [], onManage }}>
                <TemporaryChat key={activeId + setup} id={activeId} layoutReady />
              </ModelPickerContext.Provider>
            </main>
          </div>
        </div>
        <PanelOutlet />
      </div>
    </div>
  </div></ChatSettingsShell>;
}
createRoot(document.getElementById('root')!).render(<ToastProvider><PanelProvider><Scratch /></PanelProvider></ToastProvider>);
