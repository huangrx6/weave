import { useEffect, useState } from 'react';
import { Bot, BookOpen, BookmarkPlus, ChevronRight, Copy, Edit3, PanelsTopLeft, Trash2, UserPlus } from 'lucide-react';
import type { RoleMemorySection, RoleMemoryView } from '../../types/role-memory';
import type { RoleSpace } from '../../types/role-spaces';
import { filterMemories, projectFilters } from './role-memory-view';
import { ROLE_DOCUMENTS } from './role-documents';
import './styles/role-detail.css';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type {
  TeamBot, TeamBotResources,
  TeamBotTemplateRecord,
  TeamEngineInfo,
  TeamExecutionHost,
} from '../../types/team';
import { BUILTIN_PERMISSION_OPTIONS, REASONING_LABEL, ROLE_KIND_LABEL } from './team-display';
import { TeamBotAvatar } from './TeamBotAvatar';
import { usesManagedCli } from './engine-selection';
import { TeamEngineBadge } from './TeamEngineBadge';
import { remoteEngineIssue, remoteHostIssue } from './engine-selection';
import './styles/team-threads.css';

type OpenMemory = (section: RoleMemorySection) => void;

function MemoryPreview({ roleId, open }: { roleId: string; open: OpenMemory }) {
  const [view, setView] = useState<RoleMemoryView>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let request = 0;
    async function load() {
      const id = ++request;
      try {
        const next = await window.piApi.teamMemory({ roleId });
        if (id === request) { setView(next); setFailed(false); }
      } catch {
        if (id === request) setFailed(true);
      }
    }
    void load();
    const off = window.piApi.onTeamStateChanged(event => {
      if (event.kind === 'memory' || event.kind === 'bot' ||
          (event.kind === 'thread' && !event.streaming && !event.reviewProgress)) void load();
    });
    return () => { ++request; off(); };
  }, [roleId, retry]);

  if (failed) return <button type="button" className="secondary-button" onClick={() => setRetry(value => value + 1)}>重新加载 Bot 记忆</button>;
  if (!view) return <p role="status">正在读取 Bot 记忆…</p>;
  const { project, team, pending } = filterMemories(view.items, '');
  const taskSpace = view.spaces?.find(space => space.tasks.length);
  const taskCount = view.spaces?.reduce((total, space) => total + space.tasks.length, 0);
  const summary = ([item]: typeof project) => item ? item.project + ' · ' + (item.redacted ? '内容已隐藏' : item.text) : '';
  const sections = [
    ['soul', [view.profile?.personality, view.profile?.instructions].filter(Boolean).join(' · ')],
    ['user', view.profile?.memory],
    ['project', summary(project), project.length],
    ['team', summary(team), team.length],
    ['tasks', taskSpace ? [taskSpace.title, taskSpace.tasks[0].state, taskSpace.tasks[0].title].join(' · ') : '', taskCount],
  ] as const;
  return <section className="panel-block">
    <header className="panel-block-title" data-overflow-hint="fields">
      <h4>Bot 记忆</h4>
      <small data-hint-text="">{view.remote ? '远程对话不学习或引用项目经验与共识' : view.paused ? '已暂停使用项目经验与共识' : view.learning ? '自动学习已开启' : '自动学习未开启'}</small>
      {pending.length > 0 && <button type="button" className="dialog-text-action role-detail-pending" onClick={() => open('pending')}>{pending.length} 条待确认</button>}
      <button type="button" className="dialog-text-action" onClick={() => open('project')}>管理记忆<ChevronRight aria-hidden /></button>
    </header>
    <div className="role-detail-list">
      {sections.map(([key, snippet, count]) => {
        const { title, file } = ROLE_DOCUMENTS[key];
        return <button type="button" key={key} onClick={() => open(key)} aria-label={'查看' + title} title={file}
          data-overflow-hint="">
          <span data-hint-text="">{title}{count ? ' · ' + count : ''}</span>
          {snippet ? <span className="role-detail-snippet" data-hint-text="">{snippet}</span> : <small aria-hidden>—</small>}
          <ChevronRight aria-hidden />
        </button>;
      })}
    </div>
  </section>;
}

type Choices = { id: string; name: string }[] | undefined;
function named(options: Choices, id?: string) {
  return options?.find(item => item.id === id)?.name || id || '使用项目方案';
}
function selected(ids: string[] | null | undefined, label: (id: string) => string = id => id) {
  return ids == null ? '使用项目可用的资源' : ids.map(label).join('、') || '未启用';
}

function RuntimeField({ label, value, wide }: { label: string; value?: string; wide?: boolean }) {
  return <div data-wide={wide || undefined}><dt>{label}</dt><dd data-hint-text="">{value}</dd></div>;
}

export function TeamBotDetailDrawer({
  bot, spaces, engine, host, resources, onClose, onEdit, onMemory, onSaveAsTemplate, onDelete,
}: {
  bot: TeamBot;
  spaces: RoleSpace[];
  resources: TeamBotResources | null;
  engine?: TeamEngineInfo;
  host?: TeamExecutionHost;
  onClose: () => void;
  onEdit: () => void;
  onMemory: OpenMemory;
  onSaveAsTemplate: () => void;
  onDelete: () => void;
}) {
  const projects = new Map(projectFilters(spaces).map(option => [option.value, option.label]));
  const native = !bot.engineId || bot.engineId === 'pi-studio';
  const remote = !!bot.executionHostId && bot.executionHostId !== 'local';
  const model = native ? (!bot.model || bot.model === 'parent') ? '使用项目默认模型' : named(resources?.models, bot.model) : bot.engineModel || 'CLI 默认';
  const access = bot.runtimeOverrides?.allowedTools;
  const fileOnly = access === 'read-only' || access === 'read-write';
  const reasoning = native ? bot.runtimeOverrides?.defaultThinking : bot.engineReasoning;
  return (
    <SideDrawer itemKey={bot.id} label="Bot 详情" icon={Bot} onClose={onClose}>
      <div className="role-detail panel-body-scroll panel-stack" key={bot.id}>
        <div className="role-detail-heading panel-block">
          <div className="role-detail-identity" data-overflow-hint="fields">
            <TeamBotAvatar id={bot.avatarId} name={bot.name} />
            <h3 data-hint-text="">{bot.name}</h3>
            {bot.title && bot.title !== bot.name && <small data-hint-text="">{bot.title}</small>}
            <small>{ROLE_KIND_LABEL[bot.roleKind || 'worker']}</small>
          </div>
          {bot.description && <p>{bot.description}</p>}
        </div>
        <section className="panel-block">
          <header className="panel-block-title"><h4>执行配置</h4></header>
          <dl data-overflow-hint="fields" tabIndex={0}>
            <RuntimeField label="引擎" value={engine?.name || (native ? 'Weave' : bot.engineId)} />
            <RuntimeField label="执行位置" value={remote ? '远程 · ' + (host?.name || '主机缺失') : '本机'} />
            <RuntimeField label="模型" value={model} wide={!reasoning} />
            {reasoning && <RuntimeField label="推理强度" value={REASONING_LABEL[reasoning] || reasoning} />}
            {remote && <>
              <RuntimeField wide label="执行目录" value={host?.defaultWorkdir || '未确定'} />
              <RuntimeField wide label="可用能力" value={remoteEngineIssue(engine, bot.engineLaunchMode) || remoteHostIssue(host)
                || '直接对话、单独授权的文本交接'} />
            </>}
            {native || (!remote && usesManagedCli(bot.engineId, bot.customEngine)) ? <>
              <RuntimeField label="操作审批" value={!native ? 'Weave 权限方案' : BUILTIN_PERMISSION_OPTIONS.find(option => option.value === (bot.enginePermissionMode || 'cli_default'))?.label} />
              <RuntimeField label="权限方案" value={named(resources?.permissionProfiles, bot.permissionProfileId)} />
              <RuntimeField label="工具方案" value={named(resources?.toolProfiles, bot.toolProfileId)} />
              <RuntimeField label="本地工具" value={Array.isArray(access) ? selected(access)
                : access === 'read-only' ? '只读文件' : access === 'read-write' ? '读写文件' : '按工具方案'} />
              <RuntimeField label="提示词方案" value={named(resources?.harnesses, bot.harnessId)} />
              <RuntimeField wide label="技能" value={selected(bot.skills, id => resources?.skills.find(skill => skill.id === id)?.name || id.split('#')[0])} />
              <RuntimeField wide label="MCP 服务" value={fileOnly
                ? '已关闭（仅文件工具）' : bot.mcpServers == null ? '使用方案允许的服务' : selected(bot.mcpServers)} />
            </> : <RuntimeField wide label="工具与权限" value={remote ? '由远端账户和 CLI 管理，无法保证只读' : '由 CLI 管理'} />}
          </dl>
        </section>
        <section className="panel-block">
          <header className="panel-block-title">
            <h4>工作空间</h4>
            <small>{spaces.length ? spaces.length + ' 个空间 · ' + projects.size + ' 个项目'
              : typeof window.piApi.teamRoleSpaces === 'function' ? '尚未加入' : '重启 Weave 后可查看进度'}</small>
          </header>
          {spaces.map(space => {
            const project = space.project === '项目名称已隐藏' ? space.project : projects.get(space.projectKey);
            const info = <>
              <PanelsTopLeft aria-hidden />
              <strong data-hint-text="">{space.title}</strong>
              <small data-hint-text="">{project} · {space.manager ? '项目经理' : '成员'}</small>
              <small className="role-detail-state">{space.state}</small>
            </>;
            return space.tasks.length ? <details className="role-detail-space" key={space.roomId}>
              <summary data-overflow-hint="fields">{info}<span>{space.tasks.length} 项任务</span><ChevronRight aria-hidden /></summary>
              <ul data-overflow-hint="fields" tabIndex={0}>
                {space.tasks.map(task => <li key={task.id}><span data-hint-text="">{task.title}</span><small className="role-detail-state">{task.state}</small></li>)}
              </ul>
            </details> : <div className="role-detail-space" key={space.roomId} data-overflow-hint="fields">{info}</div>;
          })}
        </section>
        <MemoryPreview roleId={bot.id} open={onMemory} />
      </div>
      <footer className="t2-event-card-actions panel-footer">
        <button type="button" className="primary-button t2-btn" onClick={onEdit}>
          <Edit3 size={13} />
          <span>编辑 Bot</span>
        </button>
        <button type="button" className="secondary-button t2-btn" onClick={onSaveAsTemplate}>
          <BookmarkPlus size={13} />
          <span>另存模板</span>
        </button>
        <button type="button" className="secondary-button t2-btn is-danger-hover" onClick={onDelete}>
          <Trash2 size={13} />
          <span>删除</span>
        </button>
      </footer>
    </SideDrawer>
  );
}

export function TeamTemplateDetailDrawer({
  template,
  onClose,
  onCreateBot,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  template: TeamBotTemplateRecord;
  onClose: () => void;
  onCreateBot: () => void;
  onEdit?: () => void;
  onDuplicate: () => void;
  onDelete?: () => void;
}) {
  return (
    <SideDrawer itemKey={template.id} label="Bot 模板" icon={BookOpen} onClose={onClose}>
      <div className="t2-drawer-body panel-body-scroll panel-stack">
        <section className="panel-block">
          <div className="t2-drawer-hero">
            <TeamBotAvatar id={template.avatarId} name={template.name} className="t2-drawer-avatar" />
            <div className="t2-drawer-hero-copy">
              <h3>{template.name}</h3>
              <div className="t2-drawer-hero-meta">
                <span className="t2-drawer-role">{template.title || ROLE_KIND_LABEL[template.roleKind || 'worker']}</span>
                {template.engineId && (
                  <TeamEngineBadge
                    engineId={template.engineId}
                    engineModel={template.engineModel || undefined}
                  />
                )}
              </div>
            </div>
          </div>
          {template.description && <p className="t2-inbox-content">{template.description}</p>}
        </section>
        {template.instructions && (
          <section className="panel-block">
            <h4 className="panel-block-title">工作方式</h4>
            <p className="t2-inbox-content">{template.instructions}</p>
          </section>
        )}
      </div>
      <footer className="t2-event-card-actions panel-footer">
        <button type="button" className="primary-button t2-btn" onClick={onCreateBot}>
          <UserPlus size={13} />
          <span>以此创建 Bot</span>
        </button>
        {onEdit && (
          <button type="button" className="secondary-button t2-btn" onClick={onEdit}>
            <Edit3 size={13} />
            <span>编辑</span>
          </button>
        )}
        <button type="button" className="secondary-button t2-btn" onClick={onDuplicate}>
          <Copy size={13} />
          <span>复制模板</span>
        </button>
        {onDelete && (
          <button type="button" className="secondary-button t2-btn is-danger-hover" onClick={onDelete}>
            <Trash2 size={13} />
            <span>删除</span>
          </button>
        )}
      </footer>
    </SideDrawer>
  );
}
