import { AppWindow, ArrowUpRight, Bot, Globe, Search, Server, SquareTerminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ExtensionUiItem } from '../../types/extension-types';
import type { RemoteHost } from '../../types/remote-hosts';
import type { ToolTab, ToolWindowRequest } from '../../types/tool-window';
import { workbenchUrl } from './control-catalog';

type Entry = { title: string; icon: ReactNode; request: ToolWindowRequest; keywords?: string };

export function WorkbenchStart({ apps, recent, hosts, pages, onOpen }: {
  apps: ExtensionUiItem[];
  recent: string[];
  hosts: RemoteHost[];
  pages: ToolTab[];
  onOpen: (request: ToolWindowRequest) => void;
}) {
  const [input, setInput] = useState('');
  const query = input.trim().toLowerCase();
  const url = workbenchUrl(input);
  const builtins: Entry[] = [
    { title: '新终端', icon: <SquareTerminal />, keywords: 'terminal shell', request: { kind: 'terminal' } },
    { title: '浏览器', icon: <Globe />, keywords: 'browser 网页', request: { kind: 'browser', newTab: true } },
  ];
  const plugin = (app: ExtensionUiItem): Entry => ({
    title: app.title, keywords: app.extensionName,
    icon: app.iconDataUrl ? <img src={app.iconDataUrl} alt="" /> : <AppWindow />,
    request: { kind: 'extension', panelId: app.id, title: app.title },
  });
  const groups: [string, Entry[]][] = [
    ['打开', builtins],
    ['继续使用', [
      ...pages.map((tab): Entry => ({
        title: tab.customTitle || tab.title || 'AI 浏览器', icon: <Bot />, keywords: 'AI 浏览器',
        request: { kind: 'browser', tabId: tab.id },
      })),
      ...recent.flatMap(id => apps.filter(item => item.id === id).map(plugin)),
    ]],
    ['应用', apps.filter(item => !recent.includes(item.id)).map(plugin)],
    ['远程终端', hosts.map((host): Entry => ({
      title: host.name, icon: <Server />, keywords: '远程终端 ssh',
      request: { kind: 'terminal', remoteHostId: host.id, title: host.name },
    }))],
  ];
  const results = groups.map(([label, entries]) => ({
    label, entries: entries.filter(item => (item.title + ' ' + (item.keywords || '')).toLowerCase().includes(query)),
  })).filter(section => section.entries.length);
  const first = results[0]?.entries[0]?.request;
  return <div className="rw-start" aria-label="新标签页">
    <div className="rw-start-inner">
      <form className="rw-start-search" onSubmit={event => {
        event.preventDefault();
        if (url) onOpen({ kind: 'browser', newTab: true, url });
        else if (first && query) onOpen(first);
      }}>
        <Search size={16} aria-hidden="true" />
        <input aria-label="搜索工具或输入网址" placeholder="搜索工具或输入网址" value={input}
          spellCheck={false} onChange={e => setInput(e.target.value)} />
        {url && <button type="submit" aria-label="打开网址"><ArrowUpRight size={16} /></button>}
      </form>
      {!url && !results.length && <p role="status">没有匹配的工具或应用</p>}
      {results.map(({ label, entries }) => <section className="rw-start-section" key={label} aria-label={label}>
        <h3>{label}</h3>
        <div className="rw-start-grid" data-list={label === '继续使用' || undefined}>
          {entries.map(({ title, icon, request }, index) => (
            <button key={index} type="button" className="rw-start-card" title={title} onClick={() => onOpen(request)}>
              <span aria-hidden="true">{icon}</span>
              <strong>{title}</strong>
              {request.kind === 'browser' && request.tabId && <small>AI 网页</small>}
            </button>
          ))}
        </div>
      </section>)}
    </div>
  </div>;
}
