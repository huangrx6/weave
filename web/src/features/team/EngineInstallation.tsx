import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { EngineInstallation, TeamEngineInfo } from '../../types/team';
import { ENGINE_PROTOCOL_LABEL } from './engine-selection';

const modeLabels = { managed: 'Weave 托管', system: '系统安装' };

export function EngineInstallDialog({ engine, onClose, onConfirm }: {
  engine: TeamEngineInfo;
  onClose: () => void;
  onConfirm: (choice: EngineInstallation) => void;
}) {
  const { choices, install, packageName } = engine.setup!;
  const [mode, setMode] = useState(choices[0]?.mode);
  const choice = choices.find(item => item.mode === mode);
  return <SettingsDialog title={'安装 ' + engine.name} action="确认安装" className="engine-install-dialog"
    dirty={false} loading={false} busy={false} unavailable={!choice} error={null}
    onClose={onClose} onSubmit={() => choice && onConfirm(choice)}>
    {choice ? <div className="engine-install-options">
      {choices.length > 1 && <SegmentedControl label="安装方式" value={mode} onChange={setMode}
        options={choices.map(item => ({ value: item.mode, label: modeLabels[item.mode] }))} />}
      <div className="engine-status" role="status">
        {mode === 'managed' ? '仅供 Weave 使用，不更改终端中的命令。'
          : '安装到本机，终端和其他应用也可使用。更新或卸载会同时影响它们。'}
      </div>
      <div className="engine-locations">
        <Location label={['安装目录', install, packageName].filter(Boolean).join(' · ')} path={choice.directory} />
        {choice.config && <Location label={choice.config.managed ? '配置目录 · Weave 托管' : '配置目录 · 沿用本机'}
          path={choice.config.directory} />}
      </div>
      <div className="engine-status">更新和卸载均保留配置文件与密钥。</div>
    </div> : <div className="engine-status">未找到 {install}，请先安装 {install}，然后重新扫描。</div>}
  </SettingsDialog>;
}

function Location({ label, path, onOpen, disabled, openLabel }: {
  label: string;
  path: string;
  onOpen?: () => void;
  openLabel?: string;
  disabled?: boolean;
}) {
  return <div className="engine-location">
    <div><span>{label}</span><code>{path}</code></div>
    {onOpen && <button type="button" className="icon-button" aria-label={openLabel}
      disabled={disabled} title={disabled ? '目录尚未生成' : '打开目录'} onClick={onOpen}><FolderOpen /></button>}
  </div>;
}

export function EngineLocations({ engine }: { engine: TeamEngineInfo }) {
  const toast = useToast();
  const { config, directory } = engine.setup || {};
  const open = (kind: 'install' | 'config') => {
    void window.piApi.teamEngineOpenDirectory(engine.id, kind).catch(cause => toast.error(errorText(cause)));
  };
  if (!directory && !config?.available && !engine.available) return null;
  return <div className="engine-locations">
    {directory && <Location label="安装目录" openLabel="打开安装目录" path={directory} onOpen={() => open('install')} />}
    {engine.binaryPath && <Location label={'程序入口 · ' + ENGINE_PROTOCOL_LABEL[engine.protocol]} path={engine.binaryPath} />}
    {config && <Location label={['配置目录', config.managed ? 'Weave 托管' : '本机', config.file,
      !config.available && '尚未生成'].filter(Boolean).join(' · ')}
      path={config.directory} openLabel="打开配置目录" disabled={!config.available} onOpen={() => open('config')} />}
  </div>;
}
