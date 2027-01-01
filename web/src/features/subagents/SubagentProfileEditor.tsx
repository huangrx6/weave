import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RoleProfileDialog, type ProfileTab } from './RoleProfileDialog';
import { Select } from '../../shared/ui/Select';
import { ResourceField, selectionMode, selectOptions } from './RoleResourceField';
import { ModelField } from '../models/ModelField';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import type { SubagentProfile, SubagentProfileResources, SubagentRuntimeOverrides } from '../../types/subagent-types';
import type { RoleMemorySection } from '../../types/role-memory';
import { ROLE_DOCUMENTS } from '../team/role-documents';
import { roleThinkingError, RoleRuntimeFields, RoleThinkingField, RoleToolAccess, usesFileTools } from './RoleRuntimeFields';
import './styles/subagent-settings.css';

function profileSignature(role: SubagentProfile) {
  const overrides = Object.entries(role.runtimeOverrides).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    ...role,
    toolProfileId: role.toolProfileId || '',
    permissionProfileId: role.permissionProfileId || '',
    runtimeOverrides: overrides,
  });
}

export function SubagentProfileEditor({
  initial,
  cwd,
  onClose,
  onSave,
  identityExtra, chat, chatIncomplete, action, presets,
  roleMemory,
  initialSection,
  memoryBusy = false,
  engineSection,
  externalModelSection,
  locationSection,
  permissionSection,
  isBuiltinEngine,
  weaveAccess = isBuiltinEngine,
  executionDirty,
  confirmAutomatic,
  validationError,
  resources: provided,
}: {
  initial: SubagentProfile;
  cwd: string;
  onClose: () => void;
  onSave: (profile: SubagentProfile) => Promise<void>;
  identityExtra?: ReactNode;
  chat: ReactNode;
  chatIncomplete?: boolean;
  action?: string;
  presets?: (choose: (patch: Pick<SubagentProfile, 'name' | 'description'>) => void) => ReactNode;
  roleMemory?: ReactNode;
  initialSection?: RoleMemorySection;
  memoryBusy?: boolean;
  engineSection?: ReactNode;
  externalModelSection?: ReactNode;
  locationSection?: ReactNode;
  permissionSection: (profileName?: string) => ReactNode;
  isBuiltinEngine: boolean;
  weaveAccess?: boolean;
  executionDirty?: boolean;
  confirmAutomatic?: boolean;
  validationError?: string;
  resources?: SubagentProfileResources | null;
}) {
  const showToast = useSettingsToast();
  const [draft, setDraft] = useState(initial);
  const [mcpMode, setMcpMode] = useState(() => selectionMode(initial.mcpServers));
  const [skillMode, setSkillMode] = useState(() => selectionMode(initial.skills));
  const [loaded, setResources] = useState<SubagentProfileResources | null>(null);
  const resources = provided ?? loaded;
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const preferencesId = useId();
  const initialTab = initialSection === 'soul' || initialSection === 'user' ? 'character'
    : initialSection && roleMemory ? 'memory' : 'identity';
  const [tab, setTab] = useState<ProfileTab>(initialTab);
  const panel = useRef<HTMLDivElement>(null);
  // A link from the detail panel opens the corresponding editable document.
  useEffect(() => {
    if (initialSection !== 'user' && initialSection !== 'soul') return;
    const field = initialSection === 'user' ? 'memory' : 'personality';
    const frame = requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLTextAreaElement>(`textarea[name="${field}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [initialSection]);
  function focusField(section: ProfileTab, selector: string) {
    setTab(section);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(selector)?.focus());
  }

  const confirmation = useActionConfirmation('subagent-confirm');
  const fileOnly = weaveAccess && usesFileTools(draft.runtimeOverrides.allowedTools);
  const profile = {
    ...draft,
    mcpServers: mcpMode === 'inherit' ? null : mcpMode === 'none' ? [] : draft.mcpServers,
    skills: skillMode === 'inherit' ? null : skillMode === 'none' ? [] : draft.skills,
  };
  const projectModel = draft.model === 'parent' ? '' : draft.model;
  const supportedThinking = resources?.models.find(model => model.id === projectModel)?.thinkingLevels;
  const harnessMissing = Boolean(draft.harnessId && resources && !resources.harnesses.some(row => row.id === draft.harnessId));
  const showToolProfiles = weaveAccess && Boolean((resources?.toolProfiles?.length ?? 0) > 0 || draft.toolProfileId);
  const showPermissionProfiles = weaveAccess && Boolean((resources?.permissionProfiles?.length ?? 0) > 0 || draft.permissionProfileId);
  const advancedCustomCount = Number(Boolean(draft.harnessId))
    + Number(Boolean(draft.toolProfileId)) + Number(Boolean(draft.permissionProfileId));
  const initialSignature = useMemo(() => profileSignature(initial), [initial]);
  const initialMcpMode = useMemo(() => selectionMode(initial.mcpServers), [initial]);
  const initialSkillMode = useMemo(() => selectionMode(initial.skills), [initial]);
  const dirty = Boolean(executionDirty) || profileSignature(profile) !== initialSignature
    || mcpMode !== initialMcpMode || skillMode !== initialSkillMode;
  useSettingsDraftGuard({ label: 'Bot 配置', dirty });
  useEffect(() => {
    if (provided || !weaveAccess) return;
    let current = true;
    setLoadError('');
    setResources(null);
    window.piApi.subagentProfileResources(cwd).then(result => { if (current) setResources(result); })
      .catch(cause => { if (current) setLoadError(errorText(cause)); });
    return () => { current = false; };
  }, [cwd, retry, provided, weaveAccess]);

  function update<K extends keyof SubagentProfile>(field: K, value: SubagentProfile[K]) {
    setDraft(previous => ({ ...previous, [field]: value }));
  }

  function changeOverride<K extends keyof SubagentRuntimeOverrides>(key: K, value: SubagentRuntimeOverrides[K]) {
    setDraft(previous => {
      const runtimeOverrides = { ...previous.runtimeOverrides };
      if (value === undefined) delete runtimeOverrides[key];
      else runtimeOverrides[key] = value;
      return { ...previous, runtimeOverrides };
    });
    if (key === 'allowedTools' && (value === 'read-only' || value === 'read-write') && mcpMode === 'picked' && !draft.mcpServers?.length) {
      setMcpMode(selectionMode(draft.mcpServers));
    }
  }

  async function persist(dismiss: ModalDismiss) {
    if (busy) return;
    if (!(draft.name.trim() && draft.description.trim())) {
      focusField('identity', draft.name.trim() ? '[name="description"]' : '[name="roleName"]');
      showToast('请填写 Bot 名称和职责描述。', 'error');
      return;
    }
    if (validationError) { showToast(validationError, 'error'); return; }
    if (isBuiltinEngine && roleThinkingError(draft.runtimeOverrides, supportedThinking)) {
      focusField('project', '.role-thinking-field .pi-select-trigger');
      return;
    }
    if (chatIncomplete) {
      focusField('chat', '[data-empty-choice] .pi-select-trigger');
      showToast('请勾选至少一个聊天资源，或将范围设为“不使用”。', 'error');
      return;
    }
    if (weaveAccess && ((mcpMode === 'picked' && !draft.mcpServers?.length) || (skillMode === 'picked' && !draft.skills?.length))) {
      focusField('access', '[data-empty-choice] .pi-select-trigger');
      showToast('请勾选至少一个资源，或将范围设为“不使用”。', 'error'); return;
    }
    setBusy(true);
    try {
      await onSave({ ...profile, toolProfileId: profile.toolProfileId || '', permissionProfileId: profile.permissionProfileId || '' });
      await dismiss(onClose);
    } catch (cause) {
      showToast(errorText(cause), 'error');
      setBusy(false);
    }
  }

  const loadingResources = loadError
    ? <button type="button" className="settings-outline" onClick={() => setRetry(value => value + 1)}>重新读取资源</button>
    : <p role="status">正在读取配置…</p>;
  const footerHint = {
    identity: roleMemory ? '名称、头像和职责在私聊、房间与项目中同步更新。' : '私聊、房间和项目共用这份 Bot 资料。',
    avatar: '头像随 Bot 资料一起保存。',
    character: '偏好随 Bot 跨项目使用，会发送给引擎。请勿填写敏感信息。',
    chat: '私聊和房间使用聊天空间的模型与权限，不连接项目执行主机。',
    project: '仅用于项目任务，聊天配置独立保存。',
    access: '适用于 Weave 内置引擎和托管 CLI 的项目对话。私聊和房间请在「聊天」中设置。',
    memory: '记忆更改即时生效。保存或取消只影响 Bot 资料。',
  };
  const notice = (tab === 'project' || tab === 'access') && draft.harnessId && (harnessMissing || !weaveAccess) && (
    <div className="role-missing-hint">
      <span>{harnessMissing
        ? `提示词方案「${draft.harnessId}」已不存在。`
        : `已为 Weave 保留提示词方案「${draft.harnessId}」。`}
        {weaveAccess && '可在「项目权限 → 高级设置」中更换方案。'}</span>
      <button type="button" className="settings-text-button" disabled={busy}
        onClick={() => update('harnessId', '')}>使用项目提示词</button>
    </div>
  );
  const access = weaveAccess && (!resources ? loadingResources : <>
    <section className="role-resources" aria-label="权限与能力">
      {isBuiltinEngine && permissionSection(resources.permissionProfiles?.find(row => row.id === draft.permissionProfileId)?.name || draft.permissionProfileId)}
      <RoleToolAccess toolProfile={resources.toolProfiles?.find(row => row.id === draft.toolProfileId)?.name || draft.toolProfileId}
        access={draft.runtimeOverrides.allowedTools} tools={resources.tools}
        onChange={value => changeOverride('allowedTools', value)} />
      <ResourceField title="MCP 服务" defaultLabel="使用方案允许的服务" disabled={fileOnly}
        mode={mcpMode} value={draft.mcpServers} options={resources.mcpServers.map(name => ({ id: name, name }))}
        onMode={setMcpMode} onChange={value => update('mcpServers', value)} />
      <ResourceField title="技能" defaultLabel="使用项目可用的技能"
        mode={skillMode} value={draft.skills} options={resources.skills} onMode={setSkillMode} onChange={value => update('skills', value)} />
    </section>

    <RoleRuntimeFields isBuiltinEngine={isBuiltinEngine} overrides={draft.runtimeOverrides} defaults={resources.defaults}
      model={draft.model} onModelChange={value => update('model', value)} onChange={changeOverride} customCount={advancedCustomCount}>
      <div className="role-editor-row">
        <span>提示词方案</span>
        <Select label="Bot 提示词方案" value={draft.harnessId}
          options={selectOptions(resources.harnesses, draft.harnessId, '使用项目方案')}
          onChange={value => update('harnessId', value)} />
      </div>
      {showToolProfiles && (
        <div className="role-editor-row">
          <span>工具方案</span>
          <Select label="Bot 工具方案" value={draft.toolProfileId || ''}
            options={selectOptions(resources.toolProfiles || [], draft.toolProfileId || '', '使用项目方案')}
            onChange={value => update('toolProfileId', value || undefined)} />
        </div>
      )}
      {showPermissionProfiles && (
        <div className="role-editor-row">
          <span>权限方案</span>
          <Select label="Bot 权限方案" value={draft.permissionProfileId || ''}
            options={selectOptions(resources.permissionProfiles || [], draft.permissionProfileId || '', '使用项目方案')}
            onChange={value => update('permissionProfileId', value || undefined)} />
        </div>
      )}
    </RoleRuntimeFields>
  </>);

  return <><RoleProfileDialog title={initial.id ? '编辑 Bot' : '新建 Bot'} action={action || '保存'}
    presets={presets?.(async patch => {
      if (draft.description && draft.description !== patch.description && !await confirmation.confirm({
        title: '用模板替换当前职责？', confirmLabel: '替换',
      })) return;
      setDraft(previous => ({ ...previous, ...patch, name: previous.name.trim() || patch.name }));
    })} chat={chat}
    footerHint={<span title={footerHint[tab]}>{footerHint[tab]}</span>}
    autoFocusFirstField={!initial.id}
    confirmSave={confirmAutomatic && {
      title: '启用完全权限？', description: `「${draft.name.trim()}」执行任务时会自动批准大多数操作。请核对项目和可用工具。`,
      confirmLabel: '启用并保存',
    }} busy={busy || memoryBusy}
    closeLabel={tab === 'memory' && !dirty ? '关闭' : '取消'}
    unavailable={(tab === 'memory' && !dirty) || Boolean(validationError) || (weaveAccess && !resources)}
    error={validationError || (weaveAccess && !resources ? loadError : null)}
    onClose={onClose} onSubmit={dismiss => void persist(dismiss)}
    onRequestClose={async dismiss => {
      if (!dirty || await confirmation.confirm({ title: '放弃未保存的 Bot 更改？', description: '这次编辑还没有保存。', confirmLabel: '放弃更改', tone: 'danger' })) void dismiss(onClose);
    }}
    draft={draft} onEdit={changes => setDraft(previous => ({ ...previous, ...changes }))}
    tab={tab} setTab={setTab} panel={panel} notice={notice} identityExtra={identityExtra}
    memory={roleMemory} access={access}
    characterTitle={<h3>{ROLE_DOCUMENTS.soul.title} <code translate="no">{ROLE_DOCUMENTS.soul.file}</code></h3>}
    preferences={
      <section className="role-character" aria-label={ROLE_DOCUMENTS.user.title}>
        <h3><label htmlFor={preferencesId}>{ROLE_DOCUMENTS.user.title}</label> <code translate="no">{ROLE_DOCUMENTS.user.file}</code></h3>
        <textarea id={preferencesId} name="memory" autoComplete="off" rows={5} maxLength={8000}
          value={draft.memory ?? ''} placeholder="例如，我习惯先看结论，希望用中文沟通…"
          onChange={event => update('memory', event.target.value)} />
      </section>
    }>
    <section className="role-execution-section" aria-label="执行引擎与模型">
      <h3>执行设置</h3>
      {engineSection}
      {!isBuiltinEngine ? externalModelSection : resources ? (
        <>
          <div className="role-field"><span>模型</span>
            <ModelField label="Bot 模型" value={projectModel} cwd={cwd} disabled={busy}
              caption={resources.models.find(model => model.id === projectModel)?.name}
              thinking={draft.runtimeOverrides.defaultThinking || 'default'}
              roleDefaults={{ maxThinking: draft.runtimeOverrides.maxThinking }}
              alternatives={[{ value: '', label: '使用项目默认模型', description: '未指定模型时，使用 Weave 为项目选择的模型。' }]}
              onChange={(model, level) => {
                if (model !== projectModel) update('model', model);
                const supported = resources.models.find(item => item.id === model)?.thinkingLevels;
                const previous = draft.runtimeOverrides.defaultThinking;
                if (level && level !== 'default') changeOverride('defaultThinking', level);
                else if (previous && (level === 'default' || (supported && !supported.includes(previous)))) {
                  changeOverride('defaultThinking', undefined);
                }
              }} />
          </div>
          <RoleThinkingField overrides={draft.runtimeOverrides} supportedThinking={supportedThinking} onChange={changeOverride} />
        </>
      ) : loadingResources}
      {locationSection}
    </section>
  </RoleProfileDialog>{confirmation.dialog}</>;
}
