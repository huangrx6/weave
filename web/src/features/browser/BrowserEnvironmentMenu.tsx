import { useState } from 'react';
import { Check, Globe, UserRound } from 'lucide-react';

export type BrowserEnvironment = Awaited<ReturnType<typeof window.piApi.browserEnvironment>>;
export type EnvironmentOption = { id: string; name: string };

export function BrowserEnvironmentMenu({
  environment, profiles, origin, agent, busy, onSwitch, onManage,
}: {
  environment: BrowserEnvironment;
  profiles: EnvironmentOption[];
  origin: string;
  agent: boolean;
  busy: boolean;
  onSwitch: (profileId?: string) => void;
  onManage?: () => void;
}) {
  const [selected, setSelected] = useState(environment.profileId || '');
  const personal = environment.mode === 'personal';
  const temporary = environment.mode === 'temporary';
  const selectedName = profiles.find(profile => profile.id === selected)?.name;
  const canGrant = origin.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
  const switching = selected && selected !== environment.profileId && selectedName;

  return <div className="browser-environment-menu">
    <div className="browser-popover-head">
      <strong>浏览器环境</strong>
      {onManage && <button type="button" className="text-button" onClick={onManage}>管理环境</button>}
    </div>
    {personal ? <p>当前使用「{environment.name}」。对话不会自动使用这里的登录状态。</p> : <>
      <div className="browser-environment-site">
        <Globe aria-hidden="true" />
        <bdi>{environment.origin || origin || '请先打开网站'}</bdi>
      </div>
      {environment.origin ? <>
        <p>「{environment.name}」只授权给当前网站。收起面板会保留授权，关闭标签页即撤销。如需跨站登录，请先在控制中心完成。</p>
        <button type="button" className="settings-outline" disabled={busy} onClick={() => onSwitch()}>切回独立环境</button>
      </> : <p>{temporary
        ? '当前登录状态只在本次临时对话中使用，删除对话或退出 Weave 后清除。'
        : '登录状态只在这个对话内共享。需要已有账号时，请选择下方环境。'}</p>}
      {canGrant ? <>
        <div className="browser-environment-options" role="group" aria-label="选择已保存的环境">
          {profiles.map(profile => <button type="button" key={profile.id}
            aria-pressed={selected === profile.id} disabled={busy}
            onClick={() => setSelected(profile.id)}>
            <UserRound aria-hidden="true" /><bdi>{profile.name}</bdi>
            {selected === profile.id && <Check aria-hidden="true" />}
          </button>)}
        </div>
        {switching && <div className="browser-environment-confirm">
          <p>{agent ? 'AI 将能使用' : '此标签页将使用'}「{selectedName}」在此网站的登录状态。更改会保存到该环境。确认后重新加载，关闭标签页即撤销。</p>
          <button type="button" disabled={busy} onClick={() => onSwitch(selected)}>仅授权当前网站</button>
        </div>}
      </> : <p>打开 HTTPS 网站或本机测试页面后，可选择已保存的环境。</p>}
    </>}
  </div>;
}
