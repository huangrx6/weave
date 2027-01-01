// Use bundled icons and public website screenshots, never personal uploads.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import icon from '../../../assets/icon.png?inline';
import lightIcon from '../../../assets/icon-light.png?inline';
import plugins from '../../../website/assets/screens/plugins-dark.png?inline';
import appearance from '../../../website/assets/screens/appearance-light.png?inline';
import { ChatMessageView } from '../../../web/src/features/conversation/transcript/ChatMessage';
import { ThreadInput } from '../../../web/src/features/team/ThreadMessages';
import { TeamRichComposer, type TeamComposerSubmitPayload } from '../../../web/src/features/team/TeamRichComposer';
import { projectRounds, roundContext } from '../../../web/src/features/team/thread-rounds';
import { ModelPickerTrigger } from '../../../web/src/features/models/ModelPickerDialog';
import { userSender } from '../../../web/src/features/team/thread-input';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import type { ChatAttachment, ChatMessage, ImageBlock } from '../../../web/src/types/chat-types';
import type { TeamThread, TeamThreadEvent, ThreadFileRef } from '../../../web/src/types/team';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/features/conversation/styles/conversation-reply.css';
import '../../../web/src/features/team/styles/team-threads.css';
import '../../../web/src/features/team/styles/collaboration-pane.css';
import '../../../web/src/features/team/styles/thread-reading.css';
import '../../../web/src/features/temporary-chat/styles/temporary-chat-canvas.css';

const cwd = '/sample';
const files: ChatAttachment[] = ['项目说明.pdf', '项目进度.xlsx', '跨平台桌面端 整体架构与模块职责梳理 正式评审稿 2026 年 12 月.docx']
  .map((name, index) => ({ name, path: '/uploads/' + name, bytes: (index + 1) * 16384, lines: 0, kind: 'file' }));
const icons = [icon, lightIcon];
const screens: ImageBlock[] = [plugins, appearance].map(url => ({
  type: 'image', mimeType: 'image/png', data: url.split(',')[1],
}));
const opened: string[] = [];
const sent: TeamComposerSubmitPayload[] = [];
const includeDraft = (window as Window & { includeDraft?: boolean }).includeDraft;
Object.assign(window, {
  probe: { opened, files, sent },
  piApi: {
    async pickAttachments() {
      return { attachments: [
        ...screens.map((image, i) => ({ kind: 'image', name: '截图' + i + '.png', data: image.data, mime: image.mimeType,
          bytes: Math.floor(image.data.length * 0.75) })),
        ...files.map(file => ({ ...file, marker: '@' + file.name })),
      ] };
    },
    async saveUpload({ name, data }: { name: string; data: string }) {
      if (atob(data) !== 'sample') throw new Error('文件内容不符');
      return { path: '/uploads/' + name, name, bytes: atob(data).length, marker: '@' + name };
    },
    async teamThreadImage(_thread: string, { assetId }: { assetId: string }) {
      if (assetId === 'missing') throw new Error('图片已移除');
      return icons[Number(assetId)];
    },
    async openWith({ source, path }: { source: string; path: string }) { opened.push(source + ':' + path); },
    async revealFile({ cwd, path }: { cwd: string; path: string }) { opened.push('reveal:' + cwd + '/' + path); },
  },
});

const prompts = {
  short: '帮我梳理整体架构',
  only: '',
  mixed: '对照这两张图，检查文档里的项目进度。',
};
const imageRefs = icons.map((_, i) => ({ assetId: String(i), alt: '图标 ' + (i + 1) }));
const missing = { assetId: 'missing', alt: '已移除的图.png' };
function ThreadRows({ member = false }: { member?: boolean }) {
  const thread = { id: member ? 'member' : 'project', workspace: cwd } as TeamThread;
  return Object.entries(prompts).map(([id, text]) => {
    const referencedFiles: ThreadFileRef[] = id === 'only'
      ? [{ kind: 'workspace', name: 'App.tsx', path: 'src/App.tsx' },
         { kind: 'workspace', name: 'docs', path: 'docs', isDirectory: true }]
      : id === 'mixed' ? files.map(({ name, path, bytes }) => ({ kind: 'attachment', name, path, ...(member ? {} : { bytes }) })) : [];
    const imageAssets = id === 'mixed' ? imageRefs
      : id === 'only' ? (member ? [missing] : [imageRefs[0], missing, imageRefs[1]]) : [];
    const event: TeamThreadEvent = { threadId: thread.id, id, kind: 'user_message', content: text,
      payload: { referencedFiles, imageAssets }, turnNo: 1, createdAt: 1, resolved: true };
    return <div key={id} data-case={id} className={`t2-msg t2-msg-user${member ? ' collab-pane-prompt' : ''}`}>
      <ThreadInput thread={thread} event={event} cwd={cwd} text={text} sender={userSender(event)}
        onOpenFile={path => opened.push('workspace:' + path)} />
    </div>;
  });
}
function TemporaryRows() {
  return Object.entries(prompts).map(([id, text]) => {
    const message: ChatMessage = { role: 'user', attachments: id === 'mixed' ? files : undefined,
      content: [...(text ? [{ type: 'text' as const, text }] : []), ...(id === 'short' ? [] : screens)] };
    return <div key={id} data-case={id}>
      <ChatMessageView message={message} onOpenFile={path => opened.push('preview:' + path)} />
    </div>;
  });
}

const transcript = projectRounds(Object.values(prompts).map((content, i): TeamThreadEvent => ({
  id: String(i), kind: 'agent_turn', threadId: 'project', turnNo: i + 1,
  content, payload: { userEventId: 'q' + i }, resolved: true, createdAt: i,
})));

function Draft() {
  const [picked, setPicked] = useState<string[] | null>(null);
  const percent = new URLSearchParams(location.search).has('warning') ? 75 : 20;
  const [text, setText] = useState(prompts.mixed);
  return <TeamRichComposer scope="sample" cwd={cwd} value={text} onChange={setText}
    memoryScope="sample" delivery={{ disabled: true, prepare: () => {} }}
    roundContext={{ cwd, transcript, context: roundContext(transcript, '', picked), showTarget: false,
      disabled: false, onChange: setPicked }}
    contextUsage={{ usage: { usedTokens: percent * 100, contextWindow: 10000, percent },
      policy: { modelRef: 'sample', contextWindow: 10000, autoCompactPercent: 80, compactAtTokens: 8000 },
      compacting: false, disabled: true, onCompact: () => {} }}
    footerExtra={<ModelPickerTrigger icon={null} label="切换模型" caption="DeepSeek V4.1 Flash" effort="max"
      open={false} onOpen={() => {}} />}
    placeholder="继续对话…" showDictation={false} onSubmit={payload => {
      sent.push(payload);
      return sent.length > 1; // First submission fails so the draft must survive.
    }} />;
}

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <main className="app">
      <div className="spatial-shell">
        <div className="spatial-stage" style={{ gridTemplateColumns: 'minmax(0, 1fr)',
          gridTemplateRows: '1.1fr 1.1fr 0.8fr' + (includeDraft ? ' 240px' : '') }}>
          <section data-chat="project" className="t2-chat-shell">
            <div className="t2-chat-feed-wrap"><div className="t2-chat-feed">
              <div className="t2-chat-feed-inner"><ThreadRows /></div>
            </div></div>
          </section>
          <section data-chat="member" className="collab-pane">
            <div className="collab-pane-body"><div className="collab-pane-scroll">
              <div className="collab-pane-feed"><ThreadRows member /></div>
            </div></div>
          </section>
          <section data-chat="temporary" className="temporary-chat">
            <div className="transcript-viewport"><div className="temporary-scroll"><div className="chat-column">
              <div className="messages temporary-messages"><TemporaryRows /></div>
            </div></div></div>
          </section>
          {includeDraft && <section data-draft=""><Draft /></section>}
        </div>
      </div>
    </main>
  </ToastProvider>,
);
