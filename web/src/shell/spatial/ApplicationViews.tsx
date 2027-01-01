import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { useExtensionUiSnapshot } from '../../features/extensions/use-extension-ui';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import type { ApplicationState } from '../../types/global';
import type { TeamThread } from '../../types/team';
import type { SpatialRoute } from './spatial-types';

type Transfer = { id: string; text: string };
type Destination = Extract<SpatialRoute, { level: 'board' | 'scratchpad' }>;

export function useApplications(ownerKey: string) {
  // Global apps share their document, but a conversation only shows tabs it opened.
  const [links, setLinks] = useState<Record<string, string[]>>({});
  const { snapshot, ready } = useExtensionUiSnapshot();
  const toast = useSettingsToast();
  const [state, setState] = useState<ApplicationState>({ tabs: [], windows: [], floatingTabs: [] });
  const [transfer, setTransfer] = useState<Transfer>();
  const items = useMemo(() => snapshot.items.filter(item => item.slot === 'tool.view' && item.view?.scope === 'global' && item.view.controlCenter !== 'inline'), [snapshot.items]);
  useEffect(() => window.piApi.onApplicationReference(setTransfer), []);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const off = window.piApi.onApplications(next => { current = false; setState(next); });
    void window.piApi.applicationCommand('sync').then(next => { if (current) setState(next); })
      .catch(reason => toast(errorText(reason), 'error'));
    return () => { current = false; off(); };
  }, [ready, snapshot, toast]);
  const launch = (id: string, beside = false, options?: { itemId?: string; title?: string; newTab?: boolean }) => {
    if (!items.some(item => item.id === id) && (beside || !['terminal', 'browser'].includes(id))) return false;
    if (beside) {
      setLinks(prev => prev[ownerKey]?.includes(id) ? prev : { ...prev, [ownerKey]: [...(prev[ownerKey] || []), id] });
      setState(prev => prev.tabs.includes(id) ? prev : { ...prev, tabs: [...prev.tabs, id] });
    }
    void window.piApi.applicationCommand(beside ? 'tab' : 'window', id, options).catch(reason => {
      if (beside) setState(prev => ({ ...prev, tabs: prev.tabs.filter(key => key !== id) }));
      toast(errorText(reason), 'error');
    });
    return true;
  };
  const tabs = useMemo(() => state.tabs.filter(id => links[ownerKey]?.includes(id)), [state.tabs, links, ownerKey]);
  const remove = async (id: string) => {
    if (!Object.entries(links).some(([key, ids]) => key !== ownerKey && ids.includes(id))) {
      await window.piApi.applicationCommand('close', id);
    }
    setLinks(prev => ({ ...prev, [ownerKey]: prev[ownerKey]?.filter(key => key !== id) || [] }));
  };
  return { items, snapshot, ...state, tabs, launch, transfer, setTransfer, remove };
}

export type Applications = ReturnType<typeof useApplications>;

export function ApplicationAnchor({ id }: { id: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = anchor.current!;
    const update = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      void window.piApi.applicationCommand('anchor', id, { x, y, width, height });
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      void window.piApi.applicationCommand('anchor', id);
    };
  }, [id]);
  return <span ref={anchor} className="tool-panel-anchor rw-tool-anchor" aria-hidden="true" />;
}

export function DestinationPicker({ threads, transfer, cancel, select }: {
  threads: TeamThread[];
  transfer: Transfer;
  cancel: () => void;
  select: (route: Destination) => void;
}) {
  const [query, setQuery] = useState('');
  const matches = threads.filter(t => (t.title + ' ' + t.workspace).toLowerCase().includes(query.trim().toLowerCase()));
  return <DetailDialog size={threads.length ? 'md' : 'sm'} className="rw-destination" label="选择对话" onClose={cancel}>{close => <>
    <DetailHeader title={transfer.text ? '引用到草稿' : '打开对话'} closeLabel="取消" onClose={close} />
    <div className="rw-destination-tools">
      {transfer.text && <p>{transfer.text}</p>}
      {threads.length > 0 && <label className="search-field">
        <Search aria-hidden="true" />
        <input aria-label="搜索对话" type="search" placeholder="搜索对话" value={query} onChange={e => setQuery(e.target.value)} />
      </label>}
    </div>
    <div className="detail-body">
      <button className="dialog-list-row" onClick={() => select({ level: 'scratchpad' })}><span className="dialog-row-title">聊天空间</span></button>
      {matches.map(t => <button key={t.id} className="dialog-list-row" data-overflow-hint=""
        onClick={() => select({ level: 'board', threadId: t.id, cwd: t.workspace, tab: 'chat' })}>
        <strong className="dialog-row-title" data-hint-text="">{t.title}</strong>
        <small className="dialog-row-meta" data-hint-text="">{t.workspace}</small>
      </button>)}
      {query && !matches.length && <button className="dialog-text-action" onClick={() => setQuery('')}>没有匹配的对话，清除搜索</button>}
    </div>
  </>}</DetailDialog>;
}
