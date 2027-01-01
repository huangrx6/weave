import type { TeamBot, TeamEngineInfo, TeamExecutionHost, TeamPlanNode, TeamRoomMemberChoice, TeamSettings, TeamThread } from '../../types/team';
import { canSelectBot, remoteHostIssue } from './engine-selection.ts';

type Binding = Pick<TeamThread, 'botPresetId' | 'engineId' | 'model' | 'isolation'>;
type Leader = Pick<TeamThread, 'engineId' | 'model'>;
export type RoomChoice = ReturnType<typeof roomChoices>[number] & {
  remote?: { hostName: string; workdir: string; issue: string };
};

// Mirrors ensureMember in team-room-board.cjs for invitations and plans.
// A bare engine inherits the leader's model only when both use that engine.
export function memberBinding({ botPresetId, engineId, model, isolation }: Binding) {
  return JSON.stringify([botPresetId, engineId, model, isolation]);
}

// Only the main process can tell whether an invitation has no history.
// A used conversation stays bound to its model, even if it looks idle.
export function localTaskMember(members: TeamThread[], target: Binding, bot?: TeamBot) {
  const matches = (m: TeamThread) => (!m.executionHostId || m.executionHostId === 'local')
    && m.botPresetId === target.botPresetId && m.engineId === target.engineId && m.isolation === target.isolation;
  return members.find(m => m.model === target.model && matches(m))
    ?? (bot && target.model === (bot.engineModel || '')
      ? members.find(m => m.unusedInvitation && matches(m)) : undefined);
}

export function defaultMemberModel(engineId: string, bot: TeamBot | undefined, leader?: Leader) {
  return bot ? bot.engineModel || '' : engineId === leader?.engineId ? leader.model : '';
}

// Old proposals can retain a CLI conversation they already refer to.
// A missing executor must never turn into a fresh CLI seat on approval.
export function legacyRoomMember(node: TeamPlanNode, members: TeamThread[], leader?: Leader) {
  if (node.botPresetId || node.assigneeName || !node.engineId) return;
  const model = node.model || defaultMemberModel(node.engineId, undefined, leader);
  return members.find(m => !m.botPresetId && m.engineId === node.engineId && m.model === model
    && m.isolation === (node.isolation || 'workspace'));
}

// Planning and manager selection default to local roles. Only invitations
// include remote roles, and never use local CLI availability for them.
export function roomChoices(bots: TeamBot[], engines: TeamEngineInfo[], settings?: TeamSettings,
  leader?: Leader, members: TeamThread[] = [], isolation: Binding['isolation'] = 'workspace') {
  const options = bots.filter(bot => bot.id && (!bot.executionHostId || bot.executionHostId === 'local')
    && (!settings && !engines.length || canSelectBot(bot, engines, settings))).map(bot => {
    const engineId = bot.engineId || 'pi-studio';
    const model = defaultMemberModel(engineId, bot, leader);
    const input: TeamRoomMemberChoice = { botPresetId: bot.id, engineId };
    const target = { botPresetId: bot.id, engineId, model, isolation };
    return {
      value: 'bot:' + bot.id, label: bot.name, bot, engineId, model, input,
      binding: memberBinding(target), joined: !!localTaskMember(members, target, bot),
    };
  });
  return Array.from(new Map(options.map(item => [item.value, item])).values());
}

export function roomInvitationRoles(bots: TeamBot[], engines: TeamEngineInfo[], settings: TeamSettings,
  hosts: TeamExecutionHost[]): RoomChoice[] {
  const local = roomChoices(bots, engines, settings);
  const roles = new Map<string, RoomChoice>(local.map(item => [item.value, item]));
  const byId = new Map(hosts.map(host => [host.id, host]));
  for (const bot of bots) {
    const hostId = bot.executionHostId;
    if (!bot.id || !bot.engineId || !hostId || hostId === 'local' || !canSelectBot(bot, engines, settings)) continue;
    const host = byId.get(hostId);
    const engineId = bot.engineId;
    const model = bot.engineModel || settings.engines?.[engineId]?.defaultModel || '';
    const input = { botPresetId: bot.id, engineId };
    const remote = {
      hostName: host?.name || '主机缺失',
      workdir: host?.defaultWorkdir || '',
      issue: remoteHostIssue(host) || (bot.defaultIsolation === 'worktree' || bot.customEngine?.args?.length
        ? '请重新保存此 Bot 的远程执行位置。' : ''),
    };
    const value = 'bot:' + bot.id;
    const binding = JSON.stringify([bot.id, engineId, model, hostId, remote.workdir, bot.revision]);
    roles.set(value, { value, label: bot.name, bot, engineId, model, input, binding, joined: false, remote });
  }
  return [...roles.values()];
}

// The invitation list has one entry per role. A task can also return to a
// previous conversation with a pinned model after the role default changes.
export function taskMemberChoices(choices: RoomChoice[], members: TeamThread[], isolation: Binding['isolation']) {
  const byRole = new Map(choices.map(item => [item.bot.id, item]));
  const bindings = new Set(choices.map(item => item.binding));
  const extra: RoomChoice[] = [];
  for (const member of members) {
    if (member.executionHostId && member.executionHostId !== 'local') continue;
    const role = byRole.get(member.botPresetId);
    if (!role || role.engineId !== member.engineId || member.isolation !== isolation || !member.model) continue;
    const binding = memberBinding(member);
    if (bindings.has(binding)) continue;
    bindings.add(binding);
    extra.push({ ...role, binding, value: 'member:' + member.id, joined: true, model: member.model });
  }
  return [...choices, ...extra].sort((a, b) => Number(b.joined) - Number(a.joined));
}

// Invitations identify a person by role. A plan can still need a separate
// checkout or model binding for an existing person.
export function invitationChoices(choices: RoomChoice[], members: TeamThread[], leaderId?: string) {
  const joined = new Set(members.map(member => member.botPresetId));
  return choices.filter(item => item.bot.id !== leaderId).map(item =>
    joined.has(item.bot.id) ? { ...item, joined: true } : item);
}

export function groupInvitation(choices: RoomChoice[], checked: ReadonlySet<string>) {
  const available = choices.filter(item => !item.joined && !item.remote?.issue);
  const all = available.length > 0 && available.every(item => checked.has(item.binding));
  return { available, all };
}

export function updateInvitation(checked: ReadonlySet<string>, items: RoomChoice[], add: boolean) {
  const next = new Set(checked);
  for (const item of items) {
    if (add && !item.joined && !item.remote?.issue) next.add(item.binding);
    else next.delete(item.binding);
  }
  return next;
}

export function filterRoomChoices(choices: RoomChoice[], query: string, engines: Record<string, { shortName: string }>) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return choices;
  return choices.filter(({ label, bot, model, engineId, remote }) => {
    const text = normalize([label, bot.title, bot.description, model, engineId, engines[engineId]?.shortName,
      remote && '远程', remote?.hostName, remote?.workdir].join(' '));
    return terms.every(term => text.includes(term));
  });
}
