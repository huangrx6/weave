'use strict';

const { createHash } = require('node:crypto');
const { cleanTeamText, isToolOnly, INVALID_TOOL_MESSAGE } = require('./team-output.cjs');

// A room worker can append a machine-readable handoff to the public answer.
// Keep ordinary code samples in chat. Only the final receipt for the assigned
// task is private, and a receipt-only answer contributes its summary.
function publicTaskAnswer(row) {
  if (!row.task_id || !row.task_key) return row.answer;
  const start = row.answer.lastIndexOf('```pi-result');
  if (start < 0 || (start > 0 && !/\n[ \t]*$/.test(row.answer.slice(0, start)))) return row.answer;
  const receipt = row.answer.slice(start).match(/^```pi-result[ \t]*\r?\n([\s\S]*?)\n[ \t]*```\s*$/);
  if (!receipt) return row.answer;
  try {
    const value = JSON.parse(receipt[1]);
    if (value?.key !== row.task_key || typeof value.summary !== 'string') return row.answer;
    return row.answer.slice(0, start).trimEnd() || value.summary.trim();
  } catch {
    return row.answer;
  }
}

// This is an owner-side projection. Never send raw journal payloads, plans,
// process traces or a model's hidden reasoning to the shared canvas.
function createBoardSourcePort(db) {
  const room = db.prepare(`SELECT t.id AS roomId,t.display_state='settled' AS archived
    FROM weave_team_collaboration_rooms r JOIN weave_team_threads t ON t.id=r.root_thread_id
    WHERE t.id=? AND t.parent_thread_id IS NULL`);
  const lookup = db.prepare(`SELECT r.root_thread_id AS roomId FROM weave_team_threads t
    JOIN weave_team_collaboration_rooms r ON r.root_thread_id=coalesce(t.parent_thread_id,t.id)
    WHERE t.id=?`);
  const member = db.prepare(`SELECT t.id,t.execution_host_id,t.engine_id FROM weave_team_threads t
    JOIN weave_team_collaboration_rooms r ON r.root_thread_id=coalesce(t.parent_thread_id,t.id)
    JOIN weave_team_threads root ON root.id=r.root_thread_id AND root.workspace=t.workspace
    WHERE r.root_thread_id=? AND t.id=? AND t.display_state<>'settled'`);
  // A binding row only owns execution settings. Read the display name from
  // the role library without projecting any instructions or memory.
  const owners = db.prepare(`WITH names AS (
      SELECT json_extract(p.value,'$.id') AS id, json_extract(p.value,'$.name') AS name
      FROM weave_settings s, json_each(CASE WHEN json_valid(s.value) THEN s.value ELSE '[]' END) p
      WHERE s.key='studio.subagentProfiles.v1' AND p.type='object'
    ), roster AS (
      SELECT t.id,t.seq_no,CASE WHEN t.id=root.id THEN '项目经理' ELSE
        coalesce(nullif(b.name,''),CASE WHEN t.engine_id='pi-studio' THEN 'Weave' END,nullif(t.engine_id,''),'成员') END AS label
      FROM weave_team_threads t JOIN weave_team_threads root ON root.id=? AND root.workspace=t.workspace
      LEFT JOIN names b ON b.id=t.bot_preset_id
      WHERE t.id=root.id OR t.parent_thread_id=root.id
    )
    SELECT id,CASE WHEN count(*) OVER (PARTITION BY label)>1 THEN
      label || ' ' || row_number() OVER (PARTITION BY label ORDER BY seq_no) ELSE label END AS name
    FROM roster ORDER BY seq_no`);
  // The initial input can be visible before its agent_turn is allocated.
  // Use the very same query for indexing and re-authorized public reads.
  const isQuestion = alias => `(${alias}.kind='user_message' OR (${alias}.kind='system_notice'
    AND json_extract(${alias}.payload_json,'$.kind')='peer_question'
    AND json_type(${alias}.payload_json,'$.fromThreadId')='text'
    AND json_extract(${alias}.payload_json,'$.fromThreadId')<>''))`;
  const query = `SELECT e.id,e.thread_id,e.created_at,e.kind,e.resolved,
    CASE WHEN e.kind='agent_turn' THEN coalesce(json_extract(e.payload_json,'$.finalContent'),e.content) ELSE '' END AS answer,
    json_extract(e.payload_json,'$.streaming') AS streaming,
    json_extract(e.payload_json,'$.hasAnswer') AS has_answer,
    json_extract(e.payload_json,'$.error') AS error,
    json_extract(e.payload_json,'$.stopped') OR json_extract(e.payload_json,'$.cancelled')
      OR json_extract(e.payload_json,'$.interrupted') AS stopped,
    json_extract(e.payload_json,'$.userEventIds') AS question_ids,
    json_extract(e.payload_json,'$.parentAnswerEventId') AS parent,
    CASE WHEN json_type(q.payload_json,'$.contextAnswerIds')='array'
      THEN json_extract(q.payload_json,'$.contextAnswerIds')
      WHEN json_type(e.payload_json,'$.contextAnswerIds')='array' AND json_extract(e.payload_json,'$.contextMode') IS NULL
      THEN json_extract(e.payload_json,'$.contextAnswerIds') END AS refs,
    json_extract(e.payload_json,'$.roomSummaryPlanId') AS summary,
    json_extract(q.payload_json,'$.boardCardId') AS draft,
    json_extract(q.payload_json,'$.boardParentId') AS board_parent,
    json_extract(q.payload_json,'$.roomAssignment') IS NOT NULL AS assignment,
    CASE WHEN q.kind='system_notice' THEN json_extract(q.payload_json,'$.fromThreadId') END AS peer,
    CASE WHEN q.kind='system_notice' THEN json_extract(q.payload_json,'$.fromAnswerEventId') END AS peer_origin,
    json_extract(q.payload_json,'$.quoted.answerEventId') AS quoted,
    q.content AS question,q.id AS question_id,task.id AS task_id,task.plan_event_id AS batch,
    task.status AS task_status,json_extract(plan.payload_json,'$.answerEventId') AS dispatcher,
    json_extract(plan.payload_json,'$.nodes[' || coalesce(task.position,0) || '].key') AS task_key,
    json_extract(plan.payload_json,'$.nodes[' || coalesce(task.position,0) || '].title') AS task_name
    FROM weave_team_thread_events e
    LEFT JOIN weave_team_thread_events q ON q.id=CASE WHEN e.kind='agent_turn'
      THEN json_extract(e.payload_json,'$.userEventId') ELSE e.id END
      AND q.thread_id=e.thread_id AND ${isQuestion('q')}
    LEFT JOIN weave_team_room_tasks task ON task.id=json_extract(e.payload_json,'$.roomTaskId')
      AND task.member_thread_id=e.thread_id AND task.root_thread_id=?
    LEFT JOIN weave_team_thread_events plan ON plan.id=task.plan_event_id AND plan.thread_id=?
    WHERE e.thread_id=? AND (e.kind='agent_turn' OR ${isQuestion('e')})
      AND json_extract(e.payload_json,'$.steeredIntoAnswerEventId') IS NULL`;
  const turns = db.prepare(query + ' ORDER BY e.created_at,e.rowid');
  const inputs = db.prepare(`SELECT answer_event_id FROM weave_team_room_tasks
    WHERE root_thread_id=? AND plan_event_id=? AND status='done' AND answer_event_id IS NOT NULL`);
  const dependencies = db.prepare(`SELECT upstream.answer_event_id FROM weave_team_room_tasks task
    JOIN weave_team_thread_events plan ON plan.id=task.plan_event_id AND plan.thread_id=task.root_thread_id
    JOIN json_each(plan.payload_json,'$.nodes[' || task.position || '].dependsOnKeys') dep
    JOIN weave_team_room_tasks upstream ON upstream.plan_event_id=task.plan_event_id
      AND upstream.root_thread_id=task.root_thread_id
      AND json_extract(plan.payload_json,'$.nodes[' || upstream.position || '].key')=dep.value
    WHERE task.id=? AND upstream.status='done' AND upstream.answer_event_id IS NOT NULL`);
  const one = db.prepare(query + ' AND e.id=?');
  const belongs = db.prepare(`SELECT 1 FROM weave_team_thread_events e
    JOIN weave_team_threads t ON t.id=e.thread_id
    JOIN weave_team_threads root ON root.id=? AND root.workspace=t.workspace
    WHERE t.id=? AND e.id=? AND (e.kind='agent_turn' OR ${isQuestion('e')})
      AND (t.id=root.id OR t.parent_thread_id=root.id)`);
  const inputText = db.prepare("SELECT content FROM weave_team_thread_events WHERE thread_id=? AND id=? AND kind='user_message'");
  function fromRow(roomId, row) {
    if (!row) return null;
    const live = row.kind === 'agent_turn' && (row.streaming || !row.resolved);
    const text = typeof row.answer === 'string' ? publicTaskAnswer(row) : '';
    const invalid = !live && isToolOnly(text);
    const status = row.stopped || row.task_status === 'cancelled' ? 'stopped' :
      row.error || invalid ? 'failed' : row.kind !== 'agent_turn' ? 'queued' : live ? 'running' :
      row.has_answer === 0 || !row.answer?.trim() ? 'unknown' : 'complete';
    // Never project an incomplete tool result or handoff fence as public answer text.
    let answer = invalid ? INVALID_TOOL_MESSAGE : cleanTeamText(text);
    if (live && row.task_id) answer = answer.split(/^```pi-result\b/m)[0].trimEnd();
    const inputs = row.question_ids && JSON.parse(row.question_ids);
    const question = row.peer ? row.question.replace(/^\[来自线程 #\d+「.+?」的窄问答\]\s*/u, '') :
      Array.isArray(inputs) && inputs.length > 1
      ? inputs.map(id => inputText.get(row.thread_id, id)?.content).filter(Boolean).join('\n\n') : row.question;
    const blocks = [];
    if (question?.trim()) blocks.push({ id: 'question', role: 'question', text: question });
    blocks.push({ id: 'answer', role: 'answer', text: answer });
    const versionId = createHash('sha256').update(JSON.stringify([row.id, row.thread_id, row.question_id,
      row.task_id, row.batch, blocks, ...(status === 'complete' ? [] : [status])])).digest('hex');
    const locator = { threadId: row.thread_id, eventId: row.id, taskId: row.task_id, batchId: row.batch || row.summary || null };
    return { roomId, sourceId: 'team:' + row.id, versionId, locator, status, blocks };
  }
  function authorized({ roomId, sourceId, locator }) {
    return !!locator && sourceId === 'team:' + locator.eventId &&
      !!belongs.get(roomId, locator.threadId, locator.eventId);
  }
  function project(roomId, threadId) {
    const records = [], relations = [];
    const people = owners.all(roomId);
    const names = new Map(people.map(person => [person.id, person.name]));
    for (const person of people) {
      if (threadId && person.id !== threadId) continue;
      const rows = turns.all(roomId, roomId, person.id);
      const answered = new Set();
      for (const row of rows) {
        if (row.kind !== 'agent_turn') continue;
        answered.add(row.question_id);
        if (row.question_ids) for (const id of JSON.parse(row.question_ids) || []) answered.add(id);
      }
      const numbers = new Map(), tasks = new Map();
      for (const row of rows) {
        if (row.kind !== 'agent_turn') {
          if (row.task_id && !tasks.has(row.task_id)) tasks.set(row.task_id, row.id);
          if (answered.has(row.id)) continue;
        }
        const source = fromRow(roomId, row);
        if (!source) continue;
        const batchId = source.locator.batchId;
        const assignment = row.task_id && (row.assignment || tasks.get(row.task_id) === row.question_id);
        const question = source.blocks.find(block => block.role === 'question')?.text || '';
        const title = ((assignment && row.task_name) || question || source.blocks.at(-1).text || '问答')
          .replace(/\s+/g, ' ').trim().slice(0, 120).toWellFormed();
        const key = row.question_id || row.id;
        if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
        records.push({ ...source, title, turn: numbers.get(key), kind: 'answer', memberId: person.id,
          question: question.slice(0, 200).toWellFormed(), userEventId: row.question_id, eventId: row.id, threadId: person.id,
          asker: row.peer ? names.get(row.peer) || '团队成员' : assignment ? '项目经理' : '你',
          draftId: row.draft, parentId: row.board_parent,
          author: person.id === roomId ? '项目经理' : person.name, updatedAt: row.created_at,
          ...(batchId && { batchId, batch: '批次 ' + batchId.slice(0, 8), task: row.task_name || '' }) });
        if (row.peer_origin && names.has(row.peer) && belongs.get(roomId, row.peer, row.peer_origin)) {
          relations.push([row.peer_origin, row.id, 'parent', '成员提问']);
        }
        if (assignment) {
          if (row.dispatcher) relations.push([row.dispatcher, row.id, 'task', '分派任务']);
          for (const dep of dependencies.all(row.task_id)) {
            relations.push([dep.answer_event_id, row.id, 'reference', '明确引用']);
          }
        }
        const refs = row.refs && JSON.parse(row.refs);
        if (Array.isArray(refs)) {
          for (const ref of refs) if (typeof ref === 'string') relations.push([ref, row.id, 'reference', '明确引用']);
        }
        if (row.quoted) relations.push([row.quoted, row.id, 'reference', '明确引用']);
        if (row.parent && !row.draft && (!refs || refs.length)) relations.push([row.parent, row.id, 'parent', '原对话上轮']);
        // A summary for the original question updates the same card. The
        // original dispatch already links that card with each worker.
        if (row.summary && !row.question_id && person.id === roomId) {
          for (const input of inputs.all(roomId, row.summary)) relations.push([input.answer_event_id, row.id, 'summary', '本批汇总']);
        }
      }
    }
    return { records, relations };
  }
  return {
    project,
    roomOfThread: id => lookup.get(id)?.roomId,
    resolveRoom: ({ roomId }) => room.get(roomId),
    authorizeSource: authorized,
    readSource(input) {
      if (!authorized(input)) return null;
      const { roomId, locator } = input;
      return fromRow(roomId, one.get(roomId, roomId, locator.threadId, locator.eventId));
    },
    authorizeHandoff({ target, followUp }) {
      if (target.kind === 'batch' && target.recipientId !== target.roomId) return false;
      const recipient = member.get(target.roomId, target.recipientId);
      return recipient?.execution_host_id === 'local' &&
        (!followUp || ['pi-studio', 'claude-code', 'codex'].includes(recipient.engine_id));
    },
  };
}

module.exports = { createBoardSourcePort };
