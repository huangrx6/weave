import { createContext, lazy, Suspense, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Check, CircleAlert, CodeXml, Copy, Workflow, WrapText } from 'lucide-react';
import { MarkdownCodeDisclosure } from './markdown-actions';
import { Disclosure } from '../ui/useDisclosure';
import { ReplyCard, ReplyCardMark, ReplyCardToggle } from '../ui/ReplyCard';
import { diagramTheme, renderDiagram, type DiagramImage } from './markdown-diagram';

// A live fence can move into the stable prefix, then back into the complete
// document. Keep user choices with this reply, independent of those remounts.
const CodeToggles = createContext<{ flags: Record<string, boolean>; toggle: (key: string) => void } | null>(null);
export function MarkdownCodeSettings({ children }: { children: ReactNode }) {
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const toggles = useMemo(() => ({
    flags,
    toggle: (key: string) => setFlags(previous => ({ ...previous, [key]: !previous[key] })),
  }), [flags]);
  return <CodeToggles.Provider value={toggles}>{children}</CodeToggles.Provider>;
}

/**
 * 代码块外壳：语言标签、换行与复制。文件源码视图会关闭这层 chrome，保留同一套
 * Markdown/高亮解析，但把代码直接铺在编辑器式的内容面上。
 *
 * 代码块本身仍由 `<pre><code>` 承担，这里只加一层 chrome；语言从
 * rehype 挂在 code 上的 `language-*` class 里取。换行仅影响排版，不改变复制原文。
 */
type CodeProps = { language: string; offset: number; children: ReactNode };

export function MarkdownCodeBlock({ language, offset, children, controls, preview }: CodeProps & {
  controls?: ReactNode;
  preview?: ReactNode;
}) {
  const disclosure = useContext(MarkdownCodeDisclosure);
  const codeId = useId();
  const title = disclosure?.get(language.toLowerCase());
  const { flags, toggle } = useContext(CodeToggles)!;
  const expandedKey = offset + ':' + language + ':expanded';
  const wrapKey = offset + ':' + language + ':wrap';
  const expanded = !!flags[expandedKey];
  const collapsed = !!title && !expanded;
  const wrap = !!flags[wrapKey];
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  const label = result === 'copied' ? '已复制' : result === 'failed' ? '复制失败，请手动选择代码' : '复制' + (title || '代码');
  const CopyIcon = result === 'copied' ? Check : result === 'failed' ? CircleAlert : Copy;
  const actions = <>
    {controls}
    {!collapsed && !preview && <button
      type="button"
      className="markdown-code-wrap reply-card-icon-action"
      aria-label="代码自动换行"
      aria-pressed={wrap}
      title={wrap ? '关闭自动换行' : '自动换行'}
      onClick={() => toggle(wrapKey)}
    ><WrapText aria-hidden="true" /></button>}
    {!collapsed && <button
      type="button"
      className={`markdown-code-copy reply-card-icon-action${result ? ' is-' + result : ''}`}
      aria-label={label}
      title={label}
      onClick={async (event) => {
        const text = event.currentTarget.closest('.markdown-code')?.querySelector('pre')?.textContent ?? '';
        try {
          await navigator.clipboard.writeText(text);
          setResult('copied');
        } catch {
          setResult('failed');
        }
      }}
    ><CopyIcon aria-hidden="true" /></button>}
  </>;
  if (title) return <ReplyCard className="markdown-code" tone="info" data-wrap={wrap || undefined}>
    <ReplyCardToggle className="markdown-code-toggle" barClassName="markdown-code-bar"
      title={title} icon={<ReplyCardMark name="handoff" />} expanded={expanded} controls={codeId}
      aria-label={(expanded ? '收起' : '查看') + title}
      meta={collapsed ? 'JSON' : undefined}
      actions={expanded && actions} onClick={() => toggle(expandedKey)} />
    <Disclosure id={codeId} open={expanded}>{children}</Disclosure>
  </ReplyCard>;
  return <div className="markdown-code" data-wrap={wrap || undefined} data-preview={!!preview || undefined}>
    <div className="markdown-code-bar">
      <span className="markdown-code-language" title={language || undefined}>{language || 'text'}</span>
      {actions}
    </div>
    {preview}
    {children}
  </div>;
}

const DiagramPreview = lazy(() => import('./MarkdownDiagramPreview'));

export function MarkdownDiagramBlock({ source, language, offset, children }: CodeProps & { source: string }) {
  const [image, setImage] = useState<DiagramImage | null>();
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    let generation = 0;
    let current: DiagramImage | undefined;
    const draw = async () => {
      const id = ++generation;
      try {
        const next = await renderDiagram(source, root.dataset.theme === 'dark', diagramTheme(getComputedStyle(root)));
        if (id !== generation) {
          URL.revokeObjectURL(next.src);
          return;
        }
        if (current) URL.revokeObjectURL(current.src);
        current = next;
        setImage(next);
      } catch {
        if (id === generation) setImage(null);
      }
    };
    const observer = new MutationObserver(draw);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    void draw();
    return () => {
      generation++;
      observer.disconnect();
      if (current) URL.revokeObjectURL(current.src);
    };
  }, [source]);

  const toggle = showCode ? '查看图表' : '查看源码';
  const controls = image && <button type="button" title={toggle} aria-label={toggle} onClick={() => setShowCode(!showCode)}>
    {showCode ? <Workflow aria-hidden /> : <CodeXml aria-hidden />}
  </button>;
  const preview = !showCode && (image === undefined
    ? <div className="markdown-diagram-loading" role="status">正在绘制图表…</div>
    : image && <button className="markdown-diagram" type="button" title="放大图表" aria-label="放大图表" onClick={() => setZoom(true)}>
        <img {...image} alt="Mermaid 图表" onError={() => setImage(null)} />
      </button>);
  return <>
    <MarkdownCodeBlock language={language} offset={offset} controls={controls} preview={preview}>
      {image === null && <div className="markdown-diagram-error">图表无法渲染，已显示源码</div>}
      {children}
    </MarkdownCodeBlock>
    {zoom && image && <Suspense fallback={null}>
      <DiagramPreview image={image} onClose={() => setZoom(false)} />
    </Suspense>}
  </>;
}
