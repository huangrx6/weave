'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { StudioDatabase, createStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { migrateBoardV1, boardComments, installBoardComments } = require('../../electron/main/domains/board/index.cjs');

test('opening a v66 profile installs the shared board schema once without migrating legacy threads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-board-v66-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'studio.sqlite');
  const previous = createStudioDatabase(filename);
  try {
    previous.upsertWorkspace({ cwd: dir });
    previous.db.exec(`PRAGMA foreign_keys=OFF;
      INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,
        created_at,updated_at,board_nodes_json)
        SELECT 'legacy',cwd,1,'旧对话','','ready','answered','standalone',1,1,'["saved"]' FROM weave_workspaces;
      DELETE FROM weave_schema_comments WHERE table_name GLOB 'weave_board*';
      PRAGMA user_version=66;`);
    for (const table of Object.keys(boardComments)) previous.db.exec('DROP TABLE ' + table);
  } finally { previous.close(); }
  for (const first of [true, false]) {
    const current = createStudioDatabase(filename);
    try {
      assert.equal(Boolean(current.migrationBackupPath), first);
      assert.equal(current.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.equal(current.db.prepare("SELECT board_nodes_json FROM weave_team_threads WHERE id='legacy'").get().board_nodes_json, '["saved"]');
      assert.equal(current.db.prepare('SELECT count(*) AS n FROM weave_boards').get().n, 0);
      for (const name of Object.keys(boardComments)) {
        assert.ok(current.db.prepare("SELECT comment FROM weave_schema_comments WHERE table_name=? AND column_name=''").get(name)?.comment, name);
      }
    } finally { current.close(); }
  }
});

function legacy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-board-upgrade-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'studio.sqlite');
  const db = new DatabaseSync(filename);
  t.after(() => { if (db.isOpen) db.close(); });
  db.exec(`
    PRAGMA user_version = 65;
    CREATE TABLE weave_team_board_snapshots(id TEXT PRIMARY KEY, snapshot_json TEXT);
    INSERT INTO weave_team_board_snapshots VALUES ('snapshot', '{"legacy":true}');
    CREATE TABLE weave_team_threads(id TEXT PRIMARY KEY, board_nodes_json TEXT);
    INSERT INTO weave_team_threads VALUES ('old-thread', '[{"id":"old-node"}]');
    CREATE TABLE weave_schema_comments(table_name TEXT, column_name TEXT, comment TEXT, PRIMARY KEY(table_name,column_name));
    INSERT INTO weave_schema_comments VALUES ('weave_team_threads','board_nodes_json','原有节点');
  `);
  // Run the existing backup and transaction hooks without assigning the next
  // studio version here. The global migration sequence is owned by integration.
  const studio = Object.assign(Object.create(StudioDatabase.prototype), { db, filename });
  return { db, filename, studio };
}

test('domain v1 upgrade preserves thread diagrams, takes a readable preflight snapshot and installs every field comment', t => {
  const { db, filename, studio } = legacy(t);
  const backup = studio.backupBeforeMigration(65);
  studio.transaction(() => migrateBoardV1(db));
  studio.transaction(() => migrateBoardV1(db));
  installBoardComments(db);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'weave_board*'").all();
  assert.deepEqual(tables.map(table => table.name).sort(), Object.keys(boardComments).sort());
  for (const { name } of tables) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + name).get().n, 0);
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name);
    for (const column of ['', ...columns]) {
      const row = db.prepare('SELECT comment FROM weave_schema_comments WHERE table_name=? AND column_name=?').get(name, column);
      assert.ok(row?.comment, name + '.' + column);
    }
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 65);
  db.close();
  for (const file of [backup, filename]) {
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(reader.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(reader.prepare('SELECT snapshot_json FROM weave_team_board_snapshots').get().snapshot_json, '{"legacy":true}');
      assert.equal(reader.prepare('SELECT board_nodes_json FROM weave_team_threads').get().board_nodes_json, '[{"id":"old-node"}]');
      assert.equal(reader.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='weave_boards'").get().n, file === backup ? 0 : 1);
    } finally { reader.close(); }
  }
});

test('a failed domain upgrade rolls back together with its comments and leaves a usable backup', t => {
  const { db, studio } = legacy(t);
  const backup = studio.backupBeforeMigration(65);
  assert.throws(() => studio.transaction(() => {
    migrateBoardV1(db);
    throw Error('interrupted');
  }), /interrupted/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name GLOB 'weave_board*'").get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_schema_comments').get().n, 1);
  const copy = new DatabaseSync(backup, { readOnly: true });
  try { assert.equal(copy.prepare('PRAGMA quick_check').get().quick_check, 'ok'); }
  finally { copy.close(); }
});
