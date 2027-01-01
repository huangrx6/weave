// Standalone Chromium fixture for the project picker. No Electron or persistent studio data.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { SettingsDraftContext } from '../../../web/src/shared/settings/SettingsDraftGuard';
import { createSettingsDraftGuard } from '../../../web/src/shared/settings/settings-draft-guard';
import { ChatSpaceContext } from '../../../web/src/features/temporary-chat/chat-space-context';
import { BotSettingsProvider } from '../../../web/src/features/agents/BotSettingsProvider';
import { AgentRolesSettings } from '../../../web/src/features/agents/AgentRolesSettings';
import { RoomPickerDialog } from '../../../web/src/features/team/RoomPickerDialog';

const guard = createSettingsDraftGuard();
const engines = [{ id: 'pi-studio', available: true, protocol: 'durable', supportsChat: true }];
const bots = [{ id: 'reader', name: '读者', engineId: 'pi-studio' }];
const probe = { saves: 0, cwd: '', fail: true };
Object.assign(window, { probe, piApi: {
  platform: 'darwin', onTeamStateChanged: () => () => {},
  teamBotsList: async () => bots,
  teamEngines: async () => engines,
  teamSettings: async () => ({ engines: {}, defaultEngineId: 'pi-studio' }),
  teamHosts: async () => [],
  teamBotResources: async cwd => {
    probe.cwd = cwd;
    if (probe.fail) throw Error('资源暂不可用');
    return { engines, hosts: [], defaults: { allowedTools: [] }, models: [], mcpServers: [], tools: [], harnesses: [], skills: [] };
  },
  teamSaveBot: async input => ({ ...input, id: 'saved-' + ++probe.saves, revision: 1 }),
} });

function TestProject() {
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  return <BotSettingsProvider visible={visible} onOpen={() => {
    setVisible(true);
  }} onClose={() => {
    if (guard.labels().length) throw Error('Editor still owns the settings draft guard');
    setVisible(false);
  }} onChat={() => { throw Error('Unexpected chat navigation'); }}>
    <div hidden={visible}>
      <button onClick={() => setOpen(true)}>新建工作空间</button>
      {open && <RoomPickerDialog title="新建工作空间" bots={bots} onClose={() => setOpen(false)}
        create={{ cwd: '/source', hint: '', onCreate: async () => {} }} />}
    </div>
    {visible && <ChatSpaceContext.Provider value={{ library: { bots, loading: false, error: '' } }}>
      <AgentRolesSettings section="bots" workspaces={[{ cwd: '/unrelated' }]} onSectionChange={() => {}} />
    </ChatSpaceContext.Provider>}
  </BotSettingsProvider>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider>
  <SettingsDraftContext.Provider value={guard}><TestProject /></SettingsDraftContext.Provider>
</ToastProvider></StrictMode>);
