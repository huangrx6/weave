import { useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import type { AgentRolesSection } from '../../shell/layout/app-shell-config';
import type { PiWorkspace } from '../../shell/layout/app-types';
import { TeamMembersView } from '../team/TeamMembersView';
import { TeamTemplatesView } from '../team/TeamTemplatesView';
import '../team/styles/team-canvas.css';
import '../team/styles/team-threads.css';
import './styles/agents-settings.css';

const ROLE_SECTIONS: ReadonlyArray<{ value: AgentRolesSection; label: string }> = [
  { value: 'bots', label: 'Bot' },
  { value: 'templates', label: 'Bot 模板' },
];

export function AgentRolesSettings({
  section,
  onSectionChange,
  workspaces,
}: {
  section: AgentRolesSection;
  onSectionChange: (section: AgentRolesSection) => void;
  workspaces: PiWorkspace[];
}) {
  const tabsId = useId();
  // Keep the tab strip mounted while the active page supplies its own actions.
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const renderToolbar = (actions?: ReactNode) => toolbar && actions ? createPortal(actions, toolbar) : null;

  return (
    <div className="settings-preference-page agents-settings agent-roles-settings">
      <SettingsPageHeader title="Bot" hint="聊天与项目可以共用 Bot 资料，记忆和权限各自独立" />
      <div className="agents-roles-toolbar">
        <div className="agents-roles-toolbar-left">
          <SettingsTabs
            id={tabsId}
            label="Bot 与模板视图"
            tabs={ROLE_SECTIONS}
            value={section}
            onChange={onSectionChange}
          />
        </div>
        <div className="agents-roles-toolbar-actions" ref={setToolbar} />
      </div>
      <div
        key={section}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${section}`}
        className="agents-workspace-panel"
      >
        {section === 'templates' ? (
          <TeamTemplatesView
            renderToolbar={renderToolbar}
            workspaces={workspaces}
            onOpenMembers={() => onSectionChange('bots')}
          />
        ) : (
          <TeamMembersView
            renderToolbar={renderToolbar}
            workspaces={workspaces}
            onOpenTemplates={() => onSectionChange('templates')}
          />
        )}
      </div>
    </div>
  );
}
