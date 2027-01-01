import { createRoot } from 'react-dom/client';
import { ReplyMarkdown } from '../../../web/src/features/conversation/transcript/ReplyMarkdown';
import { preloadMarkdownHighlighter, preloadMarkdownRenderer } from '../../../web/src/shared/markdown/Markdown';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

const root = createRoot(document.getElementById('root')!);
// Exercise a follow-up after a previous response has loaded the highlighter.
Promise.all([preloadMarkdownRenderer(), preloadMarkdownHighlighter()]).then(() => {
  Object.assign(window, {
    renderReply: (text: string, streaming: boolean) => root.render(
      <main style={{ width: 550, display: 'flow-root' }}>
        <ReplyMarkdown streaming={streaming}>{text}</ReplyMarkdown>
      </main>,
    ),
  });
});
