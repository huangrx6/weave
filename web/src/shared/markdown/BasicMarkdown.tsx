import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { copyMarkdownSource } from './markdown-copy';

// Keep this fallback independent of the enhanced renderer and its plugins.
// Without the host's link and media handlers, display only their labels.
const components: Components = {
  a: ({ children }) => <>{children}</>,
  img: ({ alt }) => <>{alt}</>,
  table: ({ children }) => (
    <div className="markdown-table-scroll" tabIndex={0} role="region" aria-label="表格">
      <table>{children}</table>
    </div>
  ),
};

export default function BasicMarkdown({ children }: { children: string }) {
  return (
    <div className="markdown" onCopy={event => copyMarkdownSource(event, children)}>
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{children}</ReactMarkdown>
    </div>
  );
}
