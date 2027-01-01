// Browser-only component fixture. No host, IPC, microphone or model access.
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUp, Ellipsis, Mic, Paperclip, Sparkles } from 'lucide-react';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/speech/styles/inline-dictation.css';
import '../../../web/src/features/team/styles/team-composer.css';
import '../../../web/src/features/temporary-chat/styles/temporary-chat-canvas.css';
import { ComposerFileAttachment } from '../../../web/src/features/conversation/composer/ComposerFileAttachment';
import { InlineDictationContent } from '../../../web/src/features/speech/InlineDictationBar';
import { ContextUsageChip } from '../../../web/src/features/conversation/composer/ContextUsageChip';
import { useAttachmentDrop } from '../../../web/src/features/conversation/composer/useAttachmentDrop';
import { AttachmentStrip } from '../../../web/src/features/conversation/composer/AttachmentStrip';
import { ComposerEditor, type ComposerEditorHandle } from '../../../web/src/features/conversation/composer/ComposerEditor';
import { captureDictationTarget, deliverDictatedText } from '../../../web/src/shared/lib/dictation/target-router';

const commands = new Set<string>();

function Example() {
  const [preview, setPreview] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [pending, setPending] = useState(false);
  const [requests, setRequests] = useState(0);
  const [used, setUsed] = useState(86000);
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [chat, setChat] = useState(false);
  const [draft, setDraft] = useState('原文，。');
  const editor = useRef<ComposerEditorHandle>(null);
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const drop = useAttachmentDrop(host, 'fixture', false);
  return <main className={chat ? 'temporary-chat is-empty' : ''}
    style={{ height: '100%', padding: 25, display: 'flex', flexDirection: 'column', justifyContent: 'end' }}>
    <div hidden={chat}>
      <button onClick={() => { setChat(true); setDraft(''); }}>聊天输入框</button>
      <button onClick={() => setPreview('请帮我把今天讨论的内容整理成一份会议记录')}>实时</button>
      <button onClick={() => setPreview('请整理讨论记录'.repeat(20) + '最后几个字')}>长句</button>
      <button onClick={() => { setPreview(''); setTranscribing(false); }}>轻声</button>
      <button onClick={() => setUsed(463)}>小用量</button>
      <button onClick={() => setUsed(86000)}>正常用量</button>
      <button onClick={() => setPending(false)}>无新读数</button>
      <button onClick={() => { setPending(false); setUsed(31000); }}>新读数</button>
      <button onClick={() => {
        editor.current!.focus();
        editor.current!.setSelectionRange(3, 3);
        const target = captureDictationTarget({ preferElement: editor.current!.element });
        void deliverDictatedText(target, '整理讨论记录');
      }}>写入</button>
      <button onClick={() => {
        editor.current!.focus();
        editor.current!.setSelectionRange(3, 3);
        const target = captureDictationTarget({ preferElement: editor.current!.element });
        host.current!.dataset.dictating = 'processing';
        void deliverDictatedText(target, '第一行\n第二行👩‍💻');
        requestAnimationFrame(() => { delete host.current!.dataset.dictating; });
      }}>跨行</button>
    </div>
    <div ref={host} data-requests={requests} className={chat || used === 463 ? 'composer temporary-composer' : 'weave-composer'}
      style={{ width: '100%' }}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        const names = Array.from(event.dataTransfer.files, file => file.name);
        drop(event, async () => setFiles(old => old.concat(names)));
      }}>
      {!chat && <InlineDictationContent hasExistingText={false} dictation={{
        phase: transcribing ? 'transcribing' : 'listening_toggle',
        preview, realtime: Boolean(preview), elapsedMs: 3200, shortcutLabel: 'Fn', levels: [.005, .012, .007],
        stopAndCommit: () => setTranscribing(true), cancelDictation: () => setPreview(''), skipAiCleanup: () => {},
      }} />}
      {!!files.length && <AttachmentStrip className="composer-attachments">{files.map(name =>
        <ComposerFileAttachment key={name} file={{ name, path: '', mime: '' }}
          onRemove={() => setFiles(old => old.filter(item => item !== name))} />)}</AttachmentStrip>}
      <ComposerEditor className={chat ? '' : 'weave-composer-editor'} ref={editor} value={draft} onChange={setDraft}
        scope="fixture" commandNames={commands} placeholder="输入消息..." />
      {chat ? <div className="composer-bar">
        <div className="composer-left">{[Paperclip, Ellipsis, Sparkles].map((Icon, i) =>
          <button className="composer-attach-button" key={i}><Icon /></button>)}</div>
        <div className="composer-right"><button className="composer-mic-button"><Mic /></button>
          <button className="send-button" disabled><ArrowUp /></button></div>
      </div> : <button ref={button} onClick={() => setOpen(true)}>查看用量</button>}
      <ContextUsageChip open={open} onOpenChange={setOpen} opener={button} compacting={pending}
        usage={{ usedTokens: used, contextWindow: used === 463 ? 1000000 : 100000, percent: used === 463 ? 0 : used / 1000 }}
        disabled={pending} disabledReason={pending ? '正在压缩上下文' : undefined} policy={null}
        onCompact={() => { setRequests(n => n + 1); setPending(true); }} />
      {!chat && <button className="thread-model-trigger" disabled={pending}>模型</button>}
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Example />);
