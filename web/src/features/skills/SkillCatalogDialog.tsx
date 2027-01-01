import { Accordion } from '../../shared/ui/Accordion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Folder, Globe2, Layers3, Search, X } from 'lucide-react';
import type { SkillCatalogItem } from '../../types/global.d';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { invocationLabel, sourceStatusLabel, sourceTypeLabel, type SkillSourceCatalog } from './skill-catalog';

const SKILL_PAGE_SIZE = 24;

function CatalogSkillRow({ item, showSource, onSelect }: {
  item: SkillCatalogItem;
  showSource: boolean;
  onSelect: (item: SkillCatalogItem) => void;
}) {
  const version = item.version && `v${item.version}`;
  const status = item.updateAvailable ? '可更新' : item.installed ? '已安装' : '可安装';
  const details = [item.name, item.sourceName, version, item.description, invocationLabel(item.invocation),
    item.resourceCount != null && `${item.resourceCount} 个资源`, `~${item.promptTokens} tokens/请求`,
    item.installedVersion && `已安装 v${item.installedVersion}`].filter(Boolean).join(' · ');
  return <div className="skill-hub-item dialog-list-row">
    <div className="skill-hub-item-main">
      <span className="skill-hub-item-name dialog-row-title">{item.name}</span>
      <span className="skill-hub-item-description dialog-row-meta">{item.description}</span>
      <span className="skill-hub-item-meta dialog-row-meta">{[showSource && item.sourceName, version].filter(Boolean).join(' · ')}</span>
      <span className={`skill-hub-state dialog-row-meta ${item.updateAvailable ? 'is-update' : item.installed ? 'is-installed' : ''}`}>{status}</span>
    </div>
    <button type="button" className="skill-hub-preview-action dialog-text-action is-emphasized"
      title={details} aria-label={`查看技能 ${item.name}`} onClick={() => onSelect(item)}>
      {item.updateAvailable ? '查看更新' : item.installed ? '查看详情' : '预览安装'}
    </button>
  </div>;
}

export function SkillCatalogDialog({ catalog, catalogs, error, refreshing, onRefresh, onManage, onSelect, onClose }: {
  catalog?: SkillSourceCatalog;
  catalogs: SkillSourceCatalog[];
  error: string;
  refreshing: boolean;
  onRefresh: () => void;
  onManage: () => void;
  onSelect: (item: SkillCatalogItem) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(SKILL_PAGE_SIZE);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const source = catalog?.source;
  const items = useMemo(() => catalog ? catalog.items : catalogs.flatMap(entry => entry.items), [catalog, catalogs]);
  const needle = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => needle ? items.filter(item =>
    `${item.name} ${item.description} ${item.sourceName}`.toLocaleLowerCase().includes(needle)
  ) : items, [items, needle]);
  const installed = items.filter(item => item.installed).length;
  const Icon = !source ? Layers3 : source.type === 'directory' ? Folder : Globe2;
  const diagnostics = catalog?.diagnostics.filter(entry => entry.message !== source?.lastError) ?? [];
  const readError = source?.enabled === false ? '' : error || source?.lastError;
  const canSearch = items.length > 0;

  // 只有“搜索技能”入口没有指定技能源，浏览单个源时保留弹框焦点。
  useEffect(() => { if (!catalog) search.current?.focus({ preventScroll: true }); }, []);

  function changeQuery(value: string) {
    setQuery(value);
    setVisibleCount(SKILL_PAGE_SIZE);
    if (list.current) list.current.scrollTop = 0;
  }

  function clearSearch() {
    changeQuery('');
    search.current?.focus();
  }

  return <DetailDialog className="skill-catalog-dialog" size={items.length > 8 ? 'lg' : 'md'} onClose={onClose}>
    {close => <>
    <DetailHeader title={source?.name ?? '全部技能'} icon={<span className="detail-icon is-skill"><Icon aria-hidden /></span>}
      context={(catalog
        ? `${sourceTypeLabel(catalog.source)} · ${sourceStatusLabel(catalog.source, catalog.count, refreshing)}`
        : `${catalogs.length} 个技能源 · ${items.length} 个技能`) + (installed > 0 ? ` · ${installed} 个已安装` : '')}
      closeLabel="关闭技能目录" onClose={close} />
    <div className="skill-catalog-toolbar">
      <div className="search-field skill-hub-search">
        <Search aria-hidden="true" />
        <input ref={search} aria-label="搜索技能" disabled={!canSearch} placeholder={source ? '搜索此源中的技能…' : '搜索全部技能源…'} value={query} onChange={event => changeQuery(event.target.value)} />
        {query && <button type="button" aria-label="清除技能搜索" onClick={clearSearch}><X /></button>}
      </div>
      {source && <code title={source.location}>{source.location}</code>}
      {canSearch && needle && <span role="status">{matches.length} 个匹配</span>}
    </div>
    <div className="skill-catalog-results" ref={list}>
      {readError && <div className="skill-catalog-feedback" role="alert">
        <span>{readError}</span>
        <button type="button" className="dialog-text-action" onClick={onRefresh} disabled={refreshing}>{refreshing ? '正在读取…' : '重新读取'}</button>
      </div>}
      {diagnostics.length > 0 && <Accordion className="skill-hub-diagnostics" summary="目录提示" badge={diagnostics.length}>

        {diagnostics.map((entry, index) => <div key={`${entry.path}:${index}`}><code>{entry.path}</code><span>{entry.message}</span></div>)}
      </Accordion>}
      {source?.enabled === false ? <div className="skill-catalog-empty">
        <p>此技能源已停用。</p><button type="button" className="dialog-text-action" onClick={onManage}>管理源</button>
      </div> : matches.length > 0 ? <>
        <div className="skill-hub-grid">
          {matches.slice(0, visibleCount).map(item => <CatalogSkillRow key={item.id} item={item} showSource={!source} onSelect={onSelect} />)}
        </div>
        {matches.length > visibleCount && <button type="button" className="dialog-text-action skill-hub-more" onClick={() => setVisibleCount(count => count + SKILL_PAGE_SIZE)}>
          显示更多（还有 {matches.length - visibleCount} 个）
        </button>}
      </> : canSearch && needle ? <div className="skill-catalog-empty">
        <p>暂无匹配“{query.trim()}”的技能</p>
      </div> : !readError && !refreshing && <div className="skill-catalog-empty"><p>{source ? '该技能源暂无技能' : '暂无可浏览的技能'}</p></div>}
    </div>
    </>}
  </DetailDialog>;
}
