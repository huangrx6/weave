'use strict';

// Domain schema v1. The studio migration owns PRAGMA user_version, backup and
// transaction boundaries. Never reinterpret the thread-level weave_team_board_*.
const layoutComments = {
  weave_board_items: {
    '': '工作空间画板的人工摆放、组及命名关联',
    board_id: '所属画板标识', kind: '对象类型', item_id: '板内对象标识',
    revision: '对象最后修改时的板修订号', data_json: '对象内容，移出卡保留布局，已删除的组和关联置空',
  },
  weave_board_views: {
    '': '各窗口的画板视野',
    board_id: '所属画板标识', window_id: '主进程确认的窗口标识',
    revision: '视野最后修改时的板修订号', view_json: '平移、缩放、布局方向与选中卡标识',
  },
};

function migrateLayout(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS weave_board_items (
      board_id TEXT NOT NULL REFERENCES weave_boards(board_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('cards','groups','links')),
      item_id TEXT NOT NULL, revision INTEGER NOT NULL, data_json TEXT,
      PRIMARY KEY(board_id,kind,item_id)
    );
    CREATE TABLE IF NOT EXISTS weave_board_views (
      board_id TEXT NOT NULL REFERENCES weave_boards(board_id) ON DELETE CASCADE,
      window_id TEXT NOT NULL, revision INTEGER NOT NULL, view_json TEXT NOT NULL,
      PRIMARY KEY(board_id,window_id)
    );
  `);
}

// No dependency on a persisted layout. Team can index history before the
// user's first edit. Only local notes and request projections keep full blocks.
function migrateSources(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS weave_board_source_state (
      room_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, partial INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS weave_board_sources (
      room_id TEXT NOT NULL, source_id TEXT NOT NULL, version_id TEXT NOT NULL,
      revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, eligible INTEGER NOT NULL,
      thread_id TEXT, event_id TEXT, task_id TEXT, batch_id TEXT,
      summary_json TEXT NOT NULL, content_hash TEXT NOT NULL, blocks_json TEXT,
      PRIMARY KEY(room_id, source_id, version_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS weave_board_source_event
      ON weave_board_sources(room_id, thread_id, event_id);
    CREATE INDEX IF NOT EXISTS weave_board_source_batch
      ON weave_board_sources(room_id, batch_id, updated_at);
    CREATE INDEX IF NOT EXISTS weave_board_source_version
      ON weave_board_sources(room_id, source_id, eligible, revision DESC);
    CREATE TABLE IF NOT EXISTS weave_board_source_quotes (
      room_id TEXT NOT NULL, source_id TEXT NOT NULL, version_id TEXT NOT NULL,
      ref_key TEXT NOT NULL, quote TEXT NOT NULL,
      PRIMARY KEY(room_id, source_id, version_id, ref_key)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS weave_board_source_edges (
      room_id TEXT NOT NULL, from_id TEXT NOT NULL, from_version TEXT NOT NULL, from_ref TEXT NOT NULL,
      to_id TEXT NOT NULL, to_version TEXT NOT NULL, evidence TEXT NOT NULL, evidence_id TEXT NOT NULL,
      relation TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(room_id, from_id, from_version, to_id, to_version, evidence, evidence_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS weave_board_source_in
      ON weave_board_source_edges(room_id, to_id, to_version, revision);
    CREATE TABLE IF NOT EXISTS weave_board_source_revoked (
      room_id TEXT NOT NULL, source_id TEXT NOT NULL, version_id TEXT NOT NULL,
      PRIMARY KEY(room_id, source_id, version_id)
    ) WITHOUT ROWID;
  `);
}

const ids = { room_id: '所属工作空间标识', source_id: '来源标识', version_id: '可见内容版本标识' };
const revision = '工作空间来源索引修订号';
const sourceComments = {
  weave_board_source_state: {
    '': '画板来源索引覆盖范围', room_id: ids.room_id, revision, partial: '是否仅加载部分历史',
  },
  weave_board_sources: {
    '': '画板来源版本与获准的可见摘要', ...ids, revision, updated_at: '来源活动时间', eligible: '是否可作为默认版本',
    thread_id: '原线程标识', event_id: '原事件标识', task_id: '原任务标识', batch_id: '原批次标识',
    summary_json: '公开摘要与筛选字段', content_hash: '公开内容或文件原始字节摘要',
    blocks_json: '仅画板自身内容保留的可见块',
  },
  weave_board_source_quotes: {
    '': '获准保留的画板选段', ...ids, ref_key: '有序块区间或选取范围', quote: '已核验的可见原句',
  },
  weave_board_source_edges: {
    '': '画板有依据的单跳关系索引', room_id: ids.room_id, from_id: '起点来源标识', from_version: '起点版本标识',
    from_ref: '起点选段或整轮引用', to_id: '终点来源标识', to_version: '终点版本标识', evidence: '依据类别',
    evidence_id: '原始依据记录标识', relation: '公开关系说明', revision,
  },
  weave_board_source_revoked: {
    '': '已撤销来源，防止迟到事件重新入板', ...ids, version_id: '失效版本标识，空值表示整个来源',
  },
};

function migrateBoardV1(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS weave_boards (
      room_id TEXT PRIMARY KEY, board_id TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS weave_board_operations (
      room_id TEXT NOT NULL REFERENCES weave_boards(room_id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL, digest TEXT NOT NULL, result_id TEXT,
      PRIMARY KEY (room_id, operation_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS weave_board_changes (
      room_id TEXT NOT NULL REFERENCES weave_boards(room_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, change_json TEXT NOT NULL,
      PRIMARY KEY (room_id, revision)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS weave_board_requests (
      room_id TEXT NOT NULL REFERENCES weave_boards(room_id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, target_id TEXT NOT NULL, version_id TEXT NOT NULL,
      purpose TEXT NOT NULL, attempt INTEGER NOT NULL, digest TEXT NOT NULL,
      preview_id TEXT NOT NULL UNIQUE, payload_json TEXT, state TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, execution_seq INTEGER NOT NULL DEFAULT 0,
      visible_text TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (room_id, request_id), UNIQUE (room_id, version_id),
      UNIQUE (room_id, purpose, target_id, attempt)
    );
    CREATE INDEX IF NOT EXISTS board_requests_state ON weave_board_requests(state);
    CREATE TABLE IF NOT EXISTS weave_board_handoffs (
      room_id TEXT NOT NULL REFERENCES weave_boards(room_id) ON DELETE CASCADE,
      handoff_id TEXT NOT NULL, target_json TEXT NOT NULL, payload_json TEXT NOT NULL,
      digest TEXT NOT NULL, receipt_json TEXT,
      PRIMARY KEY (room_id, handoff_id)
    ) WITHOUT ROWID;

    -- Reverse index of frozen references. No history edges or inferred parents.
    CREATE TABLE IF NOT EXISTS weave_board_dependencies (
      room_id TEXT NOT NULL REFERENCES weave_boards(room_id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL, version_id TEXT NOT NULL, position INTEGER NOT NULL,
      input_source TEXT NOT NULL, input_version TEXT NOT NULL, ref_json TEXT NOT NULL,
      PRIMARY KEY(room_id, owner_id, version_id, position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS board_dependencies_input
      ON weave_board_dependencies(room_id, input_source, input_version);

    -- The outbox must survive deletion of the room which created it.
    CREATE TABLE IF NOT EXISTS weave_board_cleanup (
      room_id TEXT NOT NULL, board_id TEXT NOT NULL, request_id TEXT NOT NULL,
      PRIMARY KEY (room_id, board_id, request_id)
    ) WITHOUT ROWID;
  `);
  migrateLayout(db);
  migrateSources(db);
  installBoardComments(db);
}

const room = { room_id: '工作空间标识' };
const boardComments = {
  ...sourceComments,
  ...layoutComments,
  weave_boards: { '': '工作空间共享画板', ...room, board_id: '画板标识', revision: '板修订号' },
  weave_board_operations: { '': '画板写入幂等回执', ...room, operation_id: '操作标识', digest: '操作摘要', result_id: '结果标识' },
  weave_board_changes: { '': '画板近期变动', ...room, revision: '板修订号', change_json: '变动对象标识（JSON）' },
  weave_board_requests: {
    '': '画板独立请求的意图与执行投影', ...room,
    request_id: '独立请求标识', target_id: '草稿或讲解锚点', version_id: '回答版本', purpose: '请求用途',
    attempt: '目标尝试序号', digest: '提交摘要', preview_id: '已受理预览标识', payload_json: '问题、模型及冻结引用（JSON）',
    state: '执行投影状态', seq: '可见事件游标', execution_seq: '执行侧已应用游标', visible_text: '未归档的可见回复',
  },
  weave_board_handoffs: {
    '': '画板交接草稿与回执', ...room, handoff_id: '交接标识', target_json: '目标与接收方（JSON）',
    payload_json: '说明及确认的材料引用（JSON）', digest: '交接预览摘要', receipt_json: '已确认的消息或批次回执（JSON）',
  },
  weave_board_dependencies: {
    '': '画板材料反向依赖', ...room, owner_id: '派生来源或交接标识', version_id: '派生版本',
    position: '材料顺序', input_source: '材料来源', input_version: '材料版本', ref_json: '材料定位引用（JSON）',
  },
  weave_board_cleanup: { '': '画板执行记录待清理队列', ...room, board_id: '原画板标识', request_id: '独立请求标识' },
};

function installBoardComments(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='weave_schema_comments'").get()) return;
  const insert = db.prepare('INSERT OR REPLACE INTO weave_schema_comments(table_name, column_name, comment) VALUES (?, ?, ?)');
  for (const [name, columns] of Object.entries(boardComments)) {
    for (const [column, description] of Object.entries(columns)) insert.run(name, column, description);
  }
}

module.exports = { migrateLayout, migrateSources, sourceComments, migrateBoardV1, boardComments, installBoardComments };
