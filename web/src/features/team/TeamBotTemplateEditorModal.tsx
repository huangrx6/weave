import { useMemo, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import type {
  TeamBotRoleKind,
  TeamBotTemplateCategoryId,
  TeamBotTemplateInput,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamExecutionHost,
} from '../../types/team';
import { AgentAvatarGrid } from '../subagents/AgentAvatarGrid';
import { avatarId as resolveAvatar } from '../subagents/role-avatars';
import { ModelField } from '../models/ModelField';
import { ThreadModelPicker } from './ThreadModelPicker';
import { BUILTIN_PERMISSION_OPTIONS } from './team-display';
import { ENGINE_META } from './TeamEngineBadge';
import { executionHostOptions, remoteEngineIssue } from './engine-selection';

const CATEGORY_OPTIONS: { value: TeamBotTemplateCategoryId; label: string }[] = [
  { value: 'lead', label: '统筹调度' },
  { value: 'engineering', label: '代码实现' },
  { value: 'quality', label: '质量审阅' },
  { value: 'research', label: '调研分析' },
  { value: 'custom', label: '自定义' },
];

const ROLE_OPTIONS: { value: TeamBotRoleKind; label: string }[] = [
  { value: 'lead', label: '团队负责人（Lead）' },
  { value: 'worker', label: '执行成员（Worker）' },
  { value: 'reviewer', label: '独立审阅官（Reviewer）' },
  { value: 'researcher', label: '研究员（Researcher）' },
];

export function TeamBotTemplateEditorModal({
  initial,
  mode,
  engines,
  hosts,
  onSave,
  onClose,
}: {
  initial?: Partial<TeamBotTemplateInput> | null;
  mode: 'create' | 'edit' | 'from_bot' | 'clone';
  engines: TeamEngineInfo[];
  hosts: TeamExecutionHost[];
  onSave: (input: TeamBotTemplateInput) => Promise<void>;
  onClose: () => void;
}) {
  const [compact, setCompact] = useState(mode === 'from_bot'
    && (!initial?.engineId || engines.some(engine => engine.id === initial.engineId)));
  const [name, setName] = useState(initial?.name || '');
  const [title, setTitle] = useState(initial?.title || '');
  const [category, setCategory] = useState<TeamBotTemplateCategoryId>(initial?.category || 'engineering');
  const [avatarId, setAvatarId] = useState(
    resolveAvatar(initial?.avatarId),
  );
  const [roleKind, setRoleKind] = useState<TeamBotRoleKind>(initial?.roleKind || 'worker');
  const [engineId, setEngineId] = useState(initial?.engineId || '');
  const [modelByEngine, setModelByEngine] = useState<Record<string, string>>({ [engineId]: initial?.engineModel || '' });
  const [effortByEngine, setEffortByEngine] = useState<Record<string, TeamBotTemplateInput['engineReasoning']>>({
    [engineId]: initial?.engineReasoning,
  });
  const [enginePermissionMode, setEnginePermissionMode] = useState<TeamEnginePermissionMode>(
    initial?.engineId === 'pi-studio' ? initial.enginePermissionMode || 'cli_default' : 'cli_default',
  );
  const isBuiltinEngine = engineId === 'pi-studio';
  const [tagsText, setTagsText] = useState((initial?.tags || []).join('，'));
  const [description, setDescription] = useState(initial?.description || '');
  const [instructions, setInstructions] = useState(initial?.instructions || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missingEngine = !!engineId && !engines.some(engine => engine.id === engineId);
  const sameEngine = engineId === (initial?.engineId || '');

  const [executionHostId, setExecutionHostId] = useState(initial?.executionHostId || 'local');
  const remote = executionHostId !== 'local';
  const engine = engines.find(item => item.id === engineId);
  const engineLaunchMode = sameEngine ? initial?.engineLaunchMode : 'chat';
  const remoteIssue = remoteEngineIssue(engine, engineLaunchMode);
  const model = modelByEngine[engineId] || '';

  const engineOptions = useMemo(() => {
    const base = [{ value: '', label: '创建 Bot 时选择' }];
    for (const e of engines) {
      const label = ENGINE_META[e.id]?.shortName || e.name;
      base.push({
        value: e.id,
        label: e.available ? `${label}（已就绪）` : label,
      });
    }
    return base;
  }, [engines]);

  const dialogTitle = mode === 'edit'
    ? `编辑模板 · ${initial?.name || ''}`
    : mode === 'from_bot'
      ? '保存为 Bot 模板'
      : mode === 'clone'
        ? '复制定制模板'
        : '新建模板';

  const dialogDesc = mode === 'from_bot'
    ? '模板保留头像、职责、工作方式和引擎配置，不包含性格、用户偏好和项目记录。'
    : '你可以使用同一份模板创建多个独立 Bot。';

  return (
    <SettingsDialog size={compact ? 'xs' : 'lg'} layout={compact ? 'dialog' : 'page'}
      footerHint={compact && <button type="button" className="dialog-text-action" disabled={busy}
        onClick={() => setCompact(false)}>完整编辑</button>}
      title={dialogTitle}
      description={dialogDesc}
      action={mode === 'edit' ? '保存修改' : '保存模板'}
      busy={busy}
      loading={false}
      error={missingEngine ? '原执行引擎不可用，请重新选择。' : (remote && remoteIssue) || error}
      unavailable={!name.trim() || missingEngine || (remote && !!remoteIssue)}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        setBusy(true);
        setError(null);
        try {
          const parsedTags = tagsText
            .split(/[,，、\s]+/)
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 8);
          await onSave({
            ...(mode === 'edit' && initial?.id ? { id: initial.id } : {}),
            name: name.trim(),
            title: title.trim(),
            category,
            avatarId,
            roleKind,
            engineId,
            engineModel: model.trim(),
            engineReasoning: effortByEngine[engineId] || 'default',
            enginePermissionMode: isBuiltinEngine ? enginePermissionMode : 'cli_default',
            engineLaunchMode, executionHostId,
            ...(remote && { defaultIsolation: 'workspace' }),
            capabilityMode: 'cli_native',
            enableTeamMcp: isBuiltinEngine && initial?.enableTeamMcp !== false,
            tags: parsedTags,
            description: description.trim(),
            instructions: instructions.trim(),
          });
          await dismiss(onClose);
        } catch (cause) {
          setBusy(false);
          setError(errorText(cause));
        }
      }}
    >
      <div className="team-bot-form studio-form-sections">
        {compact ? (
          <label className="settings-field">
            <span>模板名称 *</span>
            <input
              value={name}
              maxLength={100}
              placeholder="例如：Rust 性能专家 / OpenCode 全栈模板"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        ) : <>
          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>基础信息与分类</h3>
            </div>
            <div className="team-form-grid">
              <label className="settings-field">
                <span>模板名称 *</span>
                <input
                  value={name}
                  maxLength={100}
                  placeholder="例如：Rust 性能专家 / OpenCode 全栈模板"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="settings-field">
                <span>岗位头衔</span>
                <input
                  value={title}
                  maxLength={80}
                  placeholder="例如：高并发后端与基准压测"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            </div>

            <div className="team-form-grid team-form-grid-3">
              <div className="settings-field">
                <span>模板分类</span>
                <Select
                  label="模板分类"
                  value={category}
                  options={CATEGORY_OPTIONS}
                  onChange={(value) => setCategory(value as TeamBotTemplateCategoryId)}
                />
              </div>
              <div className="settings-field">
                <span>岗位类型</span>
                <Select
                  label="岗位类型"
                  value={roleKind}
                  options={ROLE_OPTIONS}
                  onChange={(value) => setRoleKind(value as TeamBotRoleKind)}
                />
              </div>
              <label className="settings-field">
                <span>标签（逗号或空格分隔）</span>
                <input
                  value={tagsText}
                  maxLength={120}
                  placeholder="例如，代码审阅，React"
                  onChange={(e) => setTagsText(e.target.value)}
                />
              </label>
            </div>
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>执行配置</h3>
            </div>
            <div className="team-form-grid team-form-grid-3">
              <div className="settings-field">
                <span>执行引擎</span>
                <Select
                  label="执行引擎"
                  value={engineId}
                  options={engineOptions}
                  placeholder="请重新选择执行引擎"
                  onChange={setEngineId}
                />
              </div>
              <div className="settings-field">
                <span>预设模型（可选）</span>
                {engine && !isBuiltinEngine ? (
                  <ThreadModelPicker field key={engineId} locked cwd="" label="预设模型" disabled={busy}
                    executors={[{ value: engineId, engineId, label: engine.name, remote }]}
                    value={{ actor: engineId, model, reasoning: effortByEngine[engineId] }}
                    onChange={next => {
                      setModelByEngine(prev => ({ ...prev, [engineId]: next.model }));
                      setEffortByEngine(prev => ({ ...prev, [engineId]: next.reasoning }));
                    }} />
                ) : (
                  <ModelField key={engineId} label="预设模型" disabled={busy || missingEngine}
                    value={isBuiltinEngine && model === 'parent' ? '' : model}
                    source={isBuiltinEngine && !remote ? undefined : { name: '自定义模型', models: [], custom: true }}
                    alternatives={[{ value: '', label: '使用项目默认模型', description: '项目任务没有指定模型时使用项目默认模型。' }]}
                    onChange={id => setModelByEngine(prev => ({ ...prev, [engineId]: id }))} />
                )}
              </div>
              {isBuiltinEngine && (
                <div className="settings-field">
                  <span>操作审批</span>
                  <Select
                    label="操作审批"
                    value={enginePermissionMode}
                    options={BUILTIN_PERMISSION_OPTIONS}
                    onChange={(value) => setEnginePermissionMode(value as TeamEnginePermissionMode)}
                  />
                </div>
              )}
              {(remote || (engine && !isBuiltinEngine)) && <div className="settings-field">
                <span>执行位置</span>
                <Select label="执行位置" value={executionHostId} disabled={!remote && !!remoteIssue}
                  options={executionHostOptions(hosts, executionHostId, remoteIssue)} onChange={setExecutionHostId} />
              </div>}
            </div>
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head"><h3>默认头像</h3></div>
            <AgentAvatarGrid roleName={name} label="选择模板默认头像" value={avatarId} onChange={setAvatarId} />
          </section>

          <section className="studio-form-section">
            <div className="studio-form-section-head">
              <h3>简介与工作方式</h3>
            </div>
            <label className="settings-field">
              <span>模板简介</span>
              <textarea
                rows={2}
                value={description}
                maxLength={600}
                placeholder="一句话说明这个岗位模板擅长什么任务与交付标准…"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>

            <label className="settings-field">
              <span>默认工作方式</span>
              <textarea
                rows={4}
                value={instructions}
                maxLength={12000}
                placeholder="填写编码规范、审阅清单、验证习惯或协作要求…"
                onChange={(e) => setInstructions(e.target.value)}
              />
            </label>
          </section>
        </>}
      </div>
    </SettingsDialog>
  );
}
