import { useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import type { ChatBot, BotChatDefaults } from '../../types/chat-bot';
import type { ChatResourcePreview } from '../../types/chat-types';
import type { SubagentProfileResources } from '../../types/subagent-types';
import { ModelField } from '../models/ModelField';
import { ResourceField, selectionMode, selectOptions } from '../subagents/RoleResourceField';
import { ChatResourceSummary } from './ChatResourceSummary';

function ChatProfileField({ label, current = '', options = [], inherited, onChange, description }: {
  label: string; current?: string; inherited?: string; options?: { id: string; name: string }[];
  onChange: (value: string) => void; description: string;
}) {
  const source = options.find(item => item.id === inherited)?.name;
  const missing = current && !options.some(item => item.id === current);
  return <div className="role-editor-block">
    <div className="role-editor-row"><h3>{label}</h3>
      <Select label={label} value={current} onChange={onChange}
        options={selectOptions(options, current, source ? '按所在空间（私聊用「' + source + '」）' : '使用所在空间的方案')} />
    </div>
    <p>{missing ? '原方案已失效，请重新选择。' : description}</p>
  </div>;
}

function defaults(bot?: ChatBot): BotChatDefaults {
  return { model: bot?.model ?? '', thinkingLevel: bot?.thinkingLevel ?? '', harnessProfileId: bot?.harnessProfileId ?? '',
    memoryEnabled: bot?.memoryEnabled ?? true, usePreferences: bot?.usePreferences ?? false,
    skills: bot?.skills ?? null, mcpServers: bot?.mcpServers ?? null,
    permissionProfileId: bot?.permissionProfileId ?? '', toolProfileId: bot?.toolProfileId ?? '' };
}

export function useBotChatDraft(bot?: ChatBot) {
  const [original] = useState(() => defaults(bot));
  const [draft, setDraft] = useState(original);
  const [skillMode, setSkillMode] = useState(selectionMode(original.skills ?? null));
  const [serverMode, setServerMode] = useState(selectionMode(original.mcpServers ?? null));
  const edit = (patch: BotChatDefaults) => setDraft(current => ({ ...current, ...patch }));
  const incomplete = (skillMode === 'picked' && !draft.skills?.length) || (serverMode === 'picked' && !draft.mcpServers?.length);
  const value = { ...draft,
    skills: skillMode === 'inherit' ? null : skillMode === 'none' ? [] : draft.skills,
    mcpServers: serverMode === 'inherit' ? null : serverMode === 'none' ? [] : draft.mcpServers };
  const dirty = incomplete || JSON.stringify(value) !== JSON.stringify(original);
  return { bot, draft, edit, skillMode, setSkillMode, serverMode, setServerMode, value, dirty, incomplete };
}

export function BotChatFields({ state }: { state: ReturnType<typeof useBotChatDraft> }) {
  const { bot, draft, edit, skillMode, setSkillMode, serverMode, setServerMode } = state;
  const [retry, setRetry] = useState(0);
  const [resources, setResources] = useState<SubagentProfileResources>();
  const [preview, setPreview] = useState<ChatResourcePreview>();
  const [previewError, setPreviewError] = useState('');
  const [resourceError, setResourceError] = useState('');
  useEffect(() => {
    let active = true;
    setResourceError('');
    setPreviewError('');
    void window.piApi.chatBotResources().then(value => { if (active) setResources(value); })
      .catch(e => { if (active) { setResourceError(errorText(e)); setResources(undefined); } });
    if (bot && !bot.unavailable) {
      void window.piApi.temporaryComposerResources({ botId: bot.id }).then(value => { if (active) setPreview(value); })
        .catch(e => { if (active) { setPreviewError(errorText(e)); setPreview(undefined); } });
    }
    const off = window.piApi.onExtensionsChanged(() => setRetry(count => count + 1));
    return () => { active = false; off(); };
  }, [bot?.id, bot?.unavailable, bot?.revision, retry]);

  const defaults = resources?.chatDefaults;
  const access = (resources ? <>
    <section className="role-resources" aria-label="聊天权限与能力">
      <ChatProfileField label="聊天提示词方案" current={draft.harnessProfileId} inherited={defaults?.harnessProfileId}
        options={resources.harnesses} onChange={harnessProfileId => edit({ harnessProfileId })}
        description="用于私聊和房间回复，不加载项目文档或工作区上下文。" />
      <ChatProfileField label="工具方案" current={draft.toolProfileId} inherited={defaults?.toolProfileId}
        options={resources.toolProfiles} onChange={toolProfileId => edit({ toolProfileId })}
        description="私聊和房间分别受各自默认方案限制。单独点名或承担房间任务时可申请只读工具。" />
      <ChatProfileField label="权限方案" current={draft.permissionProfileId} inherited={defaults?.permissionProfileId}
        options={resources.permissionProfiles} onChange={permissionProfileId => edit({ permissionProfileId })}
        description="与所在空间的权限取更严格的结果。授权仅限本次。" />
      <ResourceField title="MCP 服务" defaultLabel="使用所在空间允许的服务" mode={serverMode} value={draft.mcpServers ?? null}
        description={defaults ? `私聊默认开放 ${defaults.mcpServers.length} 个服务，所选服务仍受工具方案和方法开关限制。` : undefined}
        options={resources.mcpServers.map(id => ({ id, name: id }))}
        onMode={setServerMode} onChange={mcpServers => edit({ mcpServers })} />
      <ResourceField title="技能" defaultLabel="使用聊天可用的技能" mode={skillMode} value={draft.skills ?? null} options={resources.skills}
        description="仅限个人技能和可用的插件技能。"
        onMode={setSkillMode} onChange={skills => edit({ skills })} />
    </section>
    {preview && <ChatResourceSummary preview={preview} />}
    {previewError && <p role="alert">{previewError} <button type="button" className="dialog-text-action"
      onClick={() => setRetry(count => count + 1)}>重新预览</button></p>}
  </> : resourceError ? <p role="alert">{resourceError} <button type="button" className="dialog-text-action"
    onClick={() => setRetry(count => count + 1)}>重新读取资源</button></p> : <p role="status">正在读取配置…</p>);
  return <>
    <div className="role-field"><span>聊天模型</span>
      <ModelField label="聊天模型" value={draft.model || ''} thinking={draft.thinkingLevel || 'default'}
        onChange={(model, level) => edit({ model, thinkingLevel: level && level !== 'default' ? level : '' })}
        alternatives={[{ value: '', label: '使用聊天默认模型', description: '使用聊天空间默认模型和思考强度。' }]} />
      <p>用于私聊和房间。已单独指定模型的对话保留原选择。</p>
    </div>
    <section className="role-character" aria-label="私聊偏好">
      <label className="dialog-footer-option">
        <input type="checkbox" checked={draft.memoryEnabled !== false} onChange={e => edit({ memoryEnabled: e.target.checked })} />
        在私聊中使用已确认的记忆
      </label>
      <p>关闭后保留已有记忆。暂停记忆或在当前聊天停用时，Bot 也不会引用。</p>
      <label className="dialog-footer-option">
        <input type="checkbox" checked={draft.usePreferences} onChange={e => edit({ usePreferences: e.target.checked })} />
        使用 Bot 中手动填写的偏好
      </label>
      <p>房间只共享房间内的消息，不使用私聊记忆和手写偏好。</p>
    </section>
    {bot?.unavailable && <p>{bot.unavailable}</p>}
    {access}
  </>;
}
