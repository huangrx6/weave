/**
 * Markdown 的实际渲染器：GFM 表格/任务列表，并按需加载代码高亮。
 *
 * 这个模块由 `Markdown.tsx` 按需加载；语法高亮器只在源码实际包含代码块时
 * 再加载。安全边界与链接行为仍由这个单一实现负责。
 */
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { quotedStrong } from './markdown-quoted-strong.ts';
import { MarkdownCodeBlock, MarkdownCodeSettings, MarkdownDiagramBlock } from './MarkdownCodeBlock';
import { safeMarkdownImageSource } from '../lib/safe-url.ts';
import rehypeLocalPaths from './rehype-local-paths.ts';
import { createRehypeMentions } from './rehype-mentions.ts';
import { MarkdownActions, MarkdownImageRenderer, MarkdownMentions } from './markdown-actions';
import { MarkdownPathLink } from './MarkdownPathLink';
import { localHrefPath } from '../files/file-path-links.ts';
import { hasMarkdownCode } from './markdown-code.ts';
import { copyMarkdownSource } from './markdown-copy';
import { splitStreamingMarkdown } from './streaming-markdown-text';
import { decodeMathCodeToken, protectMarkdownMath } from './markdown-math.ts';
import {
  loadMarkdownHighlighter,
  loadedMarkdownHighlighter,
  type MarkdownHighlighterPlugin,
} from './markdown-highlighter-loader';

type KatexApi = typeof import('katex').default;
let loadedKatex: KatexApi | null = null;
let katexPromise: Promise<KatexApi> | null = null;

function loadKatex(): Promise<KatexApi> {
  if (loadedKatex) return Promise.resolve(loadedKatex);
  if (!katexPromise) {
    katexPromise = import('katex').then((mod) => {
      loadedKatex = mod.default;
      return loadedKatex;
    });
  }
  return katexPromise;
}

const MarkdownMath = memo(function MarkdownMath({ tex, display }: { tex: string; display: boolean }) {
  const [katex, setKatex] = useState<KatexApi | null>(loadedKatex);

  useEffect(() => {
    if (katex) return;
    let active = true;
    void loadKatex()
      .then((api) => {
        if (active) setKatex(() => api);
      })
      .catch(() => {
        // Keep readable raw TeX fallback if katex chunk fails to load.
      });
    return () => { active = false; };
  }, [katex]);

  const html = useMemo(() => {
    if (!katex) return '';
    try {
      return katex.renderToString(tex, {
        output: 'mathml',
        displayMode: display,
        trust: false,
        throwOnError: false,
        maxSize: 10,
        maxExpand: 200,
        strict: 'ignore',
      });
    } catch {
      return '';
    }
  }, [katex, tex, display]);

  if (!html) {
    return (
      <span className={display ? 'md-math md-math-display is-fallback' : 'md-math md-math-inline is-fallback'}>
        {tex}
      </span>
    );
  }
  return (
    <span
      className={display ? 'md-math md-math-display' : 'md-math md-math-inline'}
      // Safe: rendered by KaTeX with output: 'mathml' and trust: false.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

/** Stable plugin lists — ReactMarkdown re-parses the tree when these array identities change. */
const MARKDOWN_REMARK_PLUGINS = [remarkGfm, () =>
  (tree: import('mdast').Root, file: { toString(): string }) => quotedStrong(tree, file.toString())];
const MARKDOWN_REHYPE_BASE = [rehypeLocalPaths];

function markdownUrl(url: string, key: string) {
  if (key === 'src') {
    if (/^data:image\//i.test(url)) return safeMarkdownImageSource(url);
    // Local workspace images are resolved by the conversation's preview component.
    if (/^[a-z]:[\\/]/i.test(url)) return url;
  }
  return defaultUrlTransform(url);
}

const InsideMarkdownLink = createContext(false);
const MarkdownCodeMode = createContext<'source' | 'live' | 'ready'>('ready');
const MarkdownPartOffset = createContext(0);

const MarkdownPre: NonNullable<Components['pre']> = ({ node, children, ...props }) => {
  const mode = useContext(MarkdownCodeMode);
  const offset = useContext(MarkdownPartOffset) + (node?.position?.start.offset ?? 0);
  if (mode === 'source') return <pre {...props} className="markdown-source-pre">{children}</pre>;
  const code = node?.children?.find((child) => child.type === 'element' && child.tagName === 'code');
  const className = (code && 'properties' in code ? code.properties?.className : undefined) as string[] | undefined;
  const language = (className ?? []).find((name) => name.startsWith('language-'))?.slice('language-'.length) ?? '';
  const pre = <pre {...props}>{children}</pre>;
  // Only settled Markdown goes through layout. Incomplete live fences stay readable.
  if (mode === 'ready' && /^(mermaid|mmd)$/i.test(language) && code?.type === 'element') {
    const source = code.children.map(child => child.type === 'text' ? child.value : '').join('');
    return <MarkdownDiagramBlock key={source} language={language} source={source} offset={offset}>{pre}</MarkdownDiagramBlock>;
  }
  return <MarkdownCodeBlock key={offset} language={language} offset={offset}>{pre}</MarkdownCodeBlock>;
};

/**
 * 自定义渲染规则。放在模块作用域：ReactMarkdown 每次 render 都新建
 * components 会导致所有节点重挂载，流式输出时会明显掉帧。
 */
const components: Components = {
  mark({ node, children, className, ...props }) {
    const mentions = useContext(MarkdownMentions);
    if (mentions && className === 'tr-inline-mention' && typeof children === 'string') {
      const onClick = mentions.action(children.slice(1));
      const label = <span className="ref-chip-label">{children}</span>;
      return onClick
        ? <button type="button" className="ref-chip is-mention" title={'点名 ' + children} onClick={onClick}>{label}</button>
        : <span className="ref-chip is-mention">{label}</span>;
    }
    return <span {...props} className={className}>{children}</span>;
  },
  table({ node, children, ...props }) {
    return <div className="markdown-table-scroll" tabIndex={0} role="region" aria-label="表格">
      <table {...props}>{children}</table>
    </div>;
  },
  th({ node, children, ...props }) {
    return <th {...props}><span className="markdown-cell">{children}</span></th>;
  },
  td({ node, children, ...props }) {
    return <td {...props}><span className="markdown-cell">{children}</span></td>;
  },
  a({ href, children, node, ...props }) {
    const actions = useContext(MarkdownActions);
    const content = <InsideMarkdownLink.Provider value>{children}</InsideMarkdownLink.Provider>;
    // Local paths detected by rehypeLocalPaths carry dataPath instead of a URL.
    const dataPath = (node?.properties as Record<string, unknown> | undefined)?.dataPath;
    const localPath = typeof dataPath === 'string' ? dataPath : localHrefPath(href || '');
    if (localPath) return <MarkdownPathLink path={localPath}>{content}</MarkdownPathLink>;
    // node 是 react-markdown 的 AST 节点；解构出来是为了避免它被 ...props 透传到 DOM。
    return <a {...props} href={href} onClick={(event) => {
      // 页内锚点与无链接不拦截，保持默认滚动行为。
      if (!href || href.startsWith('#')) return;
      // 先统一阻止默认导航：这是 Electron 窗口，相对链接或 file: 链接
      // 会把整个渲染进程导航走，模型输出又不可信，不能交给浏览器处理。
      event.preventDefault();
      // http(s)：宿主 openLink 走浏览器设置（工作台/系统）；无宿主时回落系统浏览器。
      if (/^https?:\/\//i.test(href)) {
        if (actions.openLink) actions.openLink(href);
        else void window.piApi.openLink(href, 'external');
      }
    }}>{content}</a>;
  },
  pre: MarkdownPre,
  code({ children, className, node: _node, ...props }) {
    if (!className && typeof children === 'string') {
      const math = decodeMathCodeToken(children);
      if (math) return <MarkdownMath tex={math.tex} display={math.display} />;
    }
    return <code {...props} className={className}>{children}</code>;
  },
  img({ src, alt, node: _node, ...props }) {
    const Renderer = useContext(MarkdownImageRenderer);
    const { cwd } = useContext(MarkdownActions);
    const linked = useContext(InsideMarkdownLink);
    if (Renderer && src) return <Renderer key={`${cwd || ''}\0${src}`} src={src} alt={alt || ''} cwd={cwd} linked={linked} />;
    const safeSrc = safeMarkdownImageSource(src);
    if (!safeSrc) return null;
    return <img {...props} src={safeSrc} alt={alt || ''} loading="lazy" referrerPolicy="no-referrer" />;
  },
};

// Memoize the parser, not a DOM container. Paragraph spacing, full selection
// and copy must see one continuous message through the final stream update.
const MarkdownPart = memo(function MarkdownPart({ source, plugins }: {
  source: string;
  plugins: Options['rehypePlugins'];
}) {
  return <ReactMarkdown urlTransform={markdownUrl} components={components}
    remarkPlugins={MARKDOWN_REMARK_PLUGINS} rehypePlugins={plugins} skipHtml>
    {source}
  </ReactMarkdown>;
});

/**
 * Markdown 渲染组件。
 *
 * @param children Markdown 源文本（流式输出时会被高频替换）
 *
 * memo 的比较对象是字符串 children，内容不变时跳过重渲染；
 * 正文会先以无高亮但完整可读的形式渲染。检测到代码块后才加载
 * rehypeHighlight；未标注语言仍会自动检测，未知语言静默跳过。
 */
export const MarkdownRenderer = memo(function MarkdownRenderer({
  children,
  codeChrome = true,
  streaming = false,
  mentionNames,
}: {
  children: string;
  codeChrome?: boolean;
  /** Live turns skip syntax highlighting until the answer settles. */
  streaming?: boolean;
  mentionNames?: readonly string[];
}) {
  const [highlighter, setHighlighter] = useState<MarkdownHighlighterPlugin | null>(loadedMarkdownHighlighter);
  const [highlighterStatus, setHighlighterStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  const mentionKey = mentionNames?.length ? mentionNames.join('\0') : '';
  const mentionPlugin = useMemo(
    () => (mentionKey && mentionNames ? createRehypeMentions(mentionNames) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mentionKey],
  );

  useEffect(() => {
    // Highlighting is deferred until the turn finishes so streaming tokens only
    // pay for GFM parse, not a second rehype pass that rebuilds every code node.
    if (streaming || highlighter || highlighterStatus !== 'idle' || !hasMarkdownCode(children)) return;
    setHighlighterStatus('loading');
    void loadMarkdownHighlighter()
      .then((plugin) => {
        setHighlighter(plugin);
        setHighlighterStatus('idle');
      })
      .catch(() => {
        // Plain Markdown remains readable when the optional chunk is unavailable.
        setHighlighterStatus('failed');
      });
  }, [children, highlighter, highlighterStatus, streaming]);

  // A previous reply may already have loaded the highlighter.
  const activeHighlighter = streaming ? null : highlighter;
  const rehypePlugins = useMemo(
    () => {
      if (!activeHighlighter && !mentionPlugin) return MARKDOWN_REHYPE_BASE;
      return [
        ...MARKDOWN_REHYPE_BASE,
        ...(mentionPlugin ? [mentionPlugin] : []),
        ...(activeHighlighter ? [activeHighlighter] : []),
      ];
    },
    [activeHighlighter, mentionPlugin],
  );

  const parts = useMemo(() => streaming ? splitStreamingMarkdown(children) : null, [children, streaming]);
  const head = parts?.frozen || children;
  // Node positions refer to the text seen by the parser, after math protection.
  const protectedHead = useMemo(() => protectMarkdownMath(head), [head]);

  return <MarkdownCodeMode.Provider value={!codeChrome ? 'source' : streaming ? 'live' : 'ready'}>
    <div className="markdown" onCopy={(event) => copyMarkdownSource(event, children)}>
      <MarkdownCodeSettings>
        <MarkdownPart source={protectedHead} plugins={rehypePlugins} />
        {parts?.frozen && <MarkdownPartOffset.Provider value={protectedHead.length}>
          <MarkdownPart source={protectMarkdownMath(parts.live)} plugins={rehypePlugins} />
        </MarkdownPartOffset.Provider>}
      </MarkdownCodeSettings>
    </div>
  </MarkdownCodeMode.Provider>;
});
