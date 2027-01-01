import { AppWindow, ArrowUpRight, Bot, FolderOpen, Globe, Search, Server, SquareTerminal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ExtensionUiItem } from '../../types/extension-types';
import type { RemoteHost } from '../../types/remote-hosts';
import type { ToolTab, ToolWindowRequest } from '../../types/tool-window';
import { pluginPanelIcon } from '../../shared/ui/PluginMark';
import { workbenchUrl } from './control-catalog';

type Entry = { title: string; icon: ReactNode; open: () => void; keywords?: string; hint?: string };

export function WorkbenchStart({ apps, recent, hosts, pages, onOpen, onOpenFiles }: {
  apps: ExtensionUiItem[];
  recent: string[];
  hosts: RemoteHost[];
  pages: ToolTab[];
  onOpen: (request: ToolWindowRequest) => void;
  onOpenFiles?: () => void;
}) {
  const [input, setInput] = useState('');
  const query = input.trim().toLowerCase();
  const url = workbenchUrl(input);
  const builtins: Entry[] = [
    { title: '新终端', icon: <SquareTerminal />, keywords: 'terminal shell', open: () => onOpen({ kind: 'terminal' }) },
    { title: '浏览器', icon: <Globe />, keywords: 'browser 网页', open: () => onOpen({ kind: 'browser', newTab: true }) },
  ];
  if (onOpenFiles) builtins.push({
    title: '项目文件', icon: <FolderOpen />, keywords: '项目文件 文件树 文件夹 当前目录 工作目录 files folder explorer', open: onOpenFiles,
  });
  const plugin = (app: ExtensionUiItem): Entry => {
    const { icon: Icon, iconUrl } = pluginPanelIcon(app.id, app.iconDataUrl, AppWindow);
    return {
      title: app.title, keywords: app.extensionName,
      icon: iconUrl ? <img src={iconUrl} alt="" /> : <Icon aria-hidden="true" />,
      open: () => onOpen({ kind: 'extension', panelId: app.id, title: app.title }),
    };
  };
  const groups: [string, Entry[]][] = [
    ['打开', builtins],
    ['继续使用', [
      ...pages.map((tab): Entry => ({
        title: tab.customTitle || tab.title || 'AI 浏览器', icon: <Bot />, keywords: 'AI 浏览器',
        hint: 'AI 网页', open: () => onOpen({ kind: 'browser', tabId: tab.id }),
      })),
      ...recent.flatMap(id => apps.filter(item => item.id === id).map(plugin)),
    ]],
    ['应用', apps.filter(item => !recent.includes(item.id)).map(plugin)],
    ['远程终端', hosts.map((host): Entry => ({
      title: host.name, icon: <Server />, keywords: '远程终端 ssh',
      open: () => onOpen({ kind: 'terminal', remoteHostId: host.id, title: host.name }),
    }))],
  ];
  const results = groups.map(([label, entries]) => ({
    label, entries: entries.filter(item => (item.title + ' ' + (item.keywords || '')).toLowerCase().includes(query)),
  })).filter(section => section.entries.length);
  const first = results[0]?.entries[0];
  return <div className="rw-start" aria-label="新标签页">
    <div className="rw-start-inner">
      <form className="search-field rw-start-search" onSubmit={event => {
        event.preventDefault();
        if (url) onOpen({ kind: 'browser', newTab: true, url });
        else if (first && query) first.open();
      }}>
        <Search aria-hidden="true" />
        <input autoFocus aria-label="搜索工具或输入网址" placeholder="搜索工具或输入网址" value={input}
          spellCheck={false} onChange={e => setInput(e.target.value)} />
        {url && <button type="submit" className="icon-button" aria-label="打开网址"><ArrowUpRight aria-hidden="true" /></button>}
      </form>
      {!url && !results.length && <p role="status">没有匹配的工具或应用</p>}
      {results.map(({ label, entries }) => <section className="rw-start-section" key={label} aria-label={label}>
        {label !== '打开' && <h3>{label}</h3>}
        <div className="rw-start-grid" data-list={label === '继续使用' || undefined}
          data-shortcuts={label === '打开' || undefined}>
          {entries.map(({ title, icon, open, hint }, index) => (
            <button key={index} type="button" className="rw-start-card" data-overflow-hint="" onClick={open}>
              <span aria-hidden="true">{icon}</span>
              <strong data-hint-text="">{title}</strong>
              {hint && <small>{hint}</small>}
            </button>
          ))}
        </div>
      </section>)}
    </div>
  </div>;
}
