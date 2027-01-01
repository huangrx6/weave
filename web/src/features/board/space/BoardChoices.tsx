import { useEffect, useState } from 'react';
import { Layers, Pin, Search, X } from 'lucide-react';
import type { BoardCard, BoardClient, BoardDocument, BoardScope } from './board-contract';
import { visibleCards } from './board-operations';

type QueryProps = { client: BoardClient; scope: BoardScope; doc: BoardDocument };

export function BoardDirectory({ client, scope, doc, onLocate }: QueryProps & {
  onLocate: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState(new Set<string>());
  const q = query.trim().toLocaleLowerCase();
  useEffect(() => {
    setHits(new Set());
    if (!q) return;
    let active = true;
    const timer = setTimeout(async () => {
      const found = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.sources({ ...scope, query: q, cursor }).catch(() => null);
        if (!active || !page) return;
        page.items.forEach(item => found.add(item.sourceId));
        cursor = page.next;
      } while (cursor);
      setHits(found);
    }, 140);
    return () => { active = false; clearTimeout(timer); };
  }, [q, client, scope]);
  const cards = visibleCards(doc);
  const results = cards.filter(c => (c.source && hits.has(c.source.sourceId)) || [c.source?.question, c.title, c.text, c.source?.author, c.source?.excerpt]
    .some(field => field?.toLocaleLowerCase().includes(q)));
  const grouped = new Set(doc.groups.flatMap(g => g.cardIds));
  const rows = (title: string, items: BoardCard[]) => items.length > 0 && <section>
    <h4>{title} · {items.length}</h4>
    {items.map(c => <button type="button" className="ws-row" key={c.id} onClick={() => onLocate(c.id)}>
      {c.pinned && <Pin aria-hidden />}<span>{c.title}</span><small>{c.source?.author || (c.kind === 'note' ? '笔记' : '')}</small>
    </button>)}
  </section>;
  return <>
    <div className="search-field"><Search aria-hidden />
      <input type="search" autoFocus aria-label="查找画板" placeholder="搜索卡片、分组、笔记和草稿" value={query}
        onChange={e => setQuery(e.target.value)} />
      {query && <button type="button" className="icon-button" aria-label="清空搜索" onClick={() => setQuery('')}><X /></button>}
    </div>
    <div className="ws-list">
      {doc.groups.map(group => {
        const matched = group.title.toLocaleLowerCase().includes(q);
        const items = (matched ? cards : results).filter(c => group.cardIds.includes(c.id));
        if (!items.length) return null;
        return <section key={group.id}>
          <button type="button" className="ws-row" onClick={() => onLocate(group.id)}>
            <Layers aria-hidden /><span>{group.title}</span><small>{group.cardIds.length} 项</small>
          </button>
          {rows('组内卡片', items)}
        </section>;
      })}
      {rows('已钉住', results.filter(c => c.pinned))}
      {rows('未分组', results.filter(c => !grouped.has(c.id) && !c.pinned && c.kind !== 'draft'))}
      {rows('未发草稿', results.filter(c => c.kind === 'draft'))}
      {!results.length && !doc.groups.some(g => g.title.toLowerCase().includes(q)) && <p>画板上没有匹配项</p>}
    </div>
  </>;
}
