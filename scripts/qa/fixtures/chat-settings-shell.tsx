// Keep the chat tree mounted while the real settings page handles a Bot request.
import { useState, type ReactNode } from 'react';
import { SettingsDraftContext } from '../../../web/src/shared/settings/SettingsDraftGuard';
import { createSettingsDraftGuard } from '../../../web/src/shared/settings/settings-draft-guard';
import { AgentRolesSettings } from '../../../web/src/features/agents/AgentRolesSettings';
import { BotSettingsProvider } from '../../../web/src/features/agents/BotSettingsProvider';
import { ChatSpaceProvider } from '../../../web/src/features/temporary-chat/ChatSpace';
import type { ChatSpaceHistory } from '../../../web/src/features/temporary-chat/chat-space-context';
import type { AgentRolesSection } from '../../../web/src/shell/layout/app-shell-config';
import { InboxButton, SpatialHeader } from '../../../web/src/shell/spatial/SpatialHeader';
import '../../../web/src/shell/styles/capabilities.css';

export function ChatFixtureHeader({ actions }: { actions?: ReactNode }) {
  return <SpatialHeader route={{ level: 'scratchpad' }} showBrand={false} actions={actions}
    inbox={<InboxButton needsYouCount={5} needsYouActive={false} onToggleNeedsYou={() => {}} />} onToggleWorkbench={() => {}}
    switcher={null} onSwitch={() => {}} onBackToProjects={() => {}} />;
}

export function ChatSettingsShell({ history, children }: { history: ChatSpaceHistory; children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const [section, setSection] = useState<AgentRolesSection>('bots');
  const [guard] = useState(createSettingsDraftGuard);
  const close = () => {
    if (guard.labels().length) throw Error('Editor still owns the settings draft guard');
    setVisible(false);
  };
  return <BotSettingsProvider visible={visible} onOpen={() => { setSection('bots'); setVisible(true); }}
    onClose={close} onChat={(id, fresh) => {
      if (document.querySelector('.agent-roles-settings')) throw Error('Chat resumed before settings closed');
      history.openBot(id, fresh);
    }}>
    <ChatSpaceProvider history={history}>
      <div hidden={visible}>{children}</div>
      {visible && <SettingsDraftContext.Provider value={guard}>
        <section className="settings-overlay" aria-label="设置">
          <main className="shell-canvas settings-content" style={{ height: '100vh' }}>
            <button type="button" onClick={close}>关闭设置</button>
            <div className="settings-page-frame">
              <AgentRolesSettings section={section} onSectionChange={setSection} workspaces={[]} />
            </div>
          </main>
        </section>
      </SettingsDraftContext.Provider>}
    </ChatSpaceProvider>
  </BotSettingsProvider>;
}
