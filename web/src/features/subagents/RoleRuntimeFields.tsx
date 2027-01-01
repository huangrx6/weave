import { useId, useState, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Accordion } from '../../shared/ui/Accordion';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { concreteThinkingLevels } from '../../types/model-types';
import type { SubagentConfig, SubagentRuntimeOverrides, SubagentThinking } from '../../types/subagent-types';
import toolDescriptions from '../../../../assets/settings/builtin-tool-descriptions.zh-CN.json';

type Access = SubagentRuntimeOverrides['allowedTools'];
type Props = {
  defaults: SubagentConfig;
  supportedThinking?: SubagentThinking[];
  overrides: SubagentRuntimeOverrides;
  onChange: <K extends keyof SubagentRuntimeOverrides>(key: K, value: SubagentRuntimeOverrides[K]) => void;
};
const inherit = 'inherit';
const options = (entries: Record<string, string>): SelectOption[] => Object.entries(entries).map(([value, label]) => ({ value, label }));
const accessLabels = { inherit: '按工具方案', 'read-only': '只读文件', 'read-write': '读写文件', custom: '自选工具' };
export function usesFileTools(access: Access) { return access === 'read-only' || access === 'read-write'; }

export function RoleToolAccess({ access, toolProfile, tools, onChange }: {
  access: Access; toolProfile?: string; tools: string[]; onChange: (next: Access) => void;
}) {
  const [filter, setFilter] = useState('');
  const mode = Array.isArray(access) ? 'custom' : access === 'parent' ? inherit : access ?? inherit;
  const descriptions: Record<string, string> = toolDescriptions;
  const choices = Array.isArray(access) ? [...new Set([...tools, ...access])].filter(name =>
    (name + ' ' + (descriptions[name] || '')).toLowerCase().includes(filter.trim().toLowerCase())) : [];
  const help = {
    inherit: toolProfile ? `使用「${toolProfile}」中启用的工具。` : '使用项目在「工具与权限」中启用的工具。',
    'read-only': '可以读取文件、列目录和搜索内容。终端、MCP 和其他扩展工具均关闭。',
    'read-write': '可以读取、搜索、新建和编辑文件。终端、MCP 和其他扩展工具均关闭。',
    custom: '只允许勾选的本地工具。未勾选时禁用本地工具，MCP 服务单独设置。',
  };
  return <section className="role-editor-block">
    <div className="role-editor-row"><h3>本地工具</h3>
      <Select label="Bot 本地工具" value={mode} options={options(accessLabels)}
        onChange={next => onChange(next === inherit ? undefined : next === 'custom' ? [] : next as Exclude<Access, string[] | undefined>)} />
    </div>
    <p>{help[mode]}</p>
    {Array.isArray(access) && <div className="role-resource-choices">
      <input type="search" aria-label="筛选 Bot 工具" placeholder="搜索工具名或说明" value={filter} onChange={e => setFilter(e.target.value)} />
      <div className="role-resource-list role-tool-list">{choices.map(name => <label key={name} title={descriptions[name]}>
        <input type="checkbox" checked={access.includes(name)} onChange={e => onChange(e.target.checked ? [...access, name] : access.filter(id => id !== name))} />
        <span>{name}{!tools.includes(name) && '（当前不可用）'}</span></label>)}
        {!choices.length && <p>没有匹配的工具</p>}</div>
    </div>}
  </section>;
}

type ChoiceKey = 'defaultMode' | 'backgroundEnabled' | 'supervisorEnabled' | 'worktreeIsolation' | 'budgetAction';
type NumberKey = 'maxConcurrent' | 'maxSpawns' | 'waitTimeoutMs' | 'taskTimeoutMs' | 'supervisorTimeoutMs'
  | 'worktreeLimit' | 'budgetTokens' | 'budgetCostUsd';
const thinking = { off: '关闭', minimal: '极少', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大' };
const yesNo = { true: '允许', false: '关闭' };

export function roleThinkingError({ defaultThinking, maxThinking }: SubagentRuntimeOverrides, supportedThinking?: SubagentThinking[]) {
  if (defaultThinking && supportedThinking && !supportedThinking.includes(defaultThinking)) {
    return '当前模型不支持这个强度，请重新选择。';
  }
  if (defaultThinking && maxThinking && concreteThinkingLevels.indexOf(defaultThinking) > concreteThinkingLevels.indexOf(maxThinking)) {
    return `此 Bot 的思考强度上限为「${thinking[maxThinking]}」，请降低强度或在「项目权限 → 高级设置」中调整上限。`;
  }
  return '';
}

export function RoleThinkingField({ overrides, supportedThinking, onChange }: Omit<Props, 'defaults'>) {
  const messageId = useId();
  const error = roleThinkingError(overrides, supportedThinking);
  return <div className="role-field role-thinking-field" role="group" aria-label="思考强度"
    aria-invalid={error ? true : undefined} aria-describedby={error ? messageId : undefined}>
    <span>思考强度</span>
    <Select label="Bot 默认思考强度" value={overrides.defaultThinking || inherit}
      options={[{ value: inherit, label: overrides.maxThinking ? `使用上限 · ${thinking[overrides.maxThinking]}` : '使用模型默认强度' },
        ...concreteThinkingLevels.map(value => {
          const disabled = supportedThinking !== undefined && !supportedThinking.includes(value);
          return { value, label: thinking[value] + (disabled ? '（模型不支持）' : ''), disabled };
        })]}
      onChange={value => onChange('defaultThinking', value === inherit ? undefined : value as SubagentThinking)} />
    {error && <small id={messageId} className="role-field-error" role="alert">{error}</small>}
  </div>;
}

export function RoleRuntimeFields({
  defaults,
  overrides,
  onChange,
  customCount = 0,
  isBuiltinEngine,
  model, onModelChange,
  children,
}: Props & {
  customCount?: number;
  isBuiltinEngine: boolean;
  model: string;
  onModelChange: (model: string) => void;
  children?: ReactNode;
}) {
  const toast = useSettingsToast();
  // Direct project runs and explicit # assignments share a sparse record.
  // Empty values skip the assignment defaults. Preserve them on unrelated edits.
  const delegationCount = Object.keys(overrides).filter(key => !['allowedTools', 'defaultThinking', 'maxThinking'].includes(key)).length
    + Number(model === 'parent') + Number(overrides.allowedTools === 'parent')
    + Number(overrides.defaultThinking === '') + Number(overrides.maxThinking === '');
  const count = customCount + (isBuiltinEngine ? Number(!!overrides.maxThinking) + delegationCount : 0);
  const background = overrides.backgroundEnabled ?? defaults.backgroundEnabled;
  const isolated = (overrides.worktreeIsolation ?? defaults.worktreeIsolation) !== 'off';
  function choice(key: ChoiceKey, label: string, values: Record<string, string>, disabled = false) {
    const common = values[String(defaults[key])];
    return <div className="role-editor-row"><span>{label}</span>
      <Select label={'Bot ' + label} disabled={disabled} value={overrides[key] === undefined ? inherit : String(overrides[key])}
        options={[{ value: inherit, label: '默认 · ' + common }, ...options(values)]}
        onChange={next => onChange(key, next === inherit ? undefined : typeof defaults[key] === 'boolean'
          ? next === 'true' : next as Exclude<SubagentRuntimeOverrides[ChoiceKey], boolean>)} />
    </div>;
  }
  function numeric(key: NumberKey, label: string, min: number, max: number, unit: string, disabled = false, scale = 1, step = '1') {
    const value = overrides[key];
    const id = 'role-' + key;
    return <div className="role-editor-row"><label htmlFor={id}>{label}</label><div className="role-number">
      <input id={id} type="number" min={min} max={max} step={step} disabled={disabled}
        inputMode={step === '1' ? 'numeric' : 'decimal'} aria-describedby={id + '-unit'}
        value={value === undefined ? '' : value / scale} placeholder={'默认 · ' + (defaults[key] / scale)}
        onChange={event => onChange(key, event.target.value === '' ? undefined
          : scale === 1 ? event.target.valueAsNumber : Math.round(event.target.valueAsNumber * scale))} />
      <small id={id + '-unit'}>{unit}</small>
      {value !== undefined && <button type="button" aria-label={label + '恢复默认'} title="恢复默认" disabled={disabled}
        onClick={event => {
          event.currentTarget.parentElement?.querySelector('input')?.focus();
          onChange(key, undefined);
        }}><RotateCcw aria-hidden="true" /></button>}
    </div></div>;
  }
  function group(title: string, fields: ReactNode) {
    return <section className="role-runtime-group"><h4>{title}</h4><div className="role-runtime-fields">{fields}</div></section>;
  }
  return <Accordion className="subagent-form-disclosure role-run-defaults" summary="高级设置"
    description={isBuiltinEngine ? '提示词、工具与权限方案、思考强度上限' : '提示词、工具与权限方案'}
    badge={count ? count + ' 项自定义' : undefined}>
    <div className="role-runtime-content">
      {children && group('项目方案', children)}
      {isBuiltinEngine && group('思考强度', <div className="role-editor-row"><span>思考强度上限</span>
        <Select label="Bot 思考强度上限" value={overrides.maxThinking || inherit}
          options={[{ value: inherit, label: '不限制' }, ...options(thinking)]}
          onChange={next => onChange('maxThinking', next === inherit ? undefined : next as SubagentThinking)} />
      </div>)}
      {isBuiltinEngine && <Accordion compact summary="通过 # 指定此 Bot 协助时" badge={delegationCount ? delegationCount + ' 项自定义' : undefined}>
        {group('协助任务', <>
          <p>此 Bot 作为子智能体时，已指定的模型、工具和思考强度仍然有效。其他选项可在「执行与协作 → 多任务协作」统一设置。</p>
          {(!model || model === 'parent') && <div className="role-editor-row"><span>协助时的模型</span>
            <Select label="协助时的模型" value={model} onChange={onModelChange}
              options={[{ value: '', label: '按子智能体设置' }, { value: 'parent', label: '使用发起对话的模型' }]} />
          </div>}
          {(!overrides.allowedTools || overrides.allowedTools === 'parent') && <div className="role-editor-row"><span>协助时的工具</span>
            <Select label="协助时的工具" value={overrides.allowedTools || inherit}
              options={[{ value: inherit, label: '按子智能体设置' }, { value: 'parent', label: '使用发起对话的工具' }]}
              onChange={next => onChange('allowedTools', next === inherit ? undefined : 'parent')} />
          </div>}
          {!overrides.defaultThinking && <div className="role-editor-row"><span>思考强度</span>
            <Select label="协助时的思考强度" value={overrides.defaultThinking ?? inherit}
              options={[{ value: inherit, label: '按子智能体设置' }, { value: '', label: '使用发起对话的强度' }]}
              onChange={next => onChange('defaultThinking', next === inherit ? undefined : '')} />
          </div>}
          {!overrides.maxThinking && <div className="role-editor-row"><span>强度上限</span>
            <Select label="协助时的强度上限" value={overrides.maxThinking ?? inherit}
              options={[{ value: inherit, label: '按子智能体设置' }, { value: '', label: '不限制' }]}
              onChange={next => onChange('maxThinking', next === inherit ? undefined : '')} />
          </div>}
        </>)}
        {group('后台与调度', <>
          {choice('backgroundEnabled', '允许后台运行', yesNo)}
          {choice('defaultMode', '默认运行模式', { foreground: '前台', background: '后台' }, !background)}
          {choice('supervisorEnabled', '向发起方提问', yesNo, !background)}
          {numeric('maxConcurrent', '最大后台并发', 1, 16, '个', !background)}
          {numeric('maxSpawns', '最多创建', 1, 100, '个')}
          {numeric('waitTimeoutMs', '默认等待时间', 1, 600, '秒', !background, 1000, '0.001')}
          {numeric('taskTimeoutMs', '任务时限', 1, 86400, '秒', false, 1000)}
          {numeric('supervisorTimeoutMs', '监督回复时限', 1, 86400, '秒', !background, 1000)}
        </>)}
        {group('工作树', <>
          {choice('worktreeIsolation', '工作树隔离', { off: '共享工作区', background: '仅后台隔离', always: '始终隔离' })}
          {numeric('worktreeLimit', '工作树保留上限', 1, 32, '个', !isolated)}
          <div className="role-editor-row role-runtime-wide-field"><span>工作树位置</span><Select label="Bot 工作树位置" disabled={!isolated}
            value={overrides.worktreeParent === undefined ? inherit : overrides.worktreeParent ? 'path' : 'studio'}
            options={[{ value: inherit, label: '默认 · ' + (defaults.worktreeParent || 'Weave 数据目录') }, { value: 'studio', label: 'Weave 数据目录' },
              ...(overrides.worktreeParent ? [{ value: 'path', label: overrides.worktreeParent }] : []), { value: 'pick', label: '选择文件夹…' }]}
            onChange={async value => {
              if (value === 'pick') {
                try { const directory = await window.piApi.pickWorktreeParent(); if (directory) onChange('worktreeParent', directory); }
                catch (cause) { toast(errorText(cause), 'error'); }
              } else if (value !== 'path') onChange('worktreeParent', value === inherit ? undefined : '');
            }} /></div>
          <p>保留上限按整个 Git 仓库内的托管工作树计数。</p>
        </>)}
        {group('运行预算', <>
          <p>Bot 额度与发起对话的总额度同时生效。填 0 关闭该 Bot 的单项限制。</p>
          {numeric('budgetTokens', 'Token 预算', 0, 100000000, 'tokens')}
          {numeric('budgetCostUsd', '费用预算（估算）', 0, 100000, 'USD', false, 1, 'any')}
          {choice('budgetAction', '达到预算后', { warn: '提醒', stop: '停止新请求' })}
        </>)}
      </Accordion>}
    </div>
  </Accordion>;
}
