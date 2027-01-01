/**
 * Stable Markdown entry point backed by a deferred renderer chunk.
 *
 * The plain source is painted while the chunk loads, so a conversation keeps its
 * content and approximate height instead of showing an empty skeleton. If the
 * local chunk cannot load, the same readable plain text becomes the permanent
 * fallback without taking down the app shell or composer.
 */
import { Component, Suspense, lazy, memo, type ReactNode } from 'react';
import { LoadingState } from '../ui/LoadingState';
import { loadMarkdownHighlighter } from './markdown-highlighter-loader';
import { copyMarkdownSource } from './markdown-copy';
import { useStreamingMarkdownText } from './streaming-markdown-text';

export function preloadMarkdownRenderer() {
  return import('./MarkdownRenderer');
}

export function preloadMarkdownHighlighter() {
  return loadMarkdownHighlighter();
}

const LazyMarkdownRenderer = lazy(async () => {
  const module = await preloadMarkdownRenderer();
  return { default: module.MarkdownRenderer };
});
const BasicMarkdown = lazy(() => import('./BasicMarkdown'));

export class MarkdownBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Files have an explicit source tab. Never pass source text off as a preview. */
export const MarkdownDocument = memo(function MarkdownDocument({ children }: { children: string }) {
  const fallback = (
    <MarkdownBoundary fallback={<p role="alert">无法渲染 Markdown，请切换到「源码」查看文件。</p>}>
      <BasicMarkdown>{children}</BasicMarkdown>
    </MarkdownBoundary>
  );
  return (
    <Suspense fallback={<LoadingState variant="section">正在渲染 Markdown…</LoadingState>}>
      <MarkdownBoundary fallback={fallback}>
        <LazyMarkdownRenderer>{children}</LazyMarkdownRenderer>
      </MarkdownBoundary>
    </Suspense>
  );
});

type MarkdownProps = {
  children: string;
  codeChrome?: boolean;
  /** While true, parse updates are coalesced so long streaming answers stay smooth. */
  streaming?: boolean;
  /** Optional list of `@Name` mention targets to highlight inside Markdown prose. */
  mentionNames?: readonly string[];
};

export const Markdown = memo(function Markdown({
  children,
  codeChrome = true,
  streaming = false,
  mentionNames,
}: MarkdownProps) {
  const text = useStreamingMarkdownText(children, streaming);
  const plain = (busy = false) => (
    <div className="markdown markdown-plain" aria-busy={busy || undefined} onCopy={(event) => copyMarkdownSource(event, text)}>{text}</div>
  );
  return (
    <MarkdownBoundary fallback={plain()}>
      <Suspense fallback={plain(true)}>
        <LazyMarkdownRenderer codeChrome={codeChrome} streaming={streaming} mentionNames={mentionNames}>{text}</LazyMarkdownRenderer>
      </Suspense>
    </MarkdownBoundary>
  );
});
