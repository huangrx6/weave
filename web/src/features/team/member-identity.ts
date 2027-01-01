import type { TeamBot, TeamPlanNode, TeamThread, TeamThreadEvent } from '../../types/team';
import { DEFAULT_AVATAR, defaultPorcelain, porcelainId, resolveRosterAvatars } from '../subagents/porcelain-avatars.ts';
import { proposedExecutor } from './thread-task-board.ts';
import { defaultMemberModel, localTaskMember, memberBinding } from './room-choices.ts';

type Engines = Record<string, { shortName: string }>;

export function projectManagerLabel(roleName?: string) {
  return roleName && roleName !== '项目经理' ? '项目经理 · ' + roleName : '项目经理';
}

function displayName(assignee: string | undefined, engineId: string, engines: Engines) {
  return assignee?.trim() || engines[engineId]?.shortName || engineId || '成员';
}

// Multiple independent conversations can use one preset. Keep the heading
// and roster in sync without putting a task title into the member's name.
function distinguish(names: string[]) {
  const counts = new Map<string, number>([['项目经理', 1]]);
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  const next = new Map<string, number>();
  return names.map(name => {
    if (counts.get(name) === 1) return name;
    let index = next.get(name) || 1;
    while (counts.has(name + ' ' + index)) index++;
    next.set(name, index + 1);
    return name + ' ' + index;
  });
}

// Plan approval stores one child id per node, in node order. This is the
// only reliable source of a selected name if its preset is later removed.
export function assignedNames(events: readonly TeamThreadEvent[]) {
  const snapshots = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== 'plan_proposal' || !event.resolved) continue;
    const { createdThreadIds, nodes } = event.payload;
    if (!Array.isArray(nodes) || !Array.isArray(createdThreadIds) || nodes.length !== createdThreadIds.length) continue;
    nodes.forEach((node, index) => {
      const id = createdThreadIds[index];
      if (typeof id === 'string' && typeof node?.assigneeName === 'string') snapshots.set(id, node.assigneeName);
    });
  }
  return snapshots;
}

function orderedMembers(members: readonly TeamThread[], bots: Record<string, TeamBot>, engines: Engines,
  snapshots?: ReadonlyMap<string, string>) {
  // Activity and selection can change the incoming order, but not the thread sequence.
  const ordered = [...members].sort((a, b) => a.seqNo - b.seqNo);
  const names = distinguish(ordered.map(m => displayName(
    bots[m.botPresetId]?.name || snapshots?.get(m.id), m.engineId, engines,
  )));
  return ordered.map((member, index) => ({ member, name: names[index] }));
}

export function memberNames(members: readonly TeamThread[], bots: Record<string, TeamBot>, engines: Engines,
  snapshots?: ReadonlyMap<string, string>) {
  return new Map(orderedMembers(members, bots, engines, snapshots).map(({ member, name }) => [member.id, name]));
}

export type TeamParticipants = ReadonlyMap<string, { name: string; engineId: string; avatarId: string }>;

// The same role keeps its portrait across workspaces and in the picker.
export function rolePortrait(bot?: TeamBot) {
  return bot?.avatarId && bot.avatarId !== DEFAULT_AVATAR ? bot.avatarId : porcelainId(defaultPorcelain(bot?.name || '项目经理'));
}

export function roomLeaderAvatar(thread: TeamThread, bot?: TeamBot) {
  return thread.roomId ? rolePortrait(bot) : bot?.avatarId;
}

export function teamParticipants(lead: TeamThread, members: TeamThread[], bots: Record<string, TeamBot>,
  engines: Engines, snapshots?: ReadonlyMap<string, string>): TeamParticipants {
  const roster = [{ member: lead, name: '项目经理' }, ...orderedMembers(members, bots, engines, snapshots)];
  const entries = roster.map(({ member, name }) => {
    const bot = bots[member.botPresetId];
    // Existing CLI-only conversations keep their engine mark.
    const avatarId = lead.roomId ? (member === lead || bot ? rolePortrait(bot) : '') : bot?.avatarId;
    return { name, engineId: member.engineId, avatarId };
  });
  const avatars = lead.roomId ? entries.map(entry => entry.avatarId ?? '') : resolveRosterAvatars(entries);
  return new Map(roster.map(({ member }, index) => [member.id, { ...entries[index], avatarId: avatars[index] }]));
}

type DraftMember = ReturnType<typeof proposedExecutor> & {
  node: TeamPlanNode;
  taskKeys: string[];
  memberId?: string;
};

// Unassigned tasks stay editable on the board without creating a person
// in the roster or affecting the numbering of other draft members.
export function visibleDraftMembers(nodes: readonly TeamPlanNode[], bots: Record<string, TeamBot>, thread: TeamThread,
  members: TeamThread[], people: TeamParticipants, engines: Engines) {
  const room = thread.roomId ? { thread, members } : undefined;
  const assigned = room ? nodes.filter(node => !proposedExecutor(node, bots, thread.engineId, room).unresolved) : nodes;
  return draftMembers(assigned, bots, thread.engineId, engines, roomLeaderAvatar(thread, bots[thread.botPresetId]),
    room ? { model: thread.model, members, people } : undefined);
}

// Match approveRoomPlan in team-room-board.cjs. A role, model or checkout
// change starts another conversation. A second task alone does not.
export function draftMembers(nodes: readonly TeamPlanNode[], bots: Record<string, TeamBot>, leadEngine: string, engines: Engines,
  leadAvatarId?: string, room?: { model: string; members: TeamThread[]; people: TeamParticipants }) {
  const groups: DraftMember[] = [];
  const byBinding = new Map<string, DraftMember>();
  // The first binding claims its invitation. A later task with a different
  // model cannot claim the same seat in this approval.
  let available = room?.members || [];
  for (const node of nodes) {
    const executor = proposedExecutor(node, bots, leadEngine);
    const group: DraftMember = { ...executor, node, taskKeys: [node.key] };
    if (room && !executor.unresolved) {
      const { botPresetId, engineId } = executor;
      const model = node.model || defaultMemberModel(engineId, bots[botPresetId], { engineId: leadEngine, model: room.model });
      const isolation = node.isolation || 'workspace';
      const target = { botPresetId, engineId, model, isolation };
      const key = node.remoteText ? 'remote:' + node.remoteText.memberId : memberBinding(target);
      const existing = byBinding.get(key);
      if (existing) {
        existing.taskKeys.push(node.key);
        continue;
      }
      byBinding.set(key, group);
      group.memberId = node.remoteText?.memberId ?? localTaskMember(available, target, bots[botPresetId])?.id;
      if (group.memberId) available = available.filter(member => member.id !== group.memberId);
    }
    groups.push(group);
  }

  const fresh = groups.filter(group => !group.memberId);
  const known = room?.members.map(m =>
    displayName(bots[m.botPresetId]?.name || room.people.get(m.id)?.name, m.engineId, engines)) || [];
  const names = distinguish([
    ...known,
    ...fresh.map(({ assignee, engineId }) => displayName(assignee, engineId, engines)),
  ]).slice(known.length);
  const avatars = room
    ? fresh.map(({ botPresetId }) => bots[botPresetId] ? rolePortrait(bots[botPresetId]) : '')
    : resolveRosterAvatars([
      { name: '项目经理', avatarId: leadAvatarId },
      ...fresh.map(({ avatarId }, index) => ({ name: names[index], avatarId })),
    ]).slice(1);
  let next = 0;
  return groups.map(group => {
    if (group.memberId) {
      const person = room?.people.get(group.memberId);
      return { ...group, name: person?.name || displayName(group.assignee, group.engineId, engines),
        avatarId: person?.avatarId ?? group.avatarId };
    }
    const i = next++;
    return { ...group, name: names[i], avatarId: avatars[i] };
  });
}
