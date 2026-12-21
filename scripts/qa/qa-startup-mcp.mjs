// Run after pnpm run build. A local MCP server holds its initialize reply
// until the workspace is interactive. No production profile or external tools.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const qa = new URL('../../.qa/', import.meta.url);
mkdirSync(qa, { recursive: true });
const dir = mkdtempSync(join(fileURLToPath(qa), 'startup-mcp-'));
const profile = join(dir, 'profile');
const release = join(dir, 'release');
const waiting = join(dir, 'waiting');
const snapshot = app => app.evaluate(({app}) => {
  const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  const { servers, tools, errors } = require('./electron/main/domains/mcp/index.cjs').mcpSnapshot();
  return { connected: servers.filter(s => s.connected).length, tools: tools.length, failures: errors.length };
});

async function launch(slow, quitWhileConnecting = false) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const { app, page } = await launchTestDesktop(dir, profile, 1260, 820);
  try {
    const windowMs = elapsed();
    await page.evaluate(() => window.piApi.waitForStartup());
    const runtimeMs = elapsed();
    await page.waitForSelector('#root:not([inert]) .app', { state: 'visible', timeout: 20000 });
    const interactiveMs = elapsed();
    console.log({ slow, windowMs, runtimeMs, interactiveMs, released: existsSync(release) });
    if (!slow) return;
    while (!existsSync(release) && (!existsSync(waiting) || (await snapshot(app)).tools < 4)) await delay(50);
    assert.equal(existsSync(release), false, 'workspace or fast tools waited for the slow MCP server');
    assert.deepEqual(await snapshot(app), { connected: 4, tools: 4, failures: 0 });
    if (quitWhileConnecting) return;
    writeFileSync(release, '');
    for (let i = 0; i < 100 && (await snapshot(app)).connected < 5; i++) await delay(50);
    const state = await snapshot(app);
    console.log('Connected after launch', state);
    assert.deepEqual(state, { connected: 5, tools: 5, failures: 0 });
  } finally {
    const closing = elapsed();
    await app.close();
    if (quitWhileConnecting) {
      assert.equal(existsSync(release), false, 'shutdown waited for a pending connection');
      console.log('Closed with initialization pending in', elapsed() - closing, 'ms');
    }
  }
}

try {
  await launch(false);
  const server = join(dir, 'local-mcp.mjs');
  writeFileSync(server, String.raw`
    import { createInterface } from 'node:readline';
    import { writeFileSync, existsSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    const [, , name, waiting, release] = process.argv;
    for await (const line of createInterface({ input: process.stdin })) {
      const m = JSON.parse(line);
      if (m.id === undefined) continue;
      if (m.method === 'initialize' && name === 'slow') {
        writeFileSync(waiting, '');
        while (!existsSync(release)) await delay(25);
      }
      const result = m.method === 'initialize'
        ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: '1' } }
        : { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] };
      console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    }
  `);
  const db = new DatabaseSync(join(profile, 'studio.sqlite'));
  try {
    const insert = db.prepare("INSERT INTO weave_mcp_servers (name, transport, command, args, created_at, updated_at) VALUES (?, 'stdio', ?, ?, 1, 1)");
    for (const name of ['fast1', 'fast2', 'fast3', 'fast4', 'slow']) {
      insert.run(name, process.execPath, JSON.stringify([server, name, waiting, release]));
    }
  } finally { db.close(); }
  for (const quitWhileConnecting of [false, true]) {
    rmSync(release, { force: true });
    rmSync(waiting, { force: true });
    // Only unblock a broken build so the fixture can still exit and report failure.
    const unblock = setTimeout(() => writeFileSync(release, ''), 15000);
    try { await launch(true, quitWhileConnecting); } finally { clearTimeout(unblock); }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
