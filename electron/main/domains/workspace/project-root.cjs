const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

// A conversation may refer to an isolated tree rather than its project root.
// Only grant it access while its owner is open and the registered path is safe.
function isProjectRoot(cwd, database) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
  if (cwd === DEFAULT_CWD) return true;
  const db = database || getStudioDatabase();
  if (db.getWorkspace(cwd)) return true;
  return isManagedRoot(cwd, db);
}

function isManagedRoot(cwd, db = getStudioDatabase(), canonical = false) {
  const tree = db.listManagedWorktrees?.().find(item => {
    if (item.path === cwd) return true;
    if (!canonical) return false;
    try { return fs.realpathSync(item.path) === cwd; } catch { return false; }
  });
  if (!tree || (tree.workspace !== DEFAULT_CWD && !db.getWorkspace(tree.workspace))) return false;
  const safe = require('../subagents/index.cjs').safeWorktreePath(tree, { database: db });
  return (canonical ? fs.realpathSync(safe) : safe) === cwd;
}

module.exports = { isProjectRoot, isManagedRoot };
