// Isolated rendering only. No Electron, provider, project or chat database.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import { createRoot } from 'react-dom/client';
import { StrictMode, useEffect } from 'react';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { TitleHints } from '../../../web/src/shared/ui/TitleHints';
import { TemporaryChat } from '../../../web/src/features/temporary-chat/TemporaryChat';
import { ChatFixtureHeader, ChatSettingsShell } from './chat-settings-shell';
import { useChatSpace } from '../../../web/src/features/temporary-chat/chat-space-context';
import { TemporaryHistoryList } from '../../../web/src/features/temporary-chat/TemporaryHistoryList';
import { useTemporaryHistory } from '../../../web/src/features/temporary-chat/useTemporaryHistory';
import { loadTemporaryRecord, peekTemporary, temporaryState } from '../../../web/src/features/temporary-chat/temporary-chat-store';
import { createEmptyModelSelection } from '../../../web/src/types/model-types';

const bots = ['校对', '作者', '读者', '研究', '插画', '编辑', '远程', '长名称'.repeat(25)].map((name, i) =>
  ({ name, id: String(i), description: name + '负责相应环节', unavailable: name === '远程' ? '远程' : '',
    pinned: name === '校对', revision: 1 }));
const history = [
  { id: 'old', title: '普通聊天', updatedAt: 0 },
  { id: 'writer', title: '作者私聊', botId: '1', updatedAt: Date.now() - 600_000 },
  ...Array.from({ length: 12 }, (_, i) => ({
    id: 'research-' + i, title: i ? '研究笔记 ' + (i + 1) : '研究笔记 · ' + '跨团队访谈与需求分析'.repeat(6),
    botId: '3', updatedAt: Date.now() - (i + 1) * 3600_000,
  })),
];
const listeners = new Set<(event: { kind: string; id: string }) => void>();
const probe = { fail: false, history, bots, peekTemporary, disableBot(id: string, disabled = true) {
  bots.find(bot => bot.id === id)!.unavailable = disabled ? '已停用' : '';
  for (const listener of listeners) listener({ kind: 'bot', id });
} };
const model = createEmptyModelSelection();

Object.assign(window, { probe, piApi: {
  platform: 'darwin', onTemporary: () => () => {},
  onTeamStateChanged: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  temporaryHistory: async () => structuredClone(history),
  temporarySetSettings: async ({ settings }) => settings,
  temporaryRead: async id => ({ ...history.find(item => item.id === id), messages: id === 'old'
    ? [{ role: 'user', timestamp: 12, content: [{ type: 'text', text: '普通聊天的原文' }] }] : [] }),
  temporaryPin: async ({ id, pinned }) => {
    const row = history.find(item => item.id === id)!;
    Object.assign(row, { pinnedAt: pinned ? Date.now() : undefined });
    return structuredClone(row);
  },
  temporaryArchive: async (id, archived) => {
    const row = history.find(item => item.id === id)!;
    Object.assign(row, { archived });
    return structuredClone(row);
  },
  temporaryModel: async () => model, temporaryClose: async () => {},
  teamBotsList: () => window.piApi.chatBots(),
  teamSettings: async () => ({ engines: {}, defaultEngineId: 'pi-studio' }),
  teamHosts: async () => [],
  teamBotResources: async () => ({ engines: [{ id: 'pi-studio', available: true, protocol: 'durable', supportsChat: true }],
    hosts: [], defaults: { allowedTools: [] }, models: [], mcpServers: [], tools: [], harnesses: [], skills: [] }),
  chatBots: async () => structuredClone(bots),
  onExtensionsChanged: () => () => {},
  temporaryComposerResources: async () => ({ tools: [], mcp: [], capabilities: [] }),
  chatBotResources: async () => ({
    toolProfiles: [{ id: 'writing', name: '写作工具' }],
    permissionProfiles: [{ id: 'review', name: '操作前确认' }],
    skills: [{ id: 'digest', name: '整理要点' }], mcpServers: ['文档查询'],
    models: [], tools: [], harnesses: [], defaults: {},
  }),
  chatBotUsage: async () => ({ chats: 0, memories: 0, rooms: [] }),
  teamSaveBot: async input => {
    bots.unshift({ ...input, ...input.chat, id: 'new-bot', revision: 1 });
    for (const listener of listeners) listener({ kind: 'bot', id: 'new-bot' });
    return bots[0];
  },
  chatGroupCreate: async ({ title, memberIds }) => {
    if (probe.fail) throw Error('暂时无法创建房间');
    const group = { revision: 1, members: memberIds.map(id => bots.find(bot => bot.id === id)) };
    const saved = { id: 'group-' + history.length, title: title || '测试房间', group, updatedAt: 0 };
    history.unshift(saved);
    return structuredClone(saved);
  },
  chatGroupUpdate: async ({ id, revision, memberIds }) => {
    const row = history.find(item => item.id === id);
    Object.assign(row, { group: { revision: revision + 1, members: memberIds.map(id => bots.find(bot => bot.id === id)) } });
    return structuredClone(row);
  },
} });

function QuoteButton() {
  const { quote } = useChatSpace();
  return <button onClick={() => quote('要引用的文字')}>引用</button>;
}

function Picker() {
  const history = useTemporaryHistory(true);
  const { activeId, startNew, open } = history;
  useEffect(() => {
    temporaryState(activeId, model);
    void loadTemporaryRecord(activeId);
  }, [activeId]);
  return <ChatSettingsShell history={history}>
    <div className="app">
      <div className="spatial-shell" style={{ display: 'flex', alignItems: 'stretch', height: '100vh' }}>
        <aside className="studio-sidebar" data-rail="scratch" style={{ width: 244 }}>
          <div className="studio-sidebar-content">
            <TemporaryHistoryList onNew={() => startNew()} onOpen={open} />
          </div>
        </aside>
        <main className="main shell-canvas temporary-main-canvas">
          <ChatFixtureHeader actions={<QuoteButton />} />
          {history.current?.group && <TemporaryChat key={activeId} id={activeId} layoutReady />}
        </main>
      </div>
    </div>
  </ChatSettingsShell>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><TitleHints /><Picker /></ToastProvider></StrictMode>);
