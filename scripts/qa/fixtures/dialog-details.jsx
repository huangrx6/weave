import React, { useLayoutEffect, useState } from 'react';
import { LaunchDialog } from '../../../web/src/features/dev-studio/LaunchDialog';
import { StudioEditor } from '../../../web/src/features/dev-studio/StudioEditor';
import { discardDraft, studioOwner, updateDraft } from '../../../web/src/features/dev-studio/editor-workspace';
import { RemotePairingConfirmModal } from '../../../web/src/features/mobile/RemotePairingConfirmModal';
import { SkillCatalogDialog } from '../../../web/src/features/skills/SkillCatalogDialog';
import { SkillInstallPreviewDialog } from '../../../web/src/features/skills/SkillHub';
import { Review } from '../../../web/src/features/team/CliMemoryReview';
import { RoleMemoryPanel } from '../../../web/src/features/team/RoleMemoryPanel';
import { RoleStorage } from '../../../web/src/features/team/RoleStorage';
import { QuitConfirmDialog } from '../../../web/src/shell/layout/QuitConfirmDialog';
import { DestinationPicker } from '../../../web/src/shell/spatial/ApplicationViews';
import { ExtensionConsentDialog } from '../../../web/src/features/extensions/ExtensionConsentDialog';
import { TerminalPasteDialog } from '../../../web/src/features/terminal/TerminalPasteDialog';
import { FullPermissionDialog, ToolConfirmDialog } from '../../../web/src/shared/ui/ConfirmDialog';
import '../../../web/src/features/dev-studio/styles/studio.css';
import '../../../web/src/features/mobile/styles/mobile-canvas.css';
import '../../../web/src/features/terminal/styles/terminal-panel.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/shell/styles/project-gallery.css';

const noop = () => {};
const cwd = '/demo/atlas';
const launch = { id: 'api', name: 'server.ts', kind: 'node', entry: 'src/server.ts', source: 'Node.js', dir: 'src', args: [] };
const file = { kind: 'text', path: 'docs/product/checkout/desktop-review.md', text: '# 订单详情\n\n展示价格与配送状态。' };

// Restore a dirty tab before mounting the actual editor. Only the in-memory disk version changes.
function DraftEditor() {
  const [tabsHost, setTabsHost] = useState(null);
  useLayoutEffect(() => {
    const owner = studioOwner(cwd);
    updateDraft(owner, cwd, file.path, file, file.text + '\n\n支持按日期筛选并导出明细。');
    return () => discardDraft(owner, cwd, file.path);
  }, []);
  return <>
    <div ref={setTabsHost} />
    {tabsHost && <StudioEditor cwd={cwd} tabsHost={tabsHost} changed={[]} points={[]} verified={[]}
      onDirty={noop} onActive={noop} onTogglePoint={noop} />}
  </>;
}

const skill = { name: 'release-review', sourceName: '团队技能库', sourceId: 'team', listingId: 'review', version: '1.2.0' };
const memory = {
  roleId: 'reviewer', roleName: '交付评审员', project: 'Atlas', projectKey: 'atlas', learning: true, spaces: [],
  items: [
    '移动端筛选栏要允许键盘操作，并在切换选项后保留上一次输入的搜索内容和日期范围。',
    '列表按更新时间倒序展示。', '使用中文撰写版本说明。', '多行地址允许换行。', '金额统一保留两位小数。',
    '导出文件名包含日期。', '表单验证失败时保留用户输入。', '重试操作应保留筛选条件。',
  ].map((text, i) => ({
    id: String(i), revision: 1, status: 'active', text, shared: false, updatedAt: 1750000000000,
    project: i % 2 ? 'Atlas' : 'Atlas Mobile', projectKey: i % 2 ? 'atlas' : 'mobile',
  })),
};
const terminalText = 'pnpm run build\npnpm run test -- --reporter=verbose\n';
const command = 'pnpm run test -- --reporter=verbose --filter=checkout';

// The extension sheet has its own native window, sized to 500 × 480 with publisher trust.
function ConsentSheet() {
  useLayoutEffect(() => {
    document.documentElement.classList.add('extension-consent-page');
    return () => document.documentElement.classList.remove('extension-consent-page');
  }, []);
  return <ExtensionConsentDialog onRespond={noop} payload={{
    action: 'install', grant: '安装并信任', name: '项目报告', id: 'dev.example.report', version: '1.2.0',
    scope: 'project', cwd, source: 'https://example.invalid/extensions/report-1.2.0.zip',
    contentHash: '0123456789abcdef'.repeat(4), executable: true, requiresPublisherTrust: true,
    publisherTrust: 'ed25519:' + 'abcdef0123456789'.repeat(4),
  }} />;
}

export const cases = {
  31: { render: () => <LaunchDialog cwd={cwd} initial={launch} all={[launch]} active={launch.entry}
    onClose={noop} onSave={noop} onRun={noop} onRemove={noop} refresh={noop} /> },
  32: { render: () => <DraftEditor />, api: { filePreview: async () => file }, open: 'css=.dev-tab .tab-close' },
  33: { render: () => <DraftEditor />, api: { filePreview: async () => ({ ...file, text: file.text + '\n\n按订单号搜索。' }) },
    open: '并排比较' },
  34: { render: () => <RemotePairingConfirmModal />, api: {
    onRemoteControlEvent: receive => {
      receive({ type: 'pairing.confirmation_required', pairingId: 'demo', deviceName: '测试设备 · 客户端验收专用平板电脑',
        deviceIdShort: '1AC3B2F0', platform: 'iOS', expiresAt: Date.now() + 60000,
        hostFingerprint: '1234-5678-ABCD-9012-3456-789A', deviceFingerprint: 'ABCD-0123-4567-89AB-CDEF-0123' });
      return noop;
    },
  } },
  '35-long': { render: () => <SkillCatalogDialog catalogs={[{ items: Array.from({ length: 32 }, (_, i) => ({
    ...skill, id: String(i), name: '发布检查 ' + (i + 1), description: '核对版本与变更记录', promptTokens: 240,
  })) }]} error="" refreshing={false} onRefresh={noop} onManage={noop} onSelect={noop} onClose={noop} /> },
  36: { render: () => <SkillInstallPreviewDialog item={skill} workspace={cwd} workspaces={[{ cwd, name: 'Atlas' }]}
    userSkillsPath="/demo/skills" sharedSkillsPath="/demo/shared/skills" onInstalled={noop} onClose={noop} />,
    api: {
      prepareSkillInstall: async () => ({ ...skill, description: '检查变更清单，整理版本说明并列出需要复核的事项。',
        token: 'demo', invocation: 'explicit', promptTokens: 460, resourceCount: 2, totalBytes: 3072,
        files: [{ path: 'SKILL.md', size: 2048 }, { path: 'references/checklist.md', size: 1024 }], sha256: 'abcdef01'.repeat(8) }),
      disposePreparedSkill: async () => {},
    } },
  37: { render: () => <Review finish={noop} preview={{ ticket: 'demo', project: memory.project, role: memory.roleName,
    engine: 'Codex', model: 'demo/standard', customized: true, items: memory.items.slice(0, 4) }} /> },
  38: { render: () => <RoleMemoryPanel roleId={memory.roleId} onClose={noop} />,
    api: { teamMemory: async () => memory, teamRoleDocument: async () => ({}), onTeamStateChanged: () => noop } },
  39: { render: () => <RoleStorage view={memory} section="project" />, open: 'css=.role-storage-trigger' },
  41: { render: () => <QuitConfirmDialog />, api: {
    onQuitConfirmRequest: receive => {
      receive({ requestId: 'demo', activity: {
        devStudio: ['本地订单服务'], tunnelCount: 1, totalRunningTerminals: 2,
        terminals: [
          { id: '1', tabTitle: '前端本地开发环境', ownerScope: 'session', ownerTitle: '结账页面交互与响应式布局复核', childProcesses: ['node', 'vite'] },
          { id: '2', tabTitle: '测试主机', remote: true, childProcesses: [] },
        ],
      } });
      return noop;
    },
  } },
  '41-tunnels': { render: () => <QuitConfirmDialog />, api: {
    onQuitConfirmRequest: receive => {
      receive({ requestId: 'demo', activity: { devStudio: [], tunnelCount: 2, totalRunningTerminals: 0, terminals: [] } });
      return noop;
    },
  } },
  43: { render: () => <DestinationPicker cancel={noop} select={noop} transfer={{ text: memory.items[0].text }}
    threads={['需求评审', '订单明细导出', '筛选栏键盘操作'].map((title, i) => ({ title, id: String(i), workspace: cwd }))} /> },
  '43-empty': { render: () => <DestinationPicker cancel={noop} select={noop} threads={[]}
    transfer={{ text: memory.items[0].text + '\n' + memory.items[1].text }} /> },
  45: { render: () => <ConsentSheet /> },
  46: { render: () => <TerminalPasteDialog text={terminalText} onCancel={noop} onConfirm={noop} /> },
  48: { render: () => <ToolConfirmDialog onRespond={noop} request={{ tool: 'desktop_control_app',
    title: '允许使用演示应用？', message: 'Computer Use → 演示应用 (dev.example.demo)',
    explanation: '允许智能体在当前对话中观察并操作「演示应用」的窗口。', rememberScopes: ['session', 'always'] }} /> },
  49: { render: () => <ToolConfirmDialog onRespond={noop} request={{ tool: 'bash',
    title: '允许执行命令？', message: '执行命令 · ' + command, risk: { level: 'medium', title: '运行项目脚本' },
    explanation: '验证订单页面筛选和导出逻辑。', rememberScopes: ['once', 'session', 'workspace', 'always'] }} /> },
  50: { render: () => <FullPermissionDialog acknowledged={false} onAcknowledgedChange={noop} onConfirm={noop} onCancel={noop} /> },
};
