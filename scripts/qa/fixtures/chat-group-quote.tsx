// Standalone visual fixture. No chat store, host, model or development data.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/temporary-chat/styles/temporary-chat-canvas.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GroupQuote } from '../../../web/src/features/temporary-chat/GroupQuote';

const excerpt = {
  requestId: 'original',
  speakerId: 'editor',
  speakerName: '周报编辑 · ' + '长名称'.repeat(24),
  text: '本周收集 12 条建议。\n' + '还需确认两条。'.repeat(22) + 'x'.repeat(120),
};

function QuoteExamples() {
  const [draft, setDraft] = useState(true);
  const [located, setLocated] = useState('');
  return <main className="temporary-chat" style={{ maxWidth: 720, margin: 'auto', padding: 12 }}>
    <div className="messages temporary-messages">
      <div data-chat-request="first">
        <GroupQuote quote={{ requestId: 'first', text: '哪两条需要确认？' }} onLocate={() => setLocated('first')} />
      </div>
      <div data-chat-request="second">
        <GroupQuote quote={excerpt} onLocate={() => setLocated('second')} />
      </div>
      <div data-chat-request="missing">
        <GroupQuote quote={{ ...excerpt, speakerName: undefined, text: '只有原文，无法跳转。' }} />
      </div>
    </div>
    <div className="composer-wrap">
      <div className="composer temporary-composer">
        {draft && <GroupQuote quote={excerpt} onLocate={() => setLocated('draft')} onRemove={() => setDraft(false)} />}
        <div className="composer-editor">请进一步说明。</div>
      </div>
    </div>
    <output>{located}</output>
  </main>;
}

createRoot(document.getElementById('root')!).render(<QuoteExamples />);
