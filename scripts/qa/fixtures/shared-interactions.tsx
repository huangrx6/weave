import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Select } from '../../../web/src/shared/ui/Select';
import { DatePicker } from '../../../web/src/shared/ui/DatePicker';
import { ActionMenu } from '../../../web/src/shared/ui/ActionMenu';
import { Accordion } from '../../../web/src/shared/ui/Accordion';
import { Stepper } from '../../../web/src/shared/ui/Stepper';
import { SettingsTabs } from '../../../web/src/shared/settings/SettingsTabs';
import { ChoiceGroup } from '../../../web/src/shared/ui/ChoiceGroup';
import { SettingsDialog } from '../../../web/src/shared/settings/SettingsDialog';
import { ConversationActionPalette } from '../../../web/src/features/conversation/actions/ConversationActionPalette';
import { TeamMergeConflictModal } from '../../../web/src/features/team/TeamMergeConflictModal';
import { useActionConfirmation, ToolConfirmDialog } from '../../../web/src/shared/ui/ConfirmDialog';
import { trackDismissFocus } from '../../../web/src/shared/lib/keyboard-navigation';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

function Fixture() {
  React.useEffect(trackDismissFocus, []);
  const confirmation = useActionConfirmation();
  const [toolConfirm, setToolConfirm] = useState(false);
  const [outer, setOuter] = useState(false);
  const [preview, setPreview] = useState<'actions' | 'merge'>();
  const [menu, setMenu] = useState(false);
  const [section, setSection] = useState('summary');
  const [filter, setFilter] = useState('全部');
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState('disabled');
  const [date, setDate] = useState('2026-11-06');
  const [lineHeight, setLineHeight] = useState(1.25);
  const [result, setResult] = useState('');
  return <div style={{ padding: 32 }}>
    <button onClick={() => setOuter(true)}>打开表单</button>
    <button onClick={() => { void confirmation.confirm({ title: '丢弃修改？', confirmLabel: '丢弃' }).then(ok => setResult(String(ok))); }}>打开确认</button>
    <button onClick={() => setMenu(true)}>打开操作</button>
    <button id="destination">下一控件</button>
    <output>{result}</output>
    <span className="spin" aria-label="测试减动效">◌</span>
    <button onClick={() => setTick(tick + 1)}>刷新父组件</button>
    {menu && <ActionMenu x={120} y={90} onClose={() => setMenu(false)} items={[
      { label: '第一项', run: () => setResult('first') },
      { label: '禁用项', disabled: true, run() {} },
      { label: '最后一项', run: () => document.getElementById('destination')?.focus() },
    ]} />}
    {outer && <SettingsDialog title="测试表单" action="保存" busy={false} loading={false} error={null} onClose={() => setOuter(false)} onSubmit={() => setResult('saved')}>
      <Accordion summary="可选信息"><input aria-label="收起的字段" /></Accordion>
      <input aria-label="编辑名称" defaultValue="中文" />
      <Select label="测试选择" value={selected} onChange={setSelected} options={[{ value: 'disabled', label: '已停用', disabled: true }, { value: 'a', label: '选项 A' }, { value: 'b', label: '选项 B' }, { value: 'c', label: '选项 C' }]} />
      <button onClick={() => void confirmation.confirm({ title: '嵌套确认', confirmLabel: '继续' })} type="button">打开嵌套确认</button>
      <DatePicker label="测试日期" value={date} onChange={setDate} />
      <Accordion summary="展开高级选项"><button type="button">折叠内操作</button></Accordion>
      <button type="button">表单末字段</button>
      <Stepper label="行高" value={lineHeight} min={1} max={1.8} step={0.05} onChange={setLineHeight} />
    </SettingsDialog>}
    <button onClick={() => setToolConfirm(true)}>工具确认</button>
    {toolConfirm && <ToolConfirmDialog request={{
      id: 'qa', title: '修改工作区文件', tool: 'write', message: 'write → preview-check.txt',
      explanation: '当前模式要求确认',
      risk: { level: 'medium', title: '修改工作区文件', detail: 'write' },
      rememberScopes: ['session', 'workspace'],
    }} onRespond={() => setToolConfirm(false)} />}
    {confirmation.dialog}
    <button onClick={() => setPreview('actions')}>快捷命令</button>
    <button onClick={() => setPreview('merge')}>合并冲突</button>
    {preview === 'actions' && <ConversationActionPalette loading={false} actions={[
      { id: 'files', title: '浏览文件', description: '查看项目文件', group: 'workspace', keywords: [] },
    ]} onClose={() => setPreview(undefined)} onExecute={async () => {}} />}
    {preview === 'merge' && <TeamMergeConflictModal taskSeqNo={1} taskTitle="适配窄窗口中的操作栏"
      report={{ threadId: 'sample', branchName: 'feature/layout', baseBranch: 'main', conflicts: [{
        filePath: 'src/layout.ts', kind: 'both_modified', oursLabel: '当前分支', theirsLabel: '任务分支',
        baseContent: '', oursContent: 'const width = 600;', theirsContent: 'const width = 720;',
      }, {
        filePath: '旧记录.txt', kind: 'deleted_by_them', oursLabel: '当前分支', theirsLabel: '任务分支',
        baseContent: '旧记录', oursContent: '', theirsContent: '',
      }] }} onClose={() => setPreview(undefined)} onApplyResolved={async files => {
        if (files['旧记录.txt'] === null) throw new Error('变更已更新，请重新检查');
        if (files['旧记录.txt'] === '') throw new Error('保留了空文件');
        throw new Error('文件选择异常');
      }} />}
    <SettingsTabs panel id="sample" label="详情分区" value={section} onChange={setSection}
      tabs={[{ value: 'summary', label: '概览' }, { value: 'events', label: <>事件 <span>3</span></> }]} />
    <div role="tabpanel" id="sample-panel" aria-labelledby={'sample-' + section} tabIndex={0}>
      <ChoiceGroup role="radiogroup" aria-label="状态筛选">
        {['全部', '运行中', '已完成'].map(option => <button type="button" key={option} role="radio"
          aria-checked={filter === option} disabled={option === '运行中'} onClick={() => setFilter(option)}>{option}</button>)}
      </ChoiceGroup>
    </div>
    <main className="main" style={{ height: 'calc(100vh - 150px)', justifyContent: 'center' }}>
      <Select label="新对话工作区" value="0" onChange={setResult} options={[
        ...Array.from({ length: 24 }, (_, index) => ({ value: String(index), label: `项目 ${index}` })),
        { value: 'browse', label: '打开其他文件夹' },
      ]} />
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
