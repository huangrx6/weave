// Run with an independently installed baseline, e.g.
// node scripts/qa/qa-durable-upgrade.mjs .qa/baseline/node_modules
// Only the synthetic conversation below is opened. Each pass starts a fresh
// process so the SQLite worker and harness load the same copy of Pi.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const baseline = process.argv[2];
assert.ok(baseline, 'Supply the baseline node_modules directory');
const current = path.join(root, 'node_modules');
function version(modules) {
  return JSON.parse(fs.readFileSync(path.join(modules, '@earendil-works/pi-durable/package.json'), 'utf8')).version;
}
assert.notEqual(version(baseline), version(current), 'Expected distinct Durable versions');
fs.mkdirSync(path.join(root, '.qa'), { recursive: true });
const directory = fs.mkdtempSync(path.join(root, '.qa/durable-upgrade-'));
try {
  for (const [index, modules] of [baseline, current, baseline, current].entries()) {
    const cwd = path.join(directory, String(index));
    fs.mkdirSync(cwd);
    fs.symlinkSync(fs.realpathSync(modules), path.join(cwd, 'node_modules'), 'junction');
    for (const file of ['durable-storage.cjs', 'durable-storage-worker.cjs']) {
      fs.copyFileSync(path.join(root, 'electron/main/runtime', file), path.join(cwd, file));
    }
    fs.copyFileSync(path.join(root, 'scripts/qa/fixtures/durable-upgrade.mjs'), path.join(cwd, 'turn.mjs'));
    execFileSync(process.execPath, ['turn.mjs', String(index)], { cwd, stdio: 'inherit', timeout: 30000 });
    console.log('Pi Durable %s · %d messages verified', version(modules), (index + 1) * 2);
  }
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
