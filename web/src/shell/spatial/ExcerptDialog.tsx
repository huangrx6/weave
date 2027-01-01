import { useState } from 'react';
import type { ChatHandoff } from '../../features/temporary-chat/chat-project-handoff';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import type { PiWorkspace } from '../layout/app-types';

export function ExcerptDialog({ draft, workspaces, excerpts, onAddProject, onClose, onStage }: {
  draft: ChatHandoff;
  workspaces: PiWorkspace[];
  excerpts: Map<string, string>;
  onAddProject: () => void;
  onClose: () => void;
  onStage: (cwd: string, text: string) => void;
}) {
  const project = draft.target === 'project';
  const [cwd, setCwd] = useState(workspaces.length === 1 ? workspaces[0].cwd : '');
  const [text, setText] = useState(draft.text);
  const selected = workspaces.find(ws => ws.cwd === cwd);
  const overwrite = project && selected && excerpts.has(cwd);
  const title = project ? '带到项目' : '在聊天中继续';
  return <SettingsDialog title={title} onClose={onClose} action={overwrite ? '替换摘录' : '放入草稿'}
    description="只复制摘录，发送前可以编辑。其他消息、附件、记忆和权限留在原处。"
    busy={false} loading={false} error={null} dirty={draft.text !== text}
    confirmDiscard={{ title: '放弃修改的摘录？' }} unavailable={!text.trim() || (project && !selected)}
    onSubmit={() => onStage(cwd, text)}>
    {project && (workspaces.length ? <div className="settings-field">
      <span>目标项目</span>
      <Select label="目标项目" value={selected?.cwd ?? ''} onChange={setCwd} placeholder="选择项目"
        options={workspaces.map(ws => ({ value: ws.cwd, label: ws.name || ws.cwd, description: ws.cwd }))} />
    </div> : <button type="button" className="secondary-button" onClick={onAddProject}>添加项目</button>)}
    <label className="settings-field"><span>摘录</span>
      <textarea aria-label="摘录" value={text} rows={8} onChange={e => setText(e.target.value)} />
    </label>
    {overwrite && <p role="alert">该项目已有一段未发送的摘录，继续会替换原摘录。</p>}
  </SettingsDialog>;
}
