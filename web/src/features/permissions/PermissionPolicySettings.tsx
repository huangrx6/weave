import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Accordion } from '../../shared/ui/Accordion';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { automaticProfileIcon } from '../../shared/settings/profile-icon';
import { profileBindingLabel, profileBindingNotice } from '../../shared/settings/profile-bindings';
import { ProfileProjectContext, SettingsProfileDefaults, SettingsProfileLibrary, type ProfileBindingScope } from '../../shared/settings/SettingsProfileLibrary';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type {
  PermissionMode,
  PermissionPolicy,
  PermissionPolicyState,
  PermissionProfile,
  PermissionProfilePatch,
  PermissionProfilesSnapshot,
  PermissionScope,
} from '../../types/permission-types';
import { permissionDraftError, permissionScopeKey, permissionWrites } from './permission-policy-editor';
import { PERMISSION_DECISION_LABELS, PermissionPolicyFormFields } from './PermissionPolicyFormFields';
import { PermissionPresetGlyph } from './PermissionPresetGlyph';
import { PermissionProfileEditor } from './PermissionProfileEditor';
import './styles/permission-policy.css';

type PermissionPolicySettingsProps = {
  cwd?: string;
  sessionId?: string;
  className?: string;
  embedded?: boolean;
  initialProfiles?: PermissionProfilesSnapshot;
  onPolicyChanged?: (state: PermissionPolicyState) => void;
  onProfilesUpdated?: (snapshot: PermissionProfilesSnapshot) => void;
};

type EditorState = {
  kind: 'create' | 'edit';
  source: PermissionProfile;
};

const PRESET_LABEL: Record<PermissionMode, string> = {
  ask: '严格确认',
  smart: '帮我批准',
  full: '完全权限',
};

function clonePolicy(policy: PermissionPolicy): PermissionPolicy {
  return JSON.parse(JSON.stringify(policy)) as PermissionPolicy;
}

function scopeAvailable(scope: PermissionScope, cwd?: string, sessionId?: string) {
  if (scope === 'workspace') return Boolean(cwd);
  if (scope === 'session') return Boolean(sessionId);
  return true;
}

function policyForScope(snapshot: PermissionPolicyState, scope: PermissionScope) {
  const configured = snapshot.scopes[scope];
  if (configured) return configured;
  if (scope === 'session') return snapshot.scopes.workspace || snapshot.scopes.user;
  if (scope === 'workspace') return snapshot.scopes.user;
  return snapshot.scopes.user;
}

export function PermissionPolicySettings(props: PermissionPolicySettingsProps) {
  return <PermissionPolicyWorkspace key={JSON.stringify([props.cwd || '', props.sessionId || ''])} {...props} />;
}

function PermissionPolicyWorkspace({
  cwd = '',
  sessionId = '',
  className = '',
  embedded = false,
  initialProfiles,
  onPolicyChanged,
  onProfilesUpdated,
}: PermissionPolicySettingsProps) {
  const project = useContext(ProfileProjectContext);
  const scopeLabels: Record<PermissionScope, string> = {
    user: '项目默认',
    workspace: project?.label ?? '当前项目',
    session: '当前会话',
  };
  const showToast = useSettingsToast();
  const actionConfirmation = useActionConfirmation();
  const [profilesSnapshot, setProfilesSnapshot] = useState<PermissionProfilesSnapshot | undefined>(initialProfiles);
  const [policyState, setPolicyState] = useState<PermissionPolicyState | null>(null);
  const [loading, setLoading] = useState(!initialProfiles);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);

  const [overrideScope, setOverrideScope] = useState<PermissionScope>(sessionId ? 'session' : cwd ? 'workspace' : 'user');
  const [overrideDraft, setOverrideDraft] = useState<PermissionPolicy | null>(null);
  const [overrideEdited, setOverrideEdited] = useState(false);
  const [overrideOp, setOverrideOp] = useState<'' | 'save' | 'reset'>('');

  const generation = useRef(0);
  const updatedProfilesRef = useRef(onProfilesUpdated);
  updatedProfilesRef.current = onProfilesUpdated;
  const policyChangedRef = useRef(onPolicyChanged);
  policyChangedRef.current = onPolicyChanged;

  useEffect(() => {
    if (initialProfiles) setProfilesSnapshot(initialProfiles);
  }, [initialProfiles]);

  const adoptPolicyState = useCallback((next: PermissionPolicyState, preferredScope: PermissionScope) => {
    setPolicyState(next);
    const chosen = scopeAvailable(preferredScope, next.cwd, next.sessionId)
      ? preferredScope
      : next.sessionId
        ? 'session'
        : next.cwd
          ? 'workspace'
          : 'user';
    setOverrideScope(chosen);
    setOverrideDraft(clonePolicy(policyForScope(next, chosen)));
    setOverrideEdited(false);
  }, []);

  const loadAll = useCallback(async () => {
    const ticket = ++generation.current;
    setLoading(true);
    setLoadError('');
    try {
      await permissionWrites.waitForContext(cwd, sessionId);
      const [profilesNext, policyNext] = await Promise.all([
        window.piApi.permissionProfiles(cwd),
        window.piApi.permissionPolicyGet({ cwd, sessionId }),
      ]);
      if (generation.current !== ticket) return;
      setProfilesSnapshot(profilesNext);
      updatedProfilesRef.current?.(profilesNext);
      adoptPolicyState(policyNext, sessionId ? 'session' : cwd ? 'workspace' : 'user');
    } catch (reason) {
      if (generation.current === ticket) setLoadError(errorText(reason));
    } finally {
      if (generation.current === ticket) setLoading(false);
    }
  }, [cwd, sessionId, adoptPolicyState]);

  useEffect(() => {
    void loadAll();
    return () => { generation.current += 1; };
  }, [loadAll]);

  function fallbackSource(scope: PermissionScope) {
    return scope === 'session' && policyState?.scopes.workspace ? `${scopeLabels.workspace}规则` : '项目默认规则';
  }
  const savedOverridePolicy = policyState?.scopes[overrideScope];
  const overrideDirty = overrideEdited && (!savedOverridePolicy || JSON.stringify(overrideDraft) !== JSON.stringify(savedOverridePolicy));
  const projectPolicy = policyState?.scopes.workspace;
  const boundPolicy = profilesSnapshot?.profiles.find(p => p.id === profilesSnapshot.workspaceProfileId)?.policy;
  const customProjectRules = Boolean(projectPolicy && JSON.stringify(projectPolicy) !== JSON.stringify(boundPolicy));
  useSettingsDraftGuard({ label: '项目权限规则', dirty: overrideDirty, saving: Boolean(overrideOp) });

  function acceptProfiles(next: PermissionProfilesSnapshot) {
    setProfilesSnapshot(next);
    updatedProfilesRef.current?.(next);
  }

  async function refreshLivePolicy() {
    try {
      const nextPolicy = await window.piApi.permissionPolicyGet({ cwd, sessionId });
      if (overrideDirty) setPolicyState(nextPolicy);
      else adoptPolicyState(nextPolicy, overrideScope);
      policyChangedRef.current?.(nextPolicy);
    } catch (reason) {
      setLoadError('方案已保存，重新读取项目权限失败。' + errorText(reason));
    }
  }

  async function handleSaveProfile(
    payload: { mode: 'create' | 'edit'; profile: PermissionProfilePatch },
    dismiss: ModalDismiss,
  ) {
    setBusy(true);
    try {
      const next = await window.piApi.savePermissionProfile({ cwd, ...payload });
      acceptProfiles(next);
      await dismiss(() => setEditor(null));
      if (payload.profile.policy) await refreshLivePolicy();
      showToast(payload.mode === 'create' ? '权限方案已创建。' : '权限方案已保存。');
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyProfile(id: string, scope: ProfileBindingScope) {
    if (customProjectRules && (scope === 'inherit' || scope === 'workspace')) {
      if (!await actionConfirmation.confirm({
        title: '替换项目自定义权限？',
        description: '切换方案会替换当前项目单独保存的权限规则。其他项目和聊天空间不受影响。',
        confirmLabel: '替换规则',
        tone: 'danger',
      })) return;
    }
    setBusy(true);
    try {
      const next = await window.piApi.selectPermissionProfile({ cwd, id, scope });
      acceptProfiles(next);
      if (scope !== 'temporary' && scope !== 'room') await refreshLivePolicy();
      showToast(profileBindingNotice(scope, project));
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetProfile(id: string, dismiss: ModalDismiss) {
    setBusy(true);
    try {
      const next = await window.piApi.resetPermissionProfile({ cwd, id });
      acceptProfiles(next);
      await dismiss(() => setEditor(null));
      await refreshLivePolicy();
      showToast('已恢复权限方案默认值。');
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProfile(id: string, dismiss: ModalDismiss) {
    setBusy(true);
    try {
      const next = await window.piApi.deletePermissionProfile({ cwd, id });
      acceptProfiles(next);
      await dismiss(() => setEditor(null));
      await refreshLivePolicy();
      showToast('权限方案已删除。');
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function selectOverrideScope(nextScope: PermissionScope) {
    if (!policyState || !scopeAvailable(nextScope, policyState.cwd, policyState.sessionId) || nextScope === overrideScope) return;
    if (overrideDirty) {
      const accepted = await actionConfirmation.confirm({
        title: '放弃未保存的权限更改？',
        description: `切换后将显示「${scopeLabels[nextScope]}」的权限规则。`,
        confirmLabel: '丢弃并切换',
        tone: 'danger',
      });
      if (!accepted) return;
    }
    setOverrideScope(nextScope);
    setOverrideDraft(clonePolicy(policyForScope(policyState, nextScope)));
    setOverrideEdited(false);
  }

  async function saveOverride() {
    if (!overrideDraft) return;
    const err = permissionDraftError(overrideDraft);
    if (err) {
      showToast(err, 'error');
      return;
    }
    const accepted = await actionConfirmation.confirm({
      title: `确认保存${scopeLabels[overrideScope]}权限设置？`,
      description: '保存后将从下一次工具调用开始生效。',
      cancelLabel: '返回修改',
      confirmLabel: '确认保存',
      kind: 'save',
    });
    if (!accepted) return;
    setOverrideOp('save');
    try {
      const next = await permissionWrites.run(
        permissionScopeKey(overrideScope, cwd, sessionId),
        () => window.piApi.permissionPolicySet({ scope: overrideScope, cwd, sessionId, policy: overrideDraft }),
      );
      adoptPolicyState(next, overrideScope);
      policyChangedRef.current?.(next);
      if (overrideScope === 'user') {
        const latestProfiles = await window.piApi.permissionProfiles(cwd);
        acceptProfiles(latestProfiles);
      }
      showToast('项目权限规则已保存，从下一次工具调用开始生效。');
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setOverrideOp('');
    }
  }

  async function resetOverride() {
    if (!policyState) return;
    const accepted = await actionConfirmation.confirm({
      title: overrideScope === 'user' ? '恢复项目空间默认权限？' : `使用${fallbackSource(overrideScope)}？`,
      description: overrideScope === 'user'
        ? '将项目空间默认权限恢复为“帮我批准”的初始规则？'
        : `移除「${scopeLabels[overrideScope]}」的单独设置，改用${fallbackSource(overrideScope)}。`,
      confirmLabel: overrideScope === 'user' ? '恢复默认' : '确认移除',
      tone: 'danger',
    });
    if (!accepted) return;
    setOverrideOp('reset');
    try {
      const next = await permissionWrites.run(
        permissionScopeKey(overrideScope, cwd, sessionId),
        async () => {
          if (overrideScope === 'workspace' && profilesSnapshot?.workspaceProfileId) {
            const profiles = await window.piApi.selectPermissionProfile({ cwd, id: profilesSnapshot.mainProfileId, scope: 'inherit' });
            acceptProfiles(profiles);
            return window.piApi.permissionPolicyGet({ cwd, sessionId });
          }
          return window.piApi.permissionPolicyReset({ scope: overrideScope, cwd, sessionId });
        },
      );
      adoptPolicyState(next, overrideScope);
      policyChangedRef.current?.(next);
      if (overrideScope === 'user') {
        const latestProfiles = await window.piApi.permissionProfiles(cwd);
        acceptProfiles(latestProfiles);
      }
      showToast(overrideScope === 'user' ? '已恢复项目空间默认权限。' : `已改用${fallbackSource(overrideScope)}。`);
    } catch (reason) {
      showToast(errorText(reason), 'error');
    } finally {
      setOverrideOp('');
    }
  }

  function createProfile() {
    if (!profilesSnapshot) return;
    const base = profilesSnapshot.profiles.find(item => item.id === profilesSnapshot.mainProfileId)
      ?? profilesSnapshot.profiles[0];
    if (!base) return;
    setEditor({ kind: 'create', source: { ...base, icon: null } });
  }

  const ready = Boolean(profilesSnapshot) && !loadError;
  const bodyReveal = useDeferredEnter(ready);
  const pageClass = `${embedded ? 'permission-policy is-embedded' : 'settings-preference-page permission-policy'} ${className}`.trim();

  return <div className={pageClass} aria-label="权限策略">
    {!embedded && <SettingsPageHeader title="权限策略" />}

    {ready && profilesSnapshot && <SettingsProfileDefaults label="权限方案" snapshot={profilesSnapshot}
      projectHint="Bot 和会话可另设权限。明确拒绝的操作始终禁止。"
      chatHint="Bot 和会话只能收紧权限，手动授权仅限本次。"
      roomHint="即使选择完全权限，房间仍只允许逐次确认的只读调用。"
      busy={busy || loading || Boolean(overrideOp)} onApply={handleApplyProfile} />}

    <SettingsProfileLibrary
      title="权限方案"
      count={ready && profilesSnapshot ? profilesSnapshot.profiles.length : 0}
      actions={
        <button
          type="button"
          className="settings-save"
          aria-haspopup="dialog"
          disabled={!ready || busy}
          onClick={createProfile}
        >
          <Plus aria-hidden="true" />新建方案
        </button>
      }
    >
      {loading && !profilesSnapshot && <PageLoading>正在读取权限方案…</PageLoading>}
      {loadError && <div className="settings-load-error">
        <p role="alert">{loadError}</p>
        <button type="button" className="settings-outline" onClick={() => void loadAll()}>重新加载权限策略</button>
      </div>}
      {ready && profilesSnapshot && (() => {
        const tierOrder: Record<string, number> = { 'strict-ask': 0, 'smart-default': 1, 'full-access': 2 };
        const builtins = profilesSnapshot.profiles
          .filter(p => p.builtin)
          .sort((a, b) => (tierOrder[a.id] ?? 9) - (tierOrder[b.id] ?? 9));
        const customs = profilesSnapshot.profiles.filter(p => !p.builtin);

        const renderMeta = (profile: PermissionProfile) => {
          const binding = profileBindingLabel(profilesSnapshot, profile.id);
          const preset = profile.policy.preset;
          const overrideCount = Object.keys(profile.policy.tools || {}).length;
          const ruleCount = profile.policy.rules.length;
          const defaultDecision = PERMISSION_DECISION_LABELS[profile.policy.default];
          const extras = [
            overrideCount > 0 && `${overrideCount} 项工具例外`,
            ruleCount > 0 && `${ruleCount} 条规则`,
          ].filter(Boolean).join(' · ') || '内置规则';
          return { binding, isActive: Boolean(binding), preset, defaultDecision, extras };
        };

        return <>
          <div className={`settings-preference-card perm-console${bodyReveal ? ' settings-async-ready' : ''}`} role="group" aria-label="内置权限方案">
            {builtins.map(profile => {
              const { binding, isActive, preset, defaultDecision, extras } = renderMeta(profile);
              return <button
                key={profile.id}
                type="button"
                className={`perm-col${isActive ? ' is-active' : ''}`}
                aria-label={'编辑' + profile.name}
                aria-haspopup="dialog"
                onClick={() => setEditor({ kind: 'edit', source: profile })}
              >
                <div className="perm-col-top">
                  {binding
                    ? <span className="perm-live-tag"><i aria-hidden="true" />{binding}</span>
                    : <span className="perm-idle-tag">内置方案</span>}
                </div>

                <div className="perm-col-emblem">
                  <span className="perm-glyph-tile"><PermissionPresetGlyph preset={preset} /></span>
                  <strong title={PRESET_LABEL[preset] || preset}>{profile.name}</strong>
                </div>

                {profile.description && <p className="perm-col-desc">{profile.description}</p>}

                <dl className="perm-spec-list">
                  <div>
                    <dt>默认决策</dt>
                    <dd>{defaultDecision}</dd>
                  </div>
                  <div>
                    <dt>策略规则</dt>
                    <dd>{extras}</dd>
                  </div>
                </dl>
              </button>;
            })}
          </div>

          {customs.length > 0 && <div className="permission-custom-section">
            <h3 className="permission-custom-heading">自定义方案 <span>{customs.length}</span></h3>
            <div className="settings-preference-card perm-custom-deck">
              {customs.map(profile => {
                const { binding, preset, defaultDecision, extras } = renderMeta(profile);
                return <button
                  key={profile.id}
                  type="button"
                  className="perm-custom-row"
                  aria-label={'编辑' + profile.name}
                  aria-haspopup="dialog"
                  onClick={() => setEditor({ kind: 'edit', source: profile })}
                >
                  <span className="perm-glyph-tile"><PermissionPresetGlyph preset={preset} /></span>
                  <div className="perm-custom-head">
                    <strong title={profile.description || undefined}>{profile.name}</strong>
                    {binding && <span className="perm-live-tag"><i aria-hidden="true" />{binding}</span>}
                  </div>
                  <div className="perm-custom-end">
                    <span>{PRESET_LABEL[preset] || preset} · 默认{defaultDecision} · {extras}</span>
                  </div>
                </button>;
              })}
            </div>
          </div>}
        </>;
      })()}
    </SettingsProfileLibrary>

    {policyState && overrideDraft && <div className="settings-preference-groups permission-live-groups">
      <Accordion
        className="settings-preference-card permission-live-overrides"
        summary="项目权限细则"
        badge={`${scopeLabels[policyState.effectiveScope]} · ${PRESET_LABEL[policyState.effectivePolicy.preset]}`}
      >
        <div className="permission-live-body">
          <div className="settings-segments permission-policy-scopes" role="group" aria-label="权限规则适用范围">
            {(Object.keys(scopeLabels) as PermissionScope[]).map((item) => {
              const available = scopeAvailable(item, policyState.cwd, policyState.sessionId);
              const configured = item === 'user' || Boolean(policyState.scopes[item]);
              return <button
                key={item}
                type="button"
                aria-pressed={overrideScope === item}
                disabled={!available || busy || Boolean(overrideOp)}
                title={!available ? item === 'workspace' ? '打开项目后可配置' : '打开会话后可配置' : undefined}
                onClick={() => void selectOverrideScope(item)}
              >
                <span>{scopeLabels[item]}</span>
                <small>{item === 'user' ? '默认规则' : !available ? '未打开' : configured ? '已单独设置' : fallbackSource(item)}</small>
              </button>;
            })}
          </div>

          <PermissionPolicyFormFields
            key={overrideScope}
            policy={overrideDraft}
            catalog={policyState.catalog}
            busy={busy || Boolean(overrideOp)}
            dirty={overrideDirty}
            variant="embedded"
            previewLabel={scopeLabels[overrideScope]}
            onChange={(next) => { setOverrideDraft(next); setOverrideEdited(true); }}
            onEvaluate={(policy, call) => window.piApi.permissionEvaluate({
              cwd,
              sessionId,
              scope: overrideScope,
              policy,
              call,
            })}
          />

          <footer className={`permission-policy-actions permission-live-footer${overrideDirty ? ' is-dirty' : ''}`}>
            <div className="permission-save-state">
              <strong>{scopeLabels[overrideScope]}权限</strong>
              <span>{overrideDirty ? '有未保存的更改' : savedOverridePolicy ? '与已保存策略一致' : `正在使用${fallbackSource(overrideScope)}`}</span>
            </div>
            <div className="permission-save-buttons">
              {(overrideScope === 'user' || policyState.scopes[overrideScope]) && (
                <button type="button" className="settings-outline" disabled={busy || Boolean(overrideOp)} onClick={() => void resetOverride()}>
                  {overrideOp === 'reset' ? '恢复中…' : overrideScope === 'user' ? '恢复默认' : `使用${fallbackSource(overrideScope)}`}
                </button>
              )}
              <button type="button" className="settings-save" disabled={!overrideDirty || busy || Boolean(overrideOp)} onClick={() => void saveOverride()}>
                {overrideOp === 'save' ? '保存中…' : '保存规则'}
              </button>
            </div>
          </footer>
        </div>
      </Accordion>
    </div>}

    {editor && profilesSnapshot && <PermissionProfileEditor
      key={`${editor.kind}:${editor.source.id}`}
      creating={editor.kind === 'create'}
      source={editor.source}
      snapshot={profilesSnapshot}
      catalog={policyState?.catalog}
      projectOverride={customProjectRules}
      cwd={cwd}
      busy={busy}
      onSave={handleSaveProfile}
      onApply={handleApplyProfile}
      onReset={handleResetProfile}
      onDelete={handleDeleteProfile}
      onCopy={source => setEditor({ kind: 'create',
        source: { ...source, icon: source.icon ?? automaticProfileIcon('permissions', source.id) } })}
      onClose={() => setEditor(null)}
    />}
    {actionConfirmation.dialog}
  </div>;
}
