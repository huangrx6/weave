import { useId, useState } from 'react';
import { ChevronUp } from 'lucide-react';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { InfoHint } from '../../shared/ui/InfoHint';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { SettingsProfileBinding, type ProfileBindingScope } from '../../shared/settings/SettingsProfileLibrary';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type {
  PermissionPolicyState,
  PermissionProfile,
  PermissionProfilePatch,
  PermissionProfilesSnapshot,
} from '../../types/permission-types';
import { permissionDraftError } from './permission-policy-editor';
import { PermissionPolicyFormFields } from './PermissionPolicyFormFields';

function cloneProfile(profile: PermissionProfile): PermissionProfile {
  return JSON.parse(JSON.stringify(profile)) as PermissionProfile;
}

export function PermissionProfileEditor({
  creating,
  source,
  snapshot,
  catalog,
  projectOverride,
  cwd,
  busy,
  onSave,
  onApply,
  onReset,
  onDelete,
  onCopy,
  onClose,
}: {
  creating: boolean;
  source: PermissionProfile;
  snapshot: PermissionProfilesSnapshot;
  catalog?: PermissionPolicyState['catalog'];
  projectOverride: boolean;
  cwd: string;
  busy: boolean;
  onSave: (payload: { mode: 'create' | 'edit'; profile: PermissionProfilePatch }, dismiss: ModalDismiss) => Promise<void>;
  onApply: (id: string, scope: ProfileBindingScope) => Promise<void>;
  onReset: (id: string, dismiss: ModalDismiss) => Promise<void>;
  onDelete: (id: string, dismiss: ModalDismiss) => Promise<void>;
  onCopy: (profile: PermissionProfile) => void;
  onClose: () => void;
}) {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [initial] = useState<PermissionProfile>(() =>
    creating
      ? { ...cloneProfile(source), id: '', name: '', builtin: false }
      : cloneProfile(source));
  const [draft, setDraft] = useState<PermissionProfile>(() => cloneProfile(initial));
  const [manualId, setManualId] = useState<string | null>(null);
  const [fallbackId] = useState(() => creating ? 'perm-' + crypto.randomUUID().slice(0, 8) : '');
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const menuId = useId();

  const nameSlug = draft.name.trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-]+$/g, '')
    .slice(0, 64);
  const suggestedId = nameSlug.length >= 2 ? nameSlug : draft.name.trim() ? fallbackId : '';
  const id = creating ? (manualId ?? suggestedId).trim() : initial.id;

  const identityChanged = draft.name !== initial.name || draft.description !== initial.description;
  const iconChanged = draft.icon?.shape !== initial.icon?.shape || draft.icon?.ink !== initial.icon?.ink;
  const policyChanged = JSON.stringify(draft.policy) !== JSON.stringify(initial.policy);
  const dirty = identityChanged || iconChanged || policyChanged
    || (creating && manualId !== null && manualId !== suggestedId);
  useSettingsDraftGuard({ label: '权限方案', dirty, saving: busy });

  let idIssue: string | null = null;
  if (creating && (draft.name.trim() || manualId !== null)) {
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) {
      idIssue = '请输入有效的方案 ID（2-64 位小写字母、数字、点、横线或下划线）。';
    } else if (snapshot.profiles.some(item => item.id === id)) {
      idIssue = '这个方案 ID 已存在，请更换其他 ID。';
    }
  }
  const canSave = (creating || dirty) && Boolean(id && draft.name.trim()) && !idIssue;

  function handleSave(dismiss: ModalDismiss) {
    if (!canSave) return;
    const ruleError = (creating || policyChanged) && permissionDraftError(draft.policy);
    if (ruleError) {
      showToast(ruleError, 'error');
      return;
    }
    void onSave({
      mode: creating ? 'create' : 'edit',
      profile: {
        id,
        ...((creating || identityChanged) && { name: draft.name.trim(), description: draft.description.trim() }),
        ...((creating || iconChanged) && { icon: draft.icon ?? null }),
        ...((creating || policyChanged) && { policy: draft.policy }),
      },
    }, dismiss);
  }

  async function handleReset(dismiss: ModalDismiss) {
    if (await confirmation.confirm({
      title: '恢复内置权限方案默认值？',
      description: `「${initial.name}」的预设模式、工具覆盖和高级规则将恢复为系统默认。`,
      confirmLabel: '恢复默认',
    })) {
      await onReset(initial.id, dismiss);
    }
  }

  async function handleDelete(dismiss: ModalDismiss) {
    if (!initial.builtin && await confirmation.confirm({
      title: '删除权限方案？',
      description: `使用此方案的项目、聊天或房间将恢复默认设置。如果 Bot 指定了「${initial.name}」，请先在 Bot 设置中更换方案。`,
      confirmLabel: '删除方案',
      tone: 'danger',
    })) {
      await onDelete(initial.id, dismiss);
    }
  }

  return <>
    <SettingsDialog layout="page"
      confirmSave={!creating && policyChanged && { title: '更新权限方案？', description: '引用此方案的项目、聊天和 Bot 都会使用新规则。', confirmLabel: '更新规则' }}
      className="permission-profile-dialog"
      title={creating ? '新建权限方案' : `编辑权限方案 · ${initial.name}`}
      action={creating ? '创建方案' : '保存方案'}
      busy={busy}
      loading={false}
      unavailable={!canSave}
      error={idIssue}
      onClose={onClose}
      onSubmit={handleSave}
      onRequestClose={async dismiss => {
        if (!dirty || await confirmation.confirm({
          title: '放弃更改？',
          description: creating ? '新建的权限方案尚未保存，放弃后将丢失填写的内容。' : `「${initial.name}」的本次修改将丢失。`,
          cancelLabel: '继续编辑',
          confirmLabel: '放弃更改',
          tone: 'danger',
        })) {
          await dismiss(onClose);
        }
      }}
      footerHint={!creating && (dismiss => <>
        <button
          type="button"
          className="dialog-text-action"
          aria-label="更多方案操作"
          aria-haspopup="menu"
          aria-expanded={Boolean(menuAnchor)}
          aria-controls={menuAnchor ? menuId : undefined}
          disabled={busy}
          onClick={event => setMenuAnchor(menuAnchor ? null : event.currentTarget)}
        >
          更多操作<ChevronUp aria-hidden="true" />
        </button>
        {menuAnchor && <ActionMenu
          id={menuId}
          anchor={menuAnchor}
          placement="above"
          className="settings-profile-menu"
          onClose={() => setMenuAnchor(null)}
          items={[
            { label: '复制为新方案', disabled: dirty, run: () => onCopy(initial) },
            ...(initial.builtin ? [{ label: '恢复系统默认', run: () => void handleReset(dismiss) }] : []),
            ...(!initial.builtin ? [{ label: '删除方案', destructive: true, dividerBefore: true, run: () => void handleDelete(dismiss) }] : []),
          ]}
        />}
      </>)}
    >
      <div className="settings-form-sections permission-policy permission-profile-editor">
        <section className="settings-form-section">
          <h3>基本信息与绑定</h3>
          <div className="profile-identity-grid">
            <label className="profile-identity-field">
              <span>方案名称</span>
              <input
                required
                maxLength={80}
                value={draft.name}
                placeholder="例如，只读审阅 / 敏感操作确认"
                onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
              />
            </label>
            <div className="profile-identity-field profile-identity-id">
              <span className="settings-field-heading">
                {creating ? <label htmlFor="permission-profile-id">方案 ID</label> : <span>方案 ID</span>}
                {creating && <InfoHint label="2 至 64 个小写字母、数字、点、横线或下划线，创建后不可更改。" />}
              </span>
              {creating ? <input
                id="permission-profile-id"
                maxLength={64}
                required
                value={manualId ?? suggestedId}
                aria-invalid={Boolean(idIssue)}
                placeholder="strict-review"
                onChange={event => setManualId(event.target.value)}
              /> : <code className="settings-profile-id">{id}</code>}
            </div>
            <label className="profile-identity-field profile-identity-desc">
              <span>说明</span>
              <input
                maxLength={240}
                value={draft.description}
                placeholder="简要说明这套权限规则适用的对话场景"
                onChange={event => setDraft(current => ({ ...current, description: event.target.value }))}
              />
            </label>
          </div>

          {!creating && <SettingsProfileBinding label="权限方案应用范围" id={id} snapshot={snapshot}
            projectOverride={projectOverride} dirty={dirty} busy={busy} onApply={onApply} />}
        </section>

        <PermissionPolicyFormFields
          policy={draft.policy}
          catalog={catalog}
          busy={busy}
          dirty={dirty}
          variant="embedded"
          previewLabel={draft.name.trim() || id}
          onChange={policy => setDraft(current => ({ ...current, policy }))}
          onEvaluate={(policy, call) => window.piApi.permissionEvaluateProfile({ cwd, policy, call })}
        />
      </div>
    </SettingsDialog>
    {confirmation.dialog}
  </>;
}
