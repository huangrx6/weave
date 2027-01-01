'use strict';

const { createHash } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { memoryFilter } = require('./team-memory-policy.cjs');

// Only the root of an unbound room has this identity. An anonymous CLI
// participant is not a role, even if it runs the same engine as a member.
const MANAGER = 'builtin:room-project-manager';

function projectKey(cwd, createdAt) {
  return createHash('sha256').update(JSON.stringify([cwd, createdAt])).digest('hex');
}

function roomState(row) {
  if (row.roomState === 'needs_you') return '待处理';
  if (row.roomState === 'running') return '运行中';
  if (row.roomState === 'pending') return '待启动';
  if (row.roomSubstate === 'draft') return '未开始';
  if (row.roomSubstate === 'in_review') return '待审阅';
  return '空闲';
}

// Use the same live assignment and unmerged checkout rules as roomBoard.
// Later activity on this seat must not change a completed card's status.
function taskState(row) {
  if (row.status === 'done') return row.awaitingMerge ? '待合并' : '已完成';
  if (row.status === 'cancelled') return '已取消';
  if (row.status === 'queued') return '排队中';
  if (row.memberState === 'running') return '运行中';
  if (row.memberState === 'needs_you') return '待处理';
  return row.status === 'blocked' ? '受阻' : '已分配';
}

// A role can have several seats in a room, e.g. one per checkout mode.
// Read only the approved card titles, never conversation text, result
// summaries or other members' assignments. A thread-scoped request can
// optionally restrict this to its own room.
function listRoleSpaces(roleId, roomId) {
  if ([roleId, roomId].some(id => id !== undefined && (typeof id !== 'string' || !id.trim()))) return [];
  const { db } = getStudioDatabase();
  const allowed = memoryFilter(db);
  const rows = db.prepare(`
    SELECT COALESCE(m.bot_preset_id, ?) AS roleId, r.id AS roomId, r.id = m.id AS manager,
      r.title, r.display_state AS roomState, r.internal_substate AS roomSubstate,
      w.cwd, w.created_at AS registered, w.name AS project,
      max(r.updated_at, m.updated_at, COALESCE(t.updated_at, 0)) AS updatedAt,
      m.display_state AS memberState, t.id AS taskId, t.status,
      CASE WHEN json_valid(p.payload_json) AND t.position >= 0 THEN
        json_extract(p.payload_json, '$.nodes[' || t.position || '].title') END AS taskTitle,
      CASE WHEN t.status = 'done' AND m.worktree_id <> '' AND json_valid(t.result_json)
        THEN json_extract(t.result_json, '$.checkout') = m.worktree_id END AS awaitingMerge
    FROM weave_team_threads m
    JOIN weave_team_collaboration_rooms c ON c.root_thread_id = COALESCE(m.parent_thread_id, m.id)
    JOIN weave_team_threads r ON r.id = c.root_thread_id AND r.workspace = m.workspace
    JOIN weave_workspaces w ON w.cwd = r.workspace
    LEFT JOIN weave_team_room_tasks t ON t.root_thread_id = r.id AND t.member_thread_id = m.id
    LEFT JOIN weave_team_thread_events p ON p.id = t.plan_event_id AND p.thread_id = r.id
      AND p.kind = 'plan_proposal' AND p.resolved = 1
    WHERE r.display_state <> 'settled' AND m.internal_substate <> 'removed'
      AND (m.id = r.id OR m.bot_preset_id IS NOT NULL)
      AND (? IS NULL OR roleId = ?) AND (? IS NULL OR r.id = ?)
    ORDER BY t.status IN ('done', 'cancelled'), t.updated_at DESC, t.position, t.id
  `).all(MANAGER, roleId ?? null, roleId ?? null, roomId ?? null, roomId ?? null);
  const spaces = new Map();
  for (const row of rows) {
    const key = row.roleId + '/' + row.roomId;
    let space = spaces.get(key);
    if (!space) {
      space = {
        roleId: row.roleId, roomId: row.roomId, projectKey: projectKey(row.cwd, row.registered),
        project: allowed(row.project) ? row.project : '项目名称已隐藏',
        title: allowed(row.title) ? row.title : '工作空间名称已隐藏', manager: Boolean(row.manager),
        updatedAt: row.updatedAt, state: roomState(row), tasks: [],
      };
      spaces.set(key, space);
    }
    space.manager ||= Boolean(row.manager);
    space.updatedAt = Math.max(space.updatedAt, row.updatedAt);
    // A direct question can put a member to work while the root is idle.
    if (row.memberState === 'needs_you') space.state = '待处理';
    if (row.memberState === 'running' && space.state !== '待处理') space.state = '运行中';
    if (row.taskId && typeof row.taskTitle === 'string') {
      space.tasks.push({ id: row.taskId, title: allowed(row.taskTitle) ? row.taskTitle : '任务名称已隐藏',
        state: taskState(row) });
    }
  }
  return [...spaces.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.roomId.localeCompare(b.roomId));
}

module.exports = { MANAGER, listRoleSpaces, projectKey };
