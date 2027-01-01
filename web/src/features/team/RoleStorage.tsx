import { useState } from 'react';
import { Database } from 'lucide-react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type { RoleDocumentRequest, RoleMemorySection, RoleMemoryView } from '../../types/role-memory';
import { ROLE_DOCUMENTS } from './role-documents';
import './styles/role-storage.css';

type Props = { view: RoleMemoryView; section: RoleMemorySection; projectKey?: string; includeProfile?: boolean };

export function RoleStorage(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="role-storage-trigger dialog-text-action" title="存储与导出" aria-label="存储与导出"
      aria-haspopup="dialog" onClick={() => setOpen(true)}><Database size={15} aria-hidden /><span>存储与导出</span></button>
    {open && <StorageDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}

function StorageDialog({ view, section: initial, projectKey, includeProfile, onClose }: Props & { onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState(initial);
  const sections = includeProfile && view.profile ? [initial, 'soul', 'user'] as const : undefined;
  const doc = section !== 'pending' && ROLE_DOCUMENTS[section];
  const personal = section === 'soul' || section === 'user';
  const source = section === 'tasks' ? (view.spaces ?? []) : view.items.filter(item =>
    item.status === 'active' && !item.redacted && item.shared === (section === 'team'));
  const projects = new Map(source.filter(row => !projectKey || projectKey === row.projectKey)
    .map(row => [row.projectKey, row.project]));
  const [chosen, setChosen] = useState(projects.size === 1 ? [...projects.keys()][0] : '');
  const canExport = section === 'soul' ? !!(view.profile?.personality || view.profile?.instructions)
    : section === 'user' ? !!view.profile?.memory : projects.has(chosen);
  async function act(request: RoleDocumentRequest) {
    setBusy(true);
    try {
      const result = await window.piApi.teamRoleDocument(request);
      if (request.action === 'copy') toast.success('已复制数据库路径');
      if (request.action === 'export' && !result.canceled) toast.success('已保存 Markdown 文档');
    } catch (cause) { toast.error(cause); }
    finally { setBusy(false); }
  }
  return <DetailDialog size="xs" label="存储与导出" className="role-storage" dismissable={!busy} onClose={onClose}>
    {close => <>
      <DetailHeader title="存储与导出" icon={<Database aria-hidden />} closeLabel="关闭存储与导出"
        closeDisabled={busy} onClose={close} />
      <div className="detail-body panel-body-scroll">
        <div className="dialog-list-row">
          <h3 className="dialog-row-title" title="本机数据库 · SQLite">本机数据库 · SQLite</h3>
          <div className="role-storage-links dialog-row-actions">
            <button type="button" disabled={busy} onClick={() => void act({ action: 'reveal' })}>显示存储位置</button>
            <button type="button" disabled={busy} onClick={() => void act({ action: 'copy' })}>复制路径</button>
          </div>
        </div>
        <p>Bot 资料、记忆和待确认建议保存在 Weave 本机数据库。任务进度来自工作空间的看板，随任务更新。</p>
        <section>
          {sections && <Select label="导出内容" value={section} disabled={busy}
            options={sections.map(value => ({
              value, label: value === 'pending' ? '待确认' : ROLE_DOCUMENTS[value].title + ' · ' + ROLE_DOCUMENTS[value].file,
            }))}
            onChange={value => setSection(value as RoleMemorySection)} />}
          {doc ? <>
            {!sections && <h3>{doc.title} · <span translate="no">{doc.file}</span></h3>}
            <p>{view.roleName} · {doc.scope}</p>
            {!personal && projects.size > 1 && <Select label="导出项目" value={chosen} disabled={busy}
              placeholder="选择一个项目" onChange={setChosen} options={Array.from(projects, ([value, name]) => ({
                value, label: [...projects.values()].filter(n => n === name).length > 1 ? name + ' · ' + value.slice(-6) : name,
              }))} />}
            {!personal && projects.size === 1 && <p>项目 · {projects.get(chosen)}</p>}
            <p>{personal && canExport ? '仅导出已保存的 Bot 资料。副本可能包含个人信息，请妥善保管。'
              : canExport || (!personal && projects.size) ? '另存为独立副本，之后修改或忘记记忆不会同步到副本。' : '当前分类暂无可导出的内容。'}</p>
          </> : <p>待确认建议只保存在本机。确认后可在对应分类导出。</p>}
        </section>
      </div>
      {doc && <footer className="detail-footer">
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>关闭</button>
        <button type="button" className="primary-button" disabled={busy || !canExport}
          onClick={() => void act({ action: 'export', section, roleId: view.roleId, threadId: view.threadId,
            projectKey: personal ? undefined : chosen })}>
          另存为 {doc.file}
        </button>
      </footer>}
    </>}
  </DetailDialog>;
}
