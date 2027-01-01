import React from 'react';
import { ExcerptDialog } from '../../../web/src/shell/spatial/ExcerptDialog';
import { BrowserAutofillSettings } from '../../../web/src/features/browser/BrowserAutofillSettings';
import { ExtensionInstallDialog } from '../../../web/src/features/extensions/ExtensionInstallDialog';
import { PublisherTrustSettings } from '../../../web/src/features/extensions/PublisherTrustSettings';
import { CreateTreeDialog, RemoveTreeDialog } from '../../../web/src/features/git/WorktreeSettings';
import { PlanEditor } from '../../../web/src/features/plans/PlanEditor';
import { PlanTemplatesDialog } from '../../../web/src/features/plans/PlanTemplates';
import { PluginInstallReview } from '../../../web/src/features/plugins/PluginDetails';
import { AddPluginSourceDialog } from '../../../web/src/features/plugins/PluginSources';
import { FingerprintConfirmDialog } from '../../../web/src/features/remote-hosts/FingerprintConfirmDialog';
import { RemotePlacementLaunchDialog } from '../../../web/src/features/remote-hosts/RemotePlacementLaunchDialog';
import { RemoteTunnelEditor } from '../../../web/src/features/remote-hosts/RemoteTunnelEditor';
import { RemoteWorkspaceEditor } from '../../../web/src/features/remote-hosts/RemoteWorkspaceEditor';
import { SshConfigImportDialog } from '../../../web/src/features/remote-hosts/SshConfigImportDialog';
import { CredentialMigrationDialog } from '../../../web/src/features/secrets/CredentialMigrationDialog';
import { SecretVaultSettings } from '../../../web/src/features/secrets/SecretVaultSettings';
import { MemoryEditor } from '../../../web/src/features/team/RoleMemoryPanel';
import { TeamBotTemplateEditorModal } from '../../../web/src/features/team/TeamBotTemplateEditorModal';
import { ExtractFromBotDialog } from '../../../web/src/features/team/TeamTemplatesView';

// These styles normally load with the surrounding page.
import '../../../web/src/features/browser/styles/browser-settings.css';
import '../../../web/src/features/git/styles/worktrees.css';
import '../../../web/src/features/plans/styles/plans.css';
import '../../../web/src/features/plans/styles/plans-home.css';
import '../../../web/src/features/plugins/styles/plugin-workspace.css';
import '../../../web/src/features/plugins/styles/plugin-settings.css';

const noop = () => {};
const project = { name: '工作台', cwd: '/projects/studio' };
const tree = { cwd: project.cwd, repository: project.cwd, close: noop };
const host = { id: 'dev', name: '开发服务器', username: 'demo', host: 'dev.example.org', port: 22, defaultWorkdir: '/srv/workspace' };
const remote = { hosts: [host], onClose: noop };
const renderSshImport = () => <SshConfigImportDialog onClose={noop} onImported={noop} />;
const renderMigration = () => <CredentialMigrationDialog onClose={noop} onMigrated={noop} />;
const bots = [
  { id: 'review', name: '林青', title: '代码审查', model: 'review-model' },
  { id: 'research', name: '周遥', title: '产品调研', model: 'research-model' },
  { id: 'design', name: '夏云', title: '交互设计与无障碍检查', model: 'design-model' },
];

export const cases = {
  excerpt: {
    render: () => <ExcerptDialog draft={{ target: 'project', text: '本周完成了部署手册和服务镜像的核对。\n\n下周补充两个项目的回访结果。' }}
      workspaces={[{ name: '产品设计', cwd: '/demo/design' }, { name: '发布计划', cwd: '/demo/release' }]}
      excerpts={new Map()} onAddProject={noop} onClose={noop} onStage={noop} />,
  },
  1: {
    render: () => <BrowserAutofillSettings prefs={{}} passwords={[]} passwordAvailable />,
    open: 'css=.browser-group-header-actions button:last-child',
  },
  3: { render: () => <ExtensionInstallDialog cwd={project.cwd} workspaceName={project.name} registryUrl="" onClose={noop} onInstalled={noop} /> },
  4: {
    render: () => <PublisherTrustSettings />,
    api: { extensionPublisherTrust: async () => ({ publishers: [
      { publisher: 'StudioDeveloperToolsAndIntegrationServices', keys: [{ status: 'trusted', keyId: 'sha256:' + '12a4bd87'.repeat(8) }] },
    ] }) },
    open: ['发布者公钥', '撤销'],
  },
  5: {
    render: () => <CreateTreeDialog {...tree} mainPath={project.cwd} created={noop} />,
    api: { gitWorktree: async () => ({
      branch: 'main', head: '234abdef', branches: [{ name: 'main', head: '234abdef', occupied: true }],
    }) },
  },
  6: {
    render: () => <RemoveTreeDialog {...tree} activeCwd={project.cwd}
      tree={{ path: '/projects/studio-review', branch: 'feature/review' }} removed={noop} />,
    api: { gitWorktree: async () => ({ dirty: { total: 3, staged: 1, unstaged: 1, untracked: 1 }, ignored: true }) },
  },
  10: {
    render: () => <PlanEditor initial={{ name: '工作日简报', prompt: '整理项目最近一次构建及测试结果。' }}
      workspaces={[project]} currentWorkspace={project.cwd} onChooseWorkspace={noop} onClose={noop} />,
    api: { planPreview: async () => Date.UTC(2030, 0, 1, 1) },
  },
  11: { render: () => <PlanTemplatesDialog editing={false} onSelect={noop} onClose={noop} /> },
  12: {
    render: () => <PluginInstallReview busy={false} error="" onClose={noop} onSubmit={noop} preview={{
      id: 'studio-review', name: '项目审查', publisher: 'Studio Tools', version: '1.0.0', canInstall: true,
      description: '汇总分支变更和待审查的文件。', collisions: [],
      provides: { skills: [{ name: 'review', path: 'skills/review', description: '检查本地变更' }] },
    }} />,
  },
  13: { render: () => <AddPluginSourceDialog onClose={noop} onAdded={noop} /> },
  14: {
    render: () => <FingerprintConfirmDialog onClose={noop} onConfirmed={noop} challenge={{
      hostId: host.id, hostName: host.name, host: host.host, port: host.port, riskTier: 'prod',
      code: 'FINGERPRINT_MISMATCH', message: '请向管理员核对新指纹，确认服务器身份后再连接。',
      algorithm: 'ssh-ed25519', expectedAlgorithm: 'ssh-ed25519',
      expectedFingerprint: 'SHA256:' + 'ABc7'.repeat(11), fingerprint: 'SHA256:' + 'efG1'.repeat(11),
    }} />,
  },
  16: { render: () => <RemotePlacementLaunchDialog {...remote} onResult={noop} /> },
  17: { render: () => <RemoteTunnelEditor {...remote} onSaved={noop} /> },
  18: { render: () => <RemoteWorkspaceEditor {...remote} onSaved={noop} /> },
  19: {
    render: renderSshImport,
    api: { remoteHostsPreviewSshConfig: async () => ({
      exists: true, configPath: '~/.ssh/config', warnings: [],
      candidates: ['staging', 'preview', 'production'].map(alias => ({
        alias, username: host.username, host: alias + '.example.org', port: 22, warnings: [],
        privateKeyPath: '~/.ssh/id_ed25519',
      })),
    }) },
  },
  '19-empty': {
    render: renderSshImport,
    api: { remoteHostsPreviewSshConfig: async () => ({ exists: false, configPath: '~/.ssh/config', warnings: [], candidates: [] }) },
  },
  20: {
    render: renderMigration,
    api: { previewCredentialMigration: async () => ({ items: [
      { index: 0, kind: 'provider', id: 'studio', name: 'STUDIO_API_KEY', recommended: true },
      { index: 1, kind: 'env', id: 'docs', field: 'API_TOKEN', name: 'DOCS_TOKEN', recommended: true, reuse: true },
      { index: 2, kind: 'env', id: 'docs', field: 'PROJECT', name: 'DOCS_PROJECT', recommended: false },
    ] }) },
  },
  '20-empty': {
    render: renderMigration,
    api: { previewCredentialMigration: async () => ({ items: [], skipped: 3 }) },
  },
  21: {
    render: () => <SecretVaultSettings />,
    api: { listSecrets: async () => [] },
    open: '新增密钥',
  },
  24: {
    render: () => <MemoryEditor view={{ roleName: bots[0].name, items: [] }} workspaces={[project]}
      draft={{ text: '提交前运行完整测试，记录失败用例。' }} busy={false} error="" commit={noop} onClose={noop} onRetry={noop} />,
  },
  25: {
    render: () => <TeamBotTemplateEditorModal mode="create" engines={[{ id: 'pi-studio', name: 'Weave', available: true }]}
      onClose={noop} onSave={noop} />,
  },
  26: { render: () => <ExtractFromBotDialog bots={bots} onClose={noop} onSelect={noop} /> },
};
