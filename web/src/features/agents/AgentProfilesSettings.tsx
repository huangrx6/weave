import { useId } from 'react';
import { ProfileProjectContext } from '../../shared/settings/SettingsProfileLibrary';
import { PageLoading } from '../../shared/ui/PageLoading';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import type { AgentProfilesSection, PermissionMode } from '../../shell/layout/app-shell-config';
import type { PiWorkspace, SettingsSnapshot } from '../../shell/layout/app-types';
import { AgentToolsSettings } from '../tools/AgentToolsSettings';
import { PermissionPolicySettings } from '../permissions/PermissionPolicySettings';
import { HarnessSettings } from '../harness/HarnessSettings';
import './styles/agents-settings.css';

const PROFILE_SECTIONS: ReadonlyArray<{ value: AgentProfilesSection; label: string }> = [
  { value: 'tools', label: '工具方案' },
  { value: 'permissions', label: '权限策略' },
  { value: 'harness', label: '提示词与运行' },
];

export function AgentProfilesSettings({
  section,
  onSectionChange,
  cwd,
  workspaces,
  data,
  permission,
  onOpenMcp,
  onOpenExtensions,
  onRetrySnapshot,
  onUpdateData,
}: {
  section: AgentProfilesSection;
  onSectionChange: (section: AgentProfilesSection) => void;
  cwd: string;
  workspaces: PiWorkspace[];
  data: SettingsSnapshot | null;
  permission: {
    cwd: string;
    sessionId?: string;
    onPolicyChanged: (state: { available: boolean; mode: PermissionMode }) => void;
  };
  onOpenMcp: () => void;
  onOpenExtensions: () => void;
  onRetrySnapshot: () => void;
  onUpdateData: (update: (current: SettingsSnapshot) => SettingsSnapshot) => void;
}) {
  const tabsId = useId();
  const workspace = workspaces.find(item => item.cwd === cwd);
  const worktree = workspace?.worktree;
  const branch = worktree && !worktree.main ? worktree.branch : '';
  const projectName = workspace?.name || cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;

  return (
    <div className="settings-preference-page agents-settings agent-profiles-settings">
      <SettingsPageHeader title="工具与权限" hint="选择方案只影响对应范围。编辑方案内容会影响所有使用它的空间和 Bot。" />
      <div className="agents-subtabs">
        <SettingsTabs
          id={tabsId}
          label="工具与权限类别"
          tabs={PROFILE_SECTIONS}
          value={section}
          onChange={onSectionChange}
        />
      </div>

      <div
        key={section}
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${section}`}
        className="agents-workspace-panel"
      >
        <ProfileProjectContext.Provider value={cwd ? {
          label: worktree && !worktree.main ? '当前工作树' : '当前项目',
          name: branch ? projectName + ' · ' + branch : projectName,
          cwd,
        } : null}>
          {section === 'tools' && (
            data ? (
              <AgentToolsSettings
                key={cwd}
                embedded
                cwd={cwd}
                initialProfiles={data.toolProfiles}
                mcpServers={data.mcp}
                onOpenMcp={onOpenMcp}
                onOpenExtensions={onOpenExtensions}
                onSaved={(snapshot) => onUpdateData((current) => ({
                  ...current,
                  ...(snapshot.agentTools ? { agentTools: snapshot.agentTools } : {}),
                  toolProfiles: snapshot.toolProfiles,
                  ...(snapshot.temporaryCapabilities ? { temporaryCapabilities: snapshot.temporaryCapabilities } : {}),
                }))}
              />
            ) : (
              <PageLoading onRetry={onRetrySnapshot}>正在加载工具方案…</PageLoading>
            )
          )}

          {section === 'permissions' && (
            <PermissionPolicySettings
              embedded
              cwd={permission.cwd}
              sessionId={permission.sessionId}
              initialProfiles={data?.permissionProfiles}
              onPolicyChanged={permission.onPolicyChanged}
              onProfilesUpdated={(permissionProfiles) => onUpdateData((current) => ({ ...current, permissionProfiles }))}
            />
          )}

          {section === 'harness' && (
            data ? (
              <HarnessSettings
                embedded
                key={cwd}
                cwd={cwd}
                initial={data.harness}
                enabledTools={[
                  ...data.agentTools.enabled.filter((name) => !name.startsWith('mcp__')),
                  ...(data.mcp || []).flatMap((server) => server.tools?.filter((tool) => tool.enabled).map((tool) => tool.name) || []),
                ]}
                onUpdated={(harness) => onUpdateData((current) => ({ ...current, harness }))}
              />
            ) : (
              <PageLoading onRetry={onRetrySnapshot}>正在加载提示词与运行配置…</PageLoading>
            )
          )}
        </ProfileProjectContext.Provider>
      </div>
    </div>
  );
}
