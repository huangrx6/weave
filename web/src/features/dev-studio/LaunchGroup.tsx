import { useState } from 'react';
import { Search } from 'lucide-react';
import type { LaunchConfig } from '../../types/dev-studio';
import { canDebug, isDebugOnly, kinds } from './studio-model';

type Props = {
  config: LaunchConfig;
  all: LaunchConfig[];
  patch: (changes: Partial<LaunchConfig>) => void;
};

export function LaunchGroup({ config, all, patch }: Props) {
  const [filter, setFilter] = useState('');
  const members = config.members ?? [];
  const available = all.filter(item => item.kind !== 'group' && item.id !== config.id && !isDebugOnly(item));
  const byId = new Map(available.map(item => [item.id, item]));
  const remaining = available.filter(item => !members.includes(item.id));
  const query = filter.trim().toLowerCase();
  const matches = remaining.filter(item => [item.name, item.dir, kinds[item.kind]].some(text => text.toLowerCase().includes(query)));
  function move(index: number, offset: number) {
    const next = members.slice();
    const dest = index + offset;
    [next[index], next[dest]] = [next[dest], next[index]];
    patch({ members: next });
  }
  function row(id: string, index: number) {
    const item = byId.get(id);
    const name = item?.name ?? '已失效的服务';
    const checked = index >= 0;
    const remove = () => patch({ members: members.filter(value => value !== id) });
    return <div key={id} className="ds-member dialog-list-row" data-checked={checked}>
      <label>
        <input type="checkbox" checked={checked} aria-label={name} disabled={!checked && members.length >= 16}
          onChange={() => checked ? remove() : patch({ members: [...members, id] })} />
        {checked && <span className="ds-order">{index + 1}</span>}
        <span className="dialog-row-title" title={name}>{name}</span>
      </label>
      {item && <>
        <small className="dialog-row-meta" title={item.dir}>{item.source || kinds[item.kind]}{item.port ? ' · ' + item.port : ''}</small>
        {checked && <small>{canDebug(item) ? '可调试' : '仅运行'}</small>}
      </>}
      {checked && <div className="dialog-row-actions">{item ? <>
        <button type="button" aria-label={'上移 ' + name} disabled={!index} onClick={() => move(index, -1)}>上移</button>
        <button type="button" aria-label={'下移 ' + name} disabled={index === members.length - 1} onClick={() => move(index, 1)}>下移</button>
      </> : <button type="button" className="is-danger-hover" aria-label="移除失效项" onClick={remove}>移除</button>}</div>}
    </div>;
  }
  return <section className="ds-wide ds-group" aria-label="组合成员">
    <header>启动顺序 <small>{members.length} / 16</small></header>
    {members.map(row)}
    {remaining.length > 0 && <>
      <header>可用服务
        <label className="search-field"><Search aria-hidden /><input type="search" aria-label="筛选服务" placeholder="按名称或目录筛选"
          value={filter} onChange={e => setFilter(e.target.value)} /></label>
      </header>
      {matches.map(item => row(item.id, -1))}
      {!matches.length && <p>没有匹配的服务</p>}
    </>}
    {!available.length && <p>请先创建一个可运行的服务配置。</p>}
  </section>;
}
