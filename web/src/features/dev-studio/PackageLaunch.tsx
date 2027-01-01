import { useState } from 'react';
import { Select } from '../../shared/ui/Select';
import type { LaunchConfig } from '../../types/dev-studio';
import { packageLaunch, packageManagers, packagePatch, preferredScript } from './package-launch';

type Props = {
  config: LaunchConfig;
  all: LaunchConfig[];
  patch: (changes: Partial<LaunchConfig>) => void;
};

export function PackageLaunch({ config, all, patch }: Props) {
  const { packages, scripts, selected, manager } = packageLaunch(config, all);
  const [manual, setManual] = useState(!selected);
  const current = manual ? undefined : selected;
  const override = manager === current?.manager ? undefined : manager;
  return <>
    {!!packages.size && <div className="ds-wide">命令来源
      <Select label="命令来源" value={current?.dir ?? ''} options={[
        { value: '', label: '手动输入' },
        ...Array.from(packages, ([dir, items]) => ({
          value: dir, label: dir === '.' ? 'package.json' : dir + '/package.json', description: items.length + ' 个脚本',
        })),
      ]} onChange={dir => {
        setManual(!dir);
        if (!dir && config.packagePort) patch({ packagePort: undefined });
        const items = packages.get(dir);
        if (items && dir !== current?.dir) patch(packagePatch(config, preferredScript(items, current?.name)));
      }} />
    </div>}
    {current ? <>
      <div>脚本
        <Select label="脚本" value={current.name}
          options={scripts.map(item => ({ value: item.name, label: item.name, description: item.detail }))}
          onChange={name => {
            const script = scripts.find(item => item.name === name);
            if (script && script !== current) patch(packagePatch(config, script, override));
          }} />
      </div>
      <div>包管理器
        <Select label="包管理器" value={override ?? ''} options={[
          { value: '', label: '自动 · ' + current.manager },
          ...packageManagers.filter(item => item !== current.manager).map(value => ({ value, label: value })),
        ]} onChange={value => {
          const next = packageManagers.find(item => item === value) ?? current.manager;
          if (next !== manager) patch(packagePatch(config, current, next));
        }} />
      </div>
    </> : <label className="ds-wide">Shell 命令
      <input spellCheck={false} value={config.entry} onChange={event => patch({ entry: event.target.value, packagePort: undefined })}
        placeholder="pnpm run dev" />
    </label>}
  </>;
}
