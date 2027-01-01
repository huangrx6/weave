const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  createThread,
  createAndStartThread,
  discoverLocalEngines,
  dispatchThread,
  getTeamBot,
  getThread,
  inspectThreadDiff,
  issueTaskMcpBridgeGrant,
  listBlackboardEntries,
  listEngineSpecs,
  listExecutionHosts,
  listThreadEvents,
  prepareCapabilityOverlay,
  saveTeamBot,
  shutdownTeamMcpBridge,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-engines-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-engines');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(userData, 'pi-studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = userData;

  if (withGit) {
    gitSync(repo, ['init', '-b', 'main']);
    gitSync(repo, ['config', 'user.name', 'Test User']);
    gitSync(repo, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(repo, 'index.js'), 'export const answer = 41;\n', 'utf8');
    gitSync(repo, ['add', 'index.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-engines' });

  t.after(async () => {
    await waitForTeamExecutionsForTest();
    await shutdownTeamMcpBridge();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('official engine catalog excludes community wrappers, separates gemini-cli and antigravity-cli, and supports shared CLI across bots', async (t) => {
  createFixture(t, { withGit: false });
  const specs = listEngineSpecs();
  const ids = new Set(specs.map((s) => s.id));

  assert.ok(ids.has('pi-studio'));
  assert.ok(ids.has('claude-code'));
  assert.ok(ids.has('codex'));
  assert.ok(ids.has('gemini-cli'));
  assert.ok(ids.has('antigravity-cli'));
  assert.ok(ids.has('opencode'));
  assert.ok(ids.has('qwen-code'));
  assert.ok(ids.has('kimi-cli'));
  assert.ok(ids.has('codebuddy-cli'));
  assert.ok(ids.has('kiro-cli'));
  assert.equal(ids.has('zcode'), false);

  for (const spec of specs) {
    assert.equal(typeof spec.installCommand, 'string', `${spec.id} must define string installCommand`);
    if (spec.installCommand) {
      assert.equal(/[\u4e00-\u9fff]/.test(spec.installCommand), false, `${spec.id} installCommand must be runnable shell command`);
    }
  }
  assert.equal(specs.find((s) => s.id === 'antigravity-cli')?.installCommand, '');
  assert.equal(ids.has('custom-acp'), false);
  for (const spec of specs) {
    assert.ok(['stream-json', 'pty', 'durable'].includes(spec.protocol));
    assert.doesNotMatch(JSON.stringify(spec), /acp/i);
  }
  assert.equal(specs.find((s) => s.id === 'kiro-cli')?.installCommand, '');
  assert.equal(specs.find((s) => s.id === 'opencode')?.installCommand, 'curl -fsSL https://opencode.ai/install | bash');
  assert.equal(specs.find((s) => s.id === 'claude-code')?.installCommand, 'npm install -g @anthropic-ai/claude-code');

  // Roles can share a CLI with different models, reasoning and instructions.
  const architect = saveTeamBot({
    name: '架构师-Claude',
    roleKind: 'lead',
    engineId: 'claude-code',
    engineModel: 'claude-opus-4-6',
    engineReasoning: 'high',
    enginePermissionMode: 'workspace_auto',
    capabilityMode: 'cli_native',
  });
  const reviewer = saveTeamBot({
    name: '审阅官-Claude',
    roleKind: 'reviewer',
    engineId: 'claude-code',
    engineModel: 'claude-sonnet-4-5',
    engineReasoning: 'medium',
    enginePermissionMode: 'cli_default',
    capabilityMode: 'overlay_studio',
    enableTeamMcp: true,
  });

  assert.equal(getTeamBot(architect.id).engineId, 'claude-code');
  assert.equal(getTeamBot(architect.id).engineModel, 'claude-opus-4-6');
  assert.equal(getTeamBot(reviewer.id).engineModel, 'claude-sonnet-4-5');
  assert.equal(getTeamBot(architect.id).enginePermissionMode, 'cli_default');
  assert.equal(getTeamBot(reviewer.id).capabilityMode, 'cli_native');
  assert.equal(getTeamBot(reviewer.id).enableTeamMcp, false);

  const discovered = await discoverLocalEngines({ forceRefresh: true });
  assert.equal(discovered.find((e) => e.id === 'pi-studio')?.available, true);
  const hosts = listExecutionHosts();
  assert.equal(hosts[0].id, 'local');
});

test('legacy bridge settings and unknown engines cannot launch or fall back to a different binary', async t => {
  const { dir, repo } = createFixture(t, { withGit: false });
  const { executeWithEngineAdapter, getEngineSpec, probeSingleEngine, probeLocalEngineHealth } = require('../../electron/main/domains/team/engines/index.cjs');
  const marker = path.join(dir, 'ran');
  const binaryPath = path.join(dir, 'codex-acp');
  fs.writeFileSync(binaryPath, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`, { mode: 0o755 });
  assert.throws(() => getEngineSpec('custom-acp'), /重新绑定/);
  assert.equal((await probeLocalEngineHealth('custom-acp')).available, false);
  const spec = getEngineSpec('codex');
  assert.equal((await probeSingleEngine(spec, { customBinary: binaryPath })).available, false);
  assert.equal((await probeSingleEngine(spec, { customBinary: path.join(dir, 'missing') })).available, false);
  const execute = bot => executeWithEngineAdapter({
    task: { id: 'task', workspace: repo }, worktreeInfo: { cwd: repo }, prompt: 'check', bot,
  });
  await assert.rejects(execute({ engineId: 'custom-acp', customEngine: { binaryPath } }), /重新绑定/);
  await assert.rejects(execute({ engineId: 'codex', customEngine: { binaryPath } }), /原生 CLI/);
  await assert.rejects(execute({ engineId: 'opencode', customEngine: { args: ['acp'] } }), /原生 CLI/);
  await assert.rejects(execute({ engineId: 'gemini-cli', executionHostId: 'remote', customEngine: { args: ['--experimental-acp'] } }), /原生 CLI/);
  assert.equal(fs.existsSync(marker), false);
});

test('native CLI conversation turns only resume an explicit member session', () => {
  const { getEngineSpec, buildInteractiveCliInvocation } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const { buildStreamCliInvocation, createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { buildTerminalCliArgs } = require('../../electron/main/domains/team/engines/adapters/pty-adapter.cjs');
  for (const spec of listEngineSpecs().filter(s => s.protocol === 'stream-json' && s.supportsResume)) {
    const { args } = buildStreamCliInvocation(spec, { bot: {}, prompt: 'go', sessionId: 'member-session' });
    assert.ok(args.includes('member-session'), spec.id);
    assert.ok(!args.includes('--continue'), spec.id);
  }
  const kiro = getEngineSpec('kiro-cli');
  const command = enginePermissionMode => buildTerminalCliArgs(kiro, {
    bot: { engineModel: 'model', engineReasoning: 'high', enginePermissionMode }, prompt: '--new-task',
  });
  assert.deepEqual(command('workspace_auto'), ['chat', '--no-interactive', '--model', 'model', '--effort', 'high', '--', '--new-task']);
  assert.ok(command('full_auto').includes('--trust-all-tools'));
  for (const id of ['latest', 'last', '1', '--yolo', 'a\nb']) {
    assert.throws(() => buildInteractiveCliInvocation('gemini-cli', { sessionId: id }), /会话标识/);
  }
  const acc = createStreamAccumulator('inspect', 'opencode');
  acc.ingestLine(JSON.stringify({ type: 'step_start', sessionID: 'room-member' }));
  acc.ingestLine(JSON.stringify({ type: 'tool_use', part: { sessionID: 'subagent', tool: 'read' } }));
  assert.equal(acc.state.sessionId, 'room-member');
});

test('room-specific CLI arguments cannot override the member session, directory or permissions', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
  for (const arg of ['--session=sibling', '-c', '--continue', '--auto', '--dir', '--attach']) {
    await assert.rejects(executeWithEngineAdapter({
      task: { id: 'task', workspace: repo }, worktreeInfo: { cwd: repo, roomId: 'room' },
      bot: { engineId: 'opencode', customEngine: { args: [arg] } }, prompt: 'work',
    }), /自动管理/);
  }
});

test('two room members sharing the native CLI never resume each other or a reset session', { skip: process.platform === 'win32' }, async t => {
  const { dir, repo } = createFixture(t, { withGit: false });
  const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
  const binaryPath = path.join(dir, 'mock-opencode');
  fs.writeFileSync(binaryPath, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.0.0'); process.exit(0); }
if (args[0] !== 'run' || args.includes('--continue') || args.includes('acp')) process.exit(1);
const previous = args.includes('--session') ? args[args.indexOf('--session') + 1] : '';
const sessionID = previous || 'member-' + args.at(-1);
console.log(JSON.stringify({ type: 'text', sessionID, part: { text: previous || 'new' } }));
`, { mode: 0o755 });
  const run = (member, engineSessionId, resetSession) => executeWithEngineAdapter({
    task: { id: member, workspace: repo, engineSessionId, resetSession }, thread: { id: member, roomId: 'room' },
    worktreeInfo: { cwd: repo, isolated: true, shared: true, roomId: 'room' }, prompt: member,
    bot: { id: member, engineId: 'opencode', enableTeamMcp: false, customEngine: { binaryPath } },
  });
  const [a, b] = await Promise.all([run('design'), run('build')]);
  assert.equal(a.engineSessionId, 'member-design');
  assert.equal(b.engineSessionId, 'member-build');
  assert.equal((await run('design', a.engineSessionId)).summary, 'member-design');
  assert.equal((await run('build', b.engineSessionId, true)).summary, 'new');
  assert.deepEqual(fs.readdirSync(repo), []);
});

test('read-only CLI rejects unsupported engines and remote execution before discovery', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
  for (const engineId of ['opencode', 'kiro-cli', 'custom-cli', 'gemini-cli', 'codex']) {
    await assert.rejects(executeWithEngineAdapter({
      task: { id: 'task', workspace: repo, fileAccess: 'read-only' }, worktreeInfo: { cwd: repo },
      bot: { engineId, enginePermissionMode: 'full_auto', executionHostId: engineId === 'codex' ? 'remote' : 'local' },
      prompt: 'inspect',
    }), /只读/);
  }
});

test('Pi CLI process configuration always uses the Weave-owned profile', t => {
  const { userData } = createFixture(t, { withGit: false });
  const { cliEnvironment } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const env = { PI_CODING_AGENT_DIR: '/should-not-use', HOME: '/should-not-use', USERPROFILE: '/should-not-use' };
  const home = path.join(fs.realpathSync(userData), 'data', 'pi-cli');
  assert.deepEqual(cliEnvironment({ id: 'pi-cli' }, env), {
    HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: path.join(home, 'agent'),
  });
  assert.equal(cliEnvironment({ id: 'codex' }, env), env);
});

test('capability overlay projects Worktree skill symlinks invisibly via .git/info/exclude and cleans up completely', async (t) => {
  const { dir, userData, repo, studio } = createFixture(t);

  // Create a managed Studio skill inside isolated PI_STUDIO_USER_DATA.
  const skillDir = path.join(userData, 'skills', 'clean-code-guide');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: clean-code-guide\ndescription: 代码整洁规范\n---\n# Clean Code\n保持函数短小清晰。\n',
    'utf8',
  );

  // Register a Studio MCP server.
  studio.upsertMcpServer({
    name: 'local-docs',
    transport: 'stdio',
    command: 'node',
    args: ['-e', 'process.exit(0)'],
    enabled: true,
  });

  const claudeBot = {
    name: 'Claude 叠加测试',
    engineId: 'claude-code',
    capabilityMode: 'overlay_studio',
    skills: null,
    mcpServers: ['local-docs'],
    enableTeamMcp: true,
  };
  const openCodeBot = { ...claudeBot, name: 'OpenCode 叠加测试', engineId: 'opencode' };
  const task = createThread(repo, { title: '测试能力投影', engineId: 'claude-code' });

  // An old role must not activate even an explicit overlay. Direct CLI runs
  // without a role can still opt into the existing capability bridge.
  const native = await prepareCapabilityOverlay({
    task, bot: { ...claudeBot, roleId: 'old-role' }, executionCwd: repo, isolated: true,
  });
  t.after(native.cleanup);
  assert.deepEqual(native.injectedSkills, []);
  assert.deepEqual(native.injectedMcps, []);
  assert.deepEqual(native.extraArgs, []);
  assert.deepEqual(native.extraEnv, {});
  assert.equal(native.skillPromptBlock, '');
  assert.equal(fs.existsSync(path.join(repo, '.agents')), false);
  const { turnNote } = require('../../electron/main/domains/team/team-turn-context.cjs');
  const note = '/skill:clean-code-guide 检查';
  assert.equal(turnNote({ ...task, botPresetId: 'old-role' }, {}, note, []), note);
  assert.match(turnNote(task, {}, note, null), /保持函数短小清晰/);

  // 1. Claude Code overlay: worktree skill symlinks (.agents/skills + .claude/skills) + temp --mcp-config.
  const claudeOverlay = await prepareCapabilityOverlay({
    task,
    bot: claudeBot,
    executionCwd: repo,
    isolated: true,
  });
  t.after(claudeOverlay.cleanup);
  assert.ok(claudeOverlay.injectedSkills.some((s) => s.name === 'clean-code-guide'));
  assert.ok(fs.lstatSync(path.join(repo, '.agents', 'skills', 'clean-code-guide')).isSymbolicLink());
  assert.ok(fs.lstatSync(path.join(repo, '.claude', 'skills', 'clean-code-guide')).isSymbolicLink());
  assert.equal(claudeOverlay.extraArgs[0], '--mcp-config');
  const tmpMcpPath = claudeOverlay.extraArgs[1];
  assert.equal(fs.existsSync(tmpMcpPath), true);
  const parsedMcp = JSON.parse(fs.readFileSync(tmpMcpPath, 'utf8'));
  assert.ok(parsedMcp.mcpServers['local-docs']);
  assert.ok(parsedMcp.mcpServers['pi-studio-team']);

  // Git status MUST be 100% clean because symlinks are excluded via .git/info/exclude (not .gitignore)!
  assert.equal(gitSync(repo, ['status', '--porcelain']), '');
  assert.equal(fs.existsSync(path.join(repo, '.gitignore')), false);

  // Cleanup removes symlinks, temp MCP file, and exclude marker.
  claudeOverlay.cleanup();
  assert.equal(fs.existsSync(tmpMcpPath), false);
  assert.equal(fs.existsSync(path.join(repo, '.agents', 'skills', 'clean-code-guide')), false);
  assert.equal(fs.existsSync(path.join(repo, '.claude', 'skills', 'clean-code-guide')), false);

  // 2. OpenCode overlay injects MCP via OPENCODE_CONFIG_CONTENT in memory without writing worktree files.
  const ocOverlay = await prepareCapabilityOverlay({
    task,
    bot: { ...openCodeBot, enginePermissionMode: 'workspace_auto' },
    executionCwd: repo,
    isolated: true,
  });
  t.after(ocOverlay.cleanup);
  assert.ok(ocOverlay.extraEnv.OPENCODE_CONFIG_CONTENT);
  const ocCfg = JSON.parse(ocOverlay.extraEnv.OPENCODE_CONFIG_CONTENT);
  assert.ok(ocCfg.mcp['local-docs']);
  assert.ok(ocCfg.mcp['pi-studio-team']);
  assert.equal(ocCfg.permission.external_directory, undefined);
  assert.equal(fs.existsSync(path.join(repo, 'opencode.json')), false);
  ocOverlay.cleanup();

  // A shared worktree must never expose another member's auth or skill links.
  for (const engineId of ['gemini-cli', 'opencode', 'claude-code', 'codex']) {
    const shared = await prepareCapabilityOverlay({
      task, bot: { ...claudeBot, engineId }, executionCwd: repo, isolated: true, shared: true,
    });
    t.after(shared.cleanup);
    assert.match(shared.skillPromptBlock, /clean-code-guide/);
    assert.deepEqual(shared.injectedSkills, []);
    assert.equal(fs.existsSync(path.join(repo, '.agents')), false);
    assert.equal(fs.existsSync(path.join(repo, '.gemini')), false);
    assert.equal(shared.injectedMcps.includes('pi-studio-team'), engineId !== 'gemini-cli');
    if (engineId === 'codex') {
      const token = shared.extraEnv.PI_TEAM_BRIDGE_TOKEN;
      assert.ok(token);
      assert.ok(!shared.extraArgs.join(' ').includes(token));
      assert.ok(shared.extraArgs.includes('mcp_servers.pi-studio-team.env_vars=["PI_TEAM_BRIDGE_TOKEN"]'));
    }
    shared.cleanup();
  }
  const readOnly = await prepareCapabilityOverlay({
    task: { ...task, fileAccess: 'read-only' }, bot: claudeBot, executionCwd: repo, isolated: true,
  });
  t.after(readOnly.cleanup);
  assert.deepEqual(readOnly.injectedSkills, []);
  assert.deepEqual(readOnly.injectedMcps, []);
  assert.deepEqual(readOnly.extraArgs, []);
  assert.ok(dir);
});

test('loopback team MCP bridge enforces Bearer token auth and executes v2.0 blackboard tools against SQLite', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '外部桥接测试员', engineId: 'opencode' });
  const thread = createThread(repo, {
    title: '验证跨引擎 MCP 桥接',
    botPresetId: bot.id,
  });

  const grant = await issueTaskMcpBridgeGrant({ taskId: thread.id, botId: bot.id });

  // Reject unauthorized calls.
  const unauthRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauthRes.status, 401);

  // List 7 v2.0 zero-pollution team tools.
  const listRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.result.tools.length, 7);

  // Execute team_publish_result over loopback MCP and verify blackboard entry.
  const callRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'team_publish_result',
        arguments: {
          key: 'mcp_probe',
          summary: '来自外部 CLI 的结构化黑板结论',
          data: { ok: true },
        },
      },
    }),
  });
  const callBody = await callRes.json();
  assert.equal(callBody.result.isError, undefined);
  assert.ok(listBlackboardEntries(thread.id).some((e) => e.key === 'mcp_probe' && e.summary.includes('结构化黑板结论')));

  // Revoke invalidates token immediately.
  grant.revoke();
  const revokedRes = await fetch(grant.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(revokedRes.status, 401);
});

test('orchestrator executes external stream-json CLI in isolated Worktree, persists events & sessionId, and keeps git diff spotless', async (t) => {
  const { dir, repo } = createFixture(t);

  // Create a real mock OpenCode CLI executable script emitting NDJSON events & modifying index.js.
  const mockBin = path.join(dir, 'mock-opencode');
  const argvFile = path.join(dir, 'invocation.json');
  fs.writeFileSync(
    mockBin,
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--version')) {
  console.log('opencode 1.2.3-mock');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(process.cwd(), 'index.js'), 'export const answer = 42;\\n', 'utf8');
console.log(JSON.stringify({ type: 'reasoning', part: { sessionID: 'ses_mock_001', text: '先检查 index.js 并更新常量。' } }));
console.log(JSON.stringify({ type: 'tool_use', part: { sessionID: 'ses_mock_001', callID: 'call_1', tool: 'edit', state: { input: { path: 'index.js' } } } }));
console.log(JSON.stringify({ type: 'text', part: { sessionID: 'ses_mock_001', text: '已将 answer 更新为 42。' } }));
console.log(JSON.stringify({ type: 'step_finish', part: { sessionID: 'ses_mock_001', cost: 0.002, tokens: { input: 120, output: 30 } } }));
`,
    { mode: 0o755 },
  );

  const advisor = saveTeamBot({ name: '测试顾问', instructions: '核对边界情况', memory: '顾问专属记忆' });
  const bot = saveTeamBot({
    name: 'OpenCode 执行员',
    description: '维护常量定义',
    instructions: '只改目标文件',
    personality: '简短明确',
    memory: '长期遵循团队的命名约定',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
    defaultIsolation: 'worktree',
    customEngine: { binaryPath: mockBin },
  });
  const thread = await createAndStartThread(repo, {
    title: '把 answer 改为 42',
    prompt: `请 #[agent:${advisor.id}|weave-09|测试顾问] 配合修改`,
    botPresetId: bot.id,
  });
  await waitForTeamExecutionsForTest();
  const argv = JSON.parse(fs.readFileSync(argvFile, 'utf8'));
  assert.equal(argv[argv.indexOf('--model') + 1], bot.engineModel);
  assert.match(argv.at(-1), /OpenCode 执行员\n维护常量定义/);
  assert.match(argv.at(-1), /只改目标文件/);
  assert.match(argv.at(-1), /简短明确/);
  assert.match(argv.at(-1), /长期遵循团队的命名约定/);
  assert.match(argv.at(-1), /核对边界情况/);
  assert.doesNotMatch(argv.at(-1), /#\[agent:|顾问专属记忆/);

  const finished = getThread(thread.id);
  assert.equal(finished.displayState, 'ready');
  assert.equal(finished.engineSessionId, 'ses_mock_001');
  assert.equal(finished.totalTokens, 150);
  assert.equal(finished.totalCostUsd, 0.002);

  const diff = await inspectThreadDiff(thread.id);
  assert.equal(diff.changed, true);
  assert.equal(diff.changedFiles, 1);
  assert.equal(diff.files[0].path, 'index.js');

  const events = listThreadEvents(thread.id);
  const turn = events.find((e) => e.kind === 'agent_turn');
  assert.ok(turn);
  assert.ok(String(turn.content).includes('42'));
  assert.ok(String(turn.payload?.thinking || '').includes('index.js'));
  assert.ok(Array.isArray(turn.payload?.toolCalls) && turn.payload.toolCalls.some((tc) => tc.name === 'edit'));
});

test('real CLI dispatch selects structured planning for Claude and Codex even when a role prefers its terminal', async t => {
  const { dir, repo } = createFixture(t);
  const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
  for (const engineId of ['claude-code', 'codex']) {
    const cmd = path.join(dir, engineId);
    const capture = cmd + '.json';
    const text = JSON.stringify({ nodes: [{ key: 'one', title: '梳理配置' }] });
    const events = engineId === 'codex' ? [{ type: 'item.completed', item: { type: 'agent_message', text } }] : [
      { type: 'assistant', message: { content: [{ type: 'text', text }] } },
      { type: 'result', subtype: 'success', is_error: false, result: text },
    ];
    fs.writeFileSync(cmd, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
require('node:fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify(process.argv.slice(2)));
for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
`, { mode: 0o755 });
    const task = createThread(repo, { title: 'plan', kind: 'orchestrator', engineId });
    const result = await executeWithEngineAdapter({
      task: { ...task, manualLead: true, fileAccess: 'read-only' },
      bot: { engineId, enginePermissionMode: 'full_auto', engineLaunchMode: 'terminal',
        customEngine: { binaryPath: cmd, args: ['--unsafe-override'] } },
      worktreeInfo: { cwd: repo, isolated: false }, prompt: 'plan', run: { id: task.id },
    });
    assert.equal(result.status, 'completed');
    assert.match(result.summary, /梳理配置/);
    const argv = JSON.parse(fs.readFileSync(capture, 'utf8'));
    assert.equal(argv.includes('--unsafe-override'), false);
    if (engineId === 'codex') assert.equal(argv[argv.indexOf('--sandbox') + 1], 'read-only');
    else assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'plan');
  }
});

test('CLI execution receives the full prompt while live and final transcripts use only the display text', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { createStreamAccumulator, executeStreamCliAdapter } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { executePtyAdapter } = require('../../electron/main/domains/team/engines/adapters/pty-adapter.cjs');
  const prompt = '内部角色说明\n\n核对导航\n\n交接与输出格式';
  assert.equal(createStreamAccumulator(prompt).buildTranscript()[0].content[0].text, prompt);
  assert.equal(createStreamAccumulator(prompt, 'codex', { displayText: '' }).buildTranscript()[0].content[0].text, '');
  for (const [execute, displayText] of [[executeStreamCliAdapter, '核对导航'], [executePtyAdapter, '']]) {
    const snapshots = [];
    const script = `if (process.argv[1] !== ${JSON.stringify(prompt)}) process.exit(1); console.log('OK')`;
    const result = await execute({
      task: { displayText }, prompt, worktreeInfo: { cwd: repo },
      bot: { engineId: 'custom-cli', customEngine: { binaryPath: process.execPath, args: ['-e', script, '--', '{{prompt}}'] } },
      onTranscriptUpdate: transcript => snapshots.push(transcript),
    });
    assert.ok(snapshots.length);
    for (const transcript of [...snapshots, result.transcript]) {
      assert.deepEqual(transcript.filter(message => message.role === 'user').map(message => message.content),
        [[{ type: 'text', text: displayText }]]);
    }
  }
});

test('Claude and Codex planning does not inherit automatic edit permissions', () => {
  const { buildStreamCliInvocation } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const input = { bot: { enginePermissionMode: 'full_auto', customEngine: {
    args: ['--dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox'],
  } }, readOnly: true, prompt: 'plan' };
  for (const sessionId of ['', 'prev']) {
    const args = id => buildStreamCliInvocation({ id }, { ...input, sessionId }).args;
    const claude = args('claude-code');
    assert.equal(claude[claude.indexOf('--permission-mode') + 1], 'plan');
    assert.ok(!claude.includes('--dangerously-skip-permissions'));
    const codex = args('codex');
    assert.ok(codex.includes(sessionId ? 'sandbox_mode="read-only"' : 'read-only'));
    assert.ok(!codex.includes('--dangerously-bypass-approvals-and-sandbox'));
  }
});

test('Codex keeps a strict review verdict separate from adjacent progress and preserves the summary', async t => {
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { reviewGroupPatch, setThreadExecutorForTest } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  const { repo } = createFixture(t, { withGit: false });
  const parent = createThread(repo, { title: '验收', kind: 'orchestrator', engineId: 'codex' });
  const review = () => reviewGroupPatch(parent, { cwd: repo, branch: 'main', diff: { patch: 'diff' } }, new AbortController().signal);
  t.after(() => setThreadExecutorForTest(null));
  const verdict = { verdict: 'approved', summary: '验证通过', notes: [] };
  const json = JSON.stringify(verdict);
  for (const withId of [true, false]) {
    const acc = createStreamAccumulator('review', 'codex');
    const complete = (id, text) => acc.ingestLine(JSON.stringify({
      type: 'item.completed', item: { type: 'agent_message', ...(withId ? { id } : {}), text },
    }));
    complete('progress', '正在核对 {配置}');
    complete('final', json);
    acc.ingestLine(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 8, output_tokens: 12 } }));
    const blocks = acc.buildTranscript()[1].content;
    assert.deepEqual(blocks.map(b => b.text), ['正在核对 {配置}', json]);
    assert.deepEqual(JSON.parse(blocks.at(-1).text), verdict);
    assert.notEqual(blocks[0].id, blocks[1].id);
    assert.equal(acc.summary(), '正在核对 {配置}\n' + json);
    assert.equal(acc.state.tokens, 20);
    setThreadExecutorForTest(async () => ({ status: 'completed', summary: acc.summary(), transcript: acc.buildTranscript() }));
    assert.equal((await review()).verdict, 'approved');
    complete('extra', '解释和 JSON 混在同一消息中 ' + json);
    await assert.rejects(review(), /未返回完整结论/);
  }
});

test('Codex updates only its own message snapshot and keeps ordinary text and tools in order', () => {
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const acc = createStreamAccumulator('inspect', 'codex');
  const emit = (type, item) => acc.ingestLine(JSON.stringify({ type, item }));
  const message = (id, text) => ({ type: 'agent_message', id, text });
  const blocks = () => acc.buildTranscript()[1].content;
  emit('item.completed', message('first', '开始检查'));
  emit('item.started', message('second', '读取'));
  emit('item.updated', message('second', '读取文件'));
  assert.deepEqual(blocks().map(b => b.text), ['开始检查', '读取文件']);
  const id = blocks()[1].id;
  const command = { type: 'command_execution', id: 'cmd', command: 'cat config' };
  emit('item.started', command);
  emit('item.completed', message('second', '读取配置'));
  emit('item.completed', { ...command, exit_code: 0, aggregated_output: 'ok' });
  emit('item.updated', message('final', '检查'));
  emit('item.completed', message('final', '检查完成'));
  const content = blocks();
  assert.deepEqual(content.map(b => b.type), ['text', 'text', 'toolCall', 'text']);
  assert.equal(content[1].id, id);
  assert.equal(content[2].output, 'ok');
  assert.equal(content[2].status, 'completed');
  assert.deepEqual(content.filter(b => b.type === 'text').map(b => b.text), ['开始检查', '读取配置', '检查完成']);
  assert.equal(acc.summary(), '开始检查\n读取配置\n检查完成');
});

test('Claude streams public deltas before final blocks and preserves tool results across a failed turn', () => {
  const { createStreamAccumulator, buildStreamCliInvocation } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const invocation = buildStreamCliInvocation({ id: 'claude-code' }, { prompt: 'sample' });
  assert.ok(invocation.args.includes('--include-partial-messages'));
  const acc = createStreamAccumulator('sample');
  const emit = (message) => acc.ingestLine(JSON.stringify(message));
  const delta = (delta) => emit({ type: 'stream_event', event: { type: 'content_block_delta', delta } });
  delta({ type: 'thinking_delta', thinking: '核对' });
  delta({ type: 'text_delta', text: '结果' });
  assert.equal(acc.summary(), '结果');
  emit({ type: 'assistant', message: { content: [
    { type: 'thinking', thinking: '核对' }, { type: 'thinking', redacted: true, thinking: 'opaque' },
    { type: 'tool_use', id: 'r', name: 'Read', input: { path: 'sample' } }, { type: 'text', text: '结果' },
  ] } });
  emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: 'OK' }] } });
  emit({ type: 'result', is_error: true, result: '请求超时' });
  const blocks = acc.buildTranscript()[1].content;
  assert.deepEqual(blocks.filter((b) => b.type === 'thinking').map((b) => b.thinking), ['核对']);
  assert.equal(acc.summary(), '结果');
  assert.equal(blocks.find((b) => b.name === 'Read').output, 'OK');
  assert.equal(acc.state.terminalError, true);
  assert.equal(acc.state.errors.at(-1), '请求超时');
});

test('discoverLocalEngines resolves npm package versions without spawning and caches native CLI versions by stat signature', async (t) => {
  const { dir } = createFixture(t, { withGit: false });
  const { clearEngineDiscoveryCache, readNpmPackageVersionFast } = require('../../electron/main/domains/team/engines/discovery.cjs');
  clearEngineDiscoveryCache();

  // 1. Unscoped & scoped npm CLI symlinks: should read package.json without executing the binary.
  const binDir = path.join(dir, 'bin');
  const ocPkgDir = path.join(dir, 'lib', 'node_modules', 'opencode-ai');
  const piPkgDir = path.join(dir, 'lib', 'node_modules', '@scope', 'pi-coding-agent');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(ocPkgDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(piPkgDir, 'dist'), { recursive: true });

  fs.writeFileSync(path.join(ocPkgDir, 'package.json'), JSON.stringify({ name: 'opencode-ai', version: '9.8.7' }), 'utf8');
  fs.writeFileSync(path.join(piPkgDir, 'package.json'), JSON.stringify({ name: '@scope/pi-coding-agent', version: '4.5.6' }), 'utf8');

  const npmSpawnMarker = path.join(dir, 'npm-spawned.txt');
  const ocTarget = path.join(ocPkgDir, 'bin', 'opencode');
  const piTarget = path.join(piPkgDir, 'dist', 'cli.js');
  const failIfSpawned = `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(npmSpawnMarker)}, 'spawned');\nconsole.log('should-not-run');\n`;
  fs.writeFileSync(ocTarget, failIfSpawned, { mode: 0o755 });
  fs.writeFileSync(piTarget, failIfSpawned, { mode: 0o755 });
  fs.symlinkSync(ocTarget, path.join(binDir, 'opencode'));
  fs.symlinkSync(piTarget, path.join(binDir, 'pi'));

  assert.equal(await readNpmPackageVersionFast(ocTarget), '9.8.7');
  assert.equal(await readNpmPackageVersionFast(piTarget), '4.5.6');

  // 2. Non-npm standalone executable: spawns once, then hits mtime+size cache on repeat scan.
  const spawnCountFile = path.join(dir, 'claude-spawns.txt');
  const claudeBin = path.join(binDir, 'claude');
  fs.writeFileSync(
    claudeBin,
    `#!${process.execPath}
const fs = require('node:fs');
const p = ${JSON.stringify(spawnCountFile)};
const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0;
fs.writeFileSync(p, String(n + 1));
console.log('claude 2.1.0');
`,
    { mode: 0o755 },
  );

  const customEnv = { PATH: binDir };
  const first = await discoverLocalEngines({ env: customEnv });
  assert.equal(first.find((e) => e.id === 'opencode')?.version, '9.8.7');
  assert.equal(first.find((e) => e.id === 'pi-cli')?.version, '4.5.6');
  assert.equal(first.find((e) => e.id === 'claude-code')?.version, 'claude 2.1.0');
  assert.equal(fs.existsSync(npmSpawnMarker), false, 'npm CLIs must not be spawned during discovery');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '1');

  // Repeat scan with identical binary stat must reuse version cache without spawning claude again.
  const second = await discoverLocalEngines({ env: customEnv });
  assert.equal(second.find((e) => e.id === 'claude-code')?.version, 'claude 2.1.0');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '1');

  // Updating the standalone binary invalidates the stat-keyed cache and picks up the new version.
  fs.writeFileSync(
    claudeBin,
    `#!${process.execPath}
const fs = require('node:fs');
const p = ${JSON.stringify(spawnCountFile)};
const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0;
fs.writeFileSync(p, String(n + 1));
console.log('claude 2.2.0-updated');
`,
    { mode: 0o755 },
  );
  const third = await discoverLocalEngines({ env: customEnv });
  assert.equal(third.find((e) => e.id === 'claude-code')?.version, 'claude 2.2.0-updated');
  assert.equal(fs.readFileSync(spawnCountFile, 'utf8'), '2');

  // 3. Concurrent default-env cold misses share a single in-flight discovery promise.
  clearEngineDiscoveryCache();
  const [a, b] = await Promise.all([discoverLocalEngines(), discoverLocalEngines()]);
  assert.strictEqual(a, b);
});

test('teamSettings persists orchestration policies and per-engine preferences, and probeLocalEngineHealth checks CLI health safely', async (t) => {
  const { dir } = createFixture(t, { withGit: false });
  const { getTeamSettings, saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
  const { probeLocalEngineHealth } = require('../../electron/main/domains/team/engines/discovery.cjs');

  const saved = saveTeamSettings({
    maxConcurrentTasks: 5,
    globalConcurrencyCap: 12,
    maxAutoRelays: 3,
    autoReviewOnComplete: true,
    defaultReviewerBotId: 'reviewer-1',
    autoCleanupWorktreeOnDelivery: false,
    defaultIsolation: 'workspace',
    engines: {
      opencode: {
        enabled: false,
        defaultModel: 'opencode-go/deepseek-v4.1-flash',
        defaultReasoning: 'high',
        defaultPermissionMode: 'full_auto',
        extraArgs: '--profile fast',
        binaryOverride: '/usr/local/bin/opencode',
      },
      'non-existent-engine': {
        enabled: false,
      },
    },
  });

  assert.equal(saved.maxConcurrentTasks, 5);
  assert.equal(saved.globalConcurrencyCap, 12);
  assert.equal(saved.maxAutoRelays, 3);
  assert.equal(saved.autoDispatchDag, undefined);
  assert.equal(saved.autoReviewOnComplete, true);
  assert.equal(saved.defaultReviewerBotId, 'reviewer-1');
  assert.equal(saved.autoCleanupWorktreeOnDelivery, false);
  assert.equal(saved.defaultIsolation, 'workspace');
  assert.equal(saved.engines.opencode.enabled, false);
  assert.equal(saved.engines.opencode.defaultModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(saved.engines.opencode.defaultReasoning, 'high');
  assert.equal(saved.engines.opencode.defaultPermissionMode, 'full_auto');
  assert.equal(saved.engines.opencode.extraArgs, '--profile fast');
  assert.equal(saved.engines['non-existent-engine'], undefined);

  const reloaded = getTeamSettings();
  assert.equal(reloaded.maxAutoRelays, 3);
  assert.equal(reloaded.engines.opencode.enabled, false);

  // Builtin engine probe is always ready.
  const builtinHealth = await probeLocalEngineHealth('pi-studio');
  assert.equal(builtinHealth.ok, true);
  assert.equal(builtinHealth.authStatus, 'ready');
  assert.equal(builtinHealth.mcpSupported, true);

  // External CLI probe honors customBinary and detects env auth indicator without leaking values.
  const fakeOc = path.join(dir, 'fake-opencode');
  fs.writeFileSync(fakeOc, `#!${process.execPath}\nconsole.log('opencode 1.25.0');\n`, { mode: 0o755 });
  const ocHealth = await probeLocalEngineHealth('opencode', {
    customBinary: fakeOc,
    env: { PATH: dir, OPENCODE_API_KEY: 'super-secret-value-never-returned' },
  });
  assert.equal(ocHealth.ok, true);
  assert.equal(ocHealth.available, true);
  assert.equal(ocHealth.version, '1.25.0');
  assert.equal(ocHealth.binaryPath, fakeOc);
  assert.equal(ocHealth.authStatus, 'configured');
  assert.equal(ocHealth.authDetail.includes('super-secret-value-never-returned'), false);
  assert.equal(ocHealth.mcpSupported, true);

  // Missing engine returns clean missing state.
  const missingHealth = await probeLocalEngineHealth('aider', { env: { PATH: dir } });
  assert.equal(missingHealth.ok, false);
  assert.equal(missingHealth.available, false);
  assert.equal(missingHealth.authStatus, 'missing');

  // applyEngineSettingsToBot applies engine defaults only where the bot omitted them, and splits quoted extraArgs.
  const { applyEngineSettingsToBot, splitCliArgs } = require('../../electron/main/domains/team/engines/index.cjs');
  assert.deepEqual(splitCliArgs('--profile "fast dev" --flag=\'a b\''), ['--profile', 'fast dev', '--flag=a b']);
  const mergedBot = applyEngineSettingsToBot(
    {
      id: 'b-1',
      engineId: 'opencode',
      engineModel: '',
      engineReasoning: 'default',
      enginePermissionMode: 'cli_default',
      customEngine: { args: ['--bot-flag'] },
    },
    saved.engines.opencode,
  );
  assert.equal(mergedBot.engineModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(mergedBot.engineReasoning, 'high');
  assert.equal(mergedBot.enginePermissionMode, 'full_auto');
  assert.equal(mergedBot.customEngine.binaryPath, '/usr/local/bin/opencode');
  assert.deepEqual(mergedBot.customEngine.args, ['--profile', 'fast', '--bot-flag']);

  // PATH helpers preserve login shell PATH entries and prepend binary dir for `#!/usr/bin/env node` shims.
  const { mergeLoginAndProcessEnv, prependBinaryDirToEnv } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const mergedEnv = mergeLoginAndProcessEnv(
    { PATH: '/Users/dev/.nvm/versions/node/v24.16.0/bin:/opt/homebrew/bin', CUSTOM_TOKEN: 'ok' },
    { PATH: '/usr/bin:/bin' },
  );
  assert.equal(mergedEnv.CUSTOM_TOKEN, 'ok');
  assert.equal(mergedEnv.PATH.startsWith('/Users/dev/.nvm/versions/node/v24.16.0/bin'), true);
  assert.equal(mergedEnv.PATH.includes('/usr/bin'), true);

  const prepended = prependBinaryDirToEnv({ PATH: '/usr/bin:/bin' }, '/opt/custom/bin/codex');
  assert.equal(prepended.PATH.startsWith('/opt/custom/bin'), true);

  // Failing CLI surfaces first stderr diagnostic line instead of generic Command failed message.
  const brokenCli = path.join(dir, 'broken-codex');
  fs.writeFileSync(brokenCli, `#!${process.execPath}\nconsole.error('missing runtime lib');\nprocess.exit(1);\n`, { mode: 0o755 });
  const brokenHealth = await probeLocalEngineHealth('codex', { customBinary: brokenCli, env: { PATH: '/usr/bin:/bin' } });
  assert.equal(brokenHealth.ok, false);
  assert.equal(brokenHealth.authDetail.includes('missing runtime lib'), true);
});

test('CLI invocation builders, Pi CLI JSON parser, and stdio MCP forwarder work end-to-end', async (t) => {
  const { repo } = createFixture(t);
  const { getEngineSpec } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const {
    buildStreamCliInvocation,
    createStreamAccumulator,
  } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const {
    issueTaskMcpBridgeGrant,
  } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');

  // 1. Codex 0.173+ flags: never emits removed --full-auto, supports resume & non-git --skip-git-repo-check.
  const codexFresh = buildStreamCliInvocation(getEngineSpec('codex'), {
    bot: { engineModel: 'o3', engineReasoning: 'high', enginePermissionMode: 'full_auto' },
    prompt: '- fix bug',
    isolated: false,
  });
  assert.equal(codexFresh.args.includes('--full-auto'), false);
  assert.equal(codexFresh.args.includes('--dangerously-bypass-approvals-and-sandbox'), true);
  assert.equal(codexFresh.args.includes('--skip-git-repo-check'), true);
  assert.deepEqual(codexFresh.args.slice(-2), ['--', '- fix bug']);

  const codexResume = buildStreamCliInvocation(getEngineSpec('codex'), {
    bot: { enginePermissionMode: 'workspace_auto' },
    prompt: 'continue',
    sessionId: 'thr_123',
    isolated: true,
  });
  assert.deepEqual(codexResume.args.slice(0, 3), ['exec', 'resume', '--json']);
  assert.equal(codexResume.args.includes('--sandbox'), false);
  assert.equal(codexResume.args.includes('sandbox_mode="workspace-write"'), true);
  assert.deepEqual(codexResume.args.slice(-3), ['--', 'thr_123', 'continue']);

  // 2. OpenCode flags include --auto on full_auto and `--` before prompt.
  const ocInv = buildStreamCliInvocation(getEngineSpec('opencode'), {
    bot: { engineModel: 'openai/gpt-5', engineReasoning: 'high', enginePermissionMode: 'full_auto' },
    prompt: '- list files',
  });
  assert.equal(ocInv.args.includes('--auto'), true);
  assert.equal(ocInv.args.includes('--thinking'), true);
  assert.equal(buildStreamCliInvocation(getEngineSpec('opencode'), {
    bot: { engineReasoning: 'off' }, prompt: 'hello',
  }).args.includes('--thinking'), false);
  assert.deepEqual(ocInv.args.slice(-2), ['--', '- list files']);

  // 3. Pi CLI `--mode json` streaming + message_end deduplication.
  const piInv = buildStreamCliInvocation(getEngineSpec('pi-cli'), {
    bot: { engineModel: 'sonnet', engineReasoning: 'medium' },
    prompt: '- hello',
  });
  assert.deepEqual(piInv.args.slice(0, 4), ['-p', '--mode', 'json', '--no-session']);
  assert.deepEqual(piInv.args.slice(-2), ['--', '- hello']);

  const acc = createStreamAccumulator('hello');
  acc.ingestLine(JSON.stringify({ type: 'session', id: 'pi_ses_01' }));
  acc.ingestLine(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考中' } }));
  acc.ingestLine(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '半截' } }));
  assert.equal(acc.summary(), '半截');
  acc.ingestLine(JSON.stringify({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '完整思考' },
        { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'index.js' } },
        { type: 'text', text: '完整回复内容' },
      ],
      usage: { totalTokens: 321, cost: { total: 0.0042 } },
    },
  }));
  assert.equal(acc.state.sessionId, 'pi_ses_01');
  assert.equal(acc.state.tokens, 321);
  assert.equal(acc.state.costUsd, 0.0042);
  assert.equal(acc.summary(), '完整回复内容');

  // 4. Real child-process spawn of team-mcp-stdio.cjs with ELECTRON_RUN_AS_NODE=1 over stdio JSON-RPC.
  const { spawn } = require('node:child_process');
  const botA = saveTeamBot({ name: 'Alpha', engineId: 'codex', roleKind: 'lead' });
  const thread = createThread(repo, { title: 'stdio MCP 实测', botPresetId: botA.id });
  const grant = await issueTaskMcpBridgeGrant({ taskId: thread.id, botId: botA.id });
  t.after(() => grant.revoke());
  assert.equal(grant.stdioServerSpec.env.ELECTRON_RUN_AS_NODE, '1');

  const stdioReplies = await new Promise((resolve, reject) => {
    const child = spawn(grant.stdioServerSpec.command, grant.stdioServerSpec.args, {
      env: { ...process.env, ...grant.stdioServerSpec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const l of lines) {
        if (l.trim()) out.push(JSON.parse(l));
      }
      if (out.length >= 2) {
        child.stdin.end();
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'team_publish_result', arguments: { key: 'stdio_check', summary: 'stdio 桥接实测通过' } },
    })}\n`);
  });
  assert.equal(stdioReplies[0].result.serverInfo.name, 'pi-studio-team');
  assert.equal(stdioReplies[1].result.isError, undefined);
  assert.ok(listBlackboardEntries(thread.id).some((e) => e.key === 'stdio_check' && e.summary.includes('stdio 桥接实测通过')));
});

test('bounded stream/PTY buffers, process-group abort, and discovery override cache hold under stress', async (t) => {
  const { dir, repo } = createFixture(t);
  const { createTailBuffer, truncateToolArguments } = require('../../electron/main/domains/team/engines/adapters/process-utils.cjs');
  const { createStreamAccumulator, executeStreamCliAdapter } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const { executePtyAdapter } = require('../../electron/main/domains/team/engines/adapters/pty-adapter.cjs');
  const { discoverLocalEngines, clearEngineDiscoveryCache } = require('../../electron/main/domains/team/engines/discovery.cjs');

  // 1. Bounded tail buffer & stream accumulator under 5,000 lines (>1MB) + huge tool arguments.
  const tail = createTailBuffer(1_000, '\n');
  for (let i = 0; i < 400; i += 1) {
    tail.push(`line-${i}-${'x'.repeat(20)}`);
  }
  const tailOut = tail.toString();
  assert.ok(tailOut.length <= 1_000);
  assert.equal(tailOut.includes('line-399-'), true);

  const hugeArgs = truncateToolArguments({ content: 'A'.repeat(20_000), keep: 42 });
  assert.ok(hugeArgs.content.length <= 1_505);
  assert.equal(hugeArgs.keep, 42);

  const acc = createStreamAccumulator('stress');
  const t0 = Date.now();
  for (let i = 0; i < 3_000; i += 1) {
    acc.ingestLine(JSON.stringify({ type: 'text', part: { text: `chunk-${i}-${'y'.repeat(180)}` } }));
  }
  acc.ingestLine(JSON.stringify({
    type: 'tool_use',
    part: { id: 'big-tc', tool: 'write', input: { filePath: 'a.ts', body: 'Z'.repeat(50_000) } },
  }));
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 1_500, `3k-line ingest should stay fast, took ${elapsedMs}ms`);
  assert.equal(acc.state.rawLines.length, 200);
  assert.equal(acc.state.rawLines.at(-1).includes('big-tc'), true);
  assert.ok(acc.state.toolCalls.at(-1).arguments.body.length <= 1_505);
  const tr = acc.buildTranscript();
  const assistantText = tr[1].content.find((b) => b.type === 'text')?.text || '';
  assert.ok(assistantText.length <= 16_000);
  assert.equal(assistantText.includes('chunk-2999-'), true);

  // 2. PTY adapter retains final output even after >300 stdout chunks.
  const noisyPty = path.join(dir, 'noisy-pty');
  fs.writeFileSync(
    noisyPty,
    `#!${process.execPath}\nfor (let i = 0; i < 350; i++) process.stdout.write('step-' + i + '\\n');\nprocess.stdout.write('FINAL_MARKER_OK\\n');\n`,
    { mode: 0o755 },
  );
  const ptyOutcome = await executePtyAdapter({
    task: { id: 't-pty' },
    bot: { engineId: 'custom-cli', customEngine: { binaryPath: noisyPty, args: [] } },
    worktreeInfo: { cwd: repo, isolated: false, port: 0 },
    prompt: 'go',
    overlay: {},
  });
  assert.equal(ptyOutcome.status, 'completed');
  assert.equal(ptyOutcome.summary.includes('FINAL_MARKER_OK'), true);

  // 3. Process-group abort terminates child and detached grandchild cleanly on POSIX.
  if (process.platform !== 'win32') {
    const pidFile = path.join(dir, 'grandchild.pid');
    const sleeper = path.join(dir, 'sleeper-cli');
    fs.writeFileSync(
      sleeper,
      `#!${process.execPath}\n`
        + `const fs = require('node:fs');\n`
        + `const { spawn } = require('node:child_process');\n`
        + `const gc = spawn(${JSON.stringify(process.execPath)}, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n`
        + `fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));\n`
        + `console.log(JSON.stringify({ type: 'text', part: { text: 'started' } }));\n`
        + `setInterval(() => {}, 1000);\n`,
      { mode: 0o755 },
    );
    const ac = new AbortController();
    const runPromise = executeStreamCliAdapter({
      task: { id: 't-abort' },
      bot: { engineId: 'custom-cli', customEngine: { binaryPath: sleeper, args: [] } },
      worktreeInfo: { cwd: repo, isolated: false, port: 0 },
      prompt: 'wait',
      overlay: {},
      signal: ac.signal,
      onTranscriptUpdate: () => {
        if (!ac.signal.aborted) ac.abort();
      },
    });
    const abortOutcome = await runPromise;
    assert.equal(abortOutcome.status, 'stopped');
    const gcPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(gcPid > 0);
    await new Promise((r) => setTimeout(r, 150));
    let gcAlive = false;
    try {
      process.kill(gcPid, 0);
      gcAlive = true;
    } catch {
      gcAlive = false;
    }
    assert.equal(gcAlive, false, 'grandchild process should be terminated with process group');
  }

  // 4. discoverLocalEngines caches custom binaryOverrides instead of rescanning every call.
  clearEngineDiscoveryCache();
  const overrides = { codex: noisyPty };
  const firstScan = await discoverLocalEngines({ binaryOverrides: overrides });
  const tCache0 = Date.now();
  const secondScan = await discoverLocalEngines({ binaryOverrides: overrides });
  assert.strictEqual(secondScan, firstScan);
  assert.ok(Date.now() - tCache0 < 50);
  clearEngineDiscoveryCache();
});

test('antigravity stream-json parsing and codex tool-call deduplication', async (t) => {
  createFixture(t, { withGit: false });
  const { getEngineSpec } = require('../../electron/main/domains/team/engines/catalog.cjs');
  const {
    buildStreamCliInvocation,
    createStreamAccumulator,
  } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');

  // 1. Antigravity CLI stream-json invocation includes --output-format stream-json, default model fallback, and --resume.
  const agyInv = buildStreamCliInvocation(getEngineSpec('antigravity-cli'), {
    bot: { engineModel: '', engineReasoning: 'high', enginePermissionMode: 'workspace_auto' },
    prompt: 'hello',
    sessionId: 'conv-agy-123',
  });
  assert.ok(agyInv.args.includes('--output-format'));
  assert.ok(agyInv.args.includes('stream-json'));
  assert.ok(agyInv.args.includes('--model'));
  assert.ok(agyInv.args.includes('--resume'));
  assert.ok(agyInv.args.includes('conv-agy-123'));
  assert.ok(agyInv.args.includes('--effort'));
  assert.ok(agyInv.args.includes('--mode'));

  // 2. Antigravity stream-json NDJSON frames stream text_delta, capture conversation_id & tokens.
  const agyAcc = createStreamAccumulator('hi');
  agyAcc.ingestLine(JSON.stringify({ event: 'init', conversation_id: 'conv-live-1', init: { model: 'gemini-4-carbon-medium' } }));
  agyAcc.ingestLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '你好，' } }));
  agyAcc.ingestLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '世界！' } }));
  assert.equal(agyAcc.summary(), '你好，世界！');
  agyAcc.ingestLine(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-live-1', status: 'SUCCESS', response: '你好，世界！', usage: { total_tokens: 420 } } }));
  assert.equal(agyAcc.state.sessionId, 'conv-live-1');
  assert.equal(agyAcc.state.tokens, 420);

  // 3. Codex item.started + item.completed deduplicate by id and strip /bin/zsh -lc wrapper.
  const codexAcc = createStreamAccumulator('inspect');
  codexAcc.ingestLine(JSON.stringify({
    type: 'item.started',
    item: { id: 'cmd_1', type: 'command_execution', command: '/bin/zsh -lc "rg foo src"', status: 'in_progress' },
  }));
  assert.equal(codexAcc.state.toolCalls.length, 1);
  assert.equal(codexAcc.state.toolCalls[0].status, 'running');
  assert.equal(codexAcc.state.toolCalls[0].arguments.command, 'rg foo src');
  codexAcc.ingestLine(JSON.stringify({
    type: 'item.completed',
    item: { id: 'cmd_1', type: 'command_execution', command: '/bin/zsh -lc "rg foo src"', status: 'completed', exit_code: 0 },
  }));
  assert.equal(codexAcc.state.toolCalls.length, 1, 'Completed item must update in-place instead of duplicating');
  assert.equal(codexAcc.state.toolCalls[0].status, 'completed');
  codexAcc.ingestLine(JSON.stringify({ type: 'item.completed', item: {
    id: 'cmd_2', type: 'command_execution', command: 'false', exit_code: 1,
  } }));
  codexAcc.ingestLine(JSON.stringify({ type: 'item.completed', item: {
    id: 'mcp_1', type: 'mcp_tool_call', tool: 'inspect', status: 'failed',
  } }));
  const tools = codexAcc.buildTranscript()[1].content;
  assert.equal(tools[0].exitCode, 0);
  assert.ok(tools[0].durationMs >= 0);
  assert.equal(tools[0].observedAt, undefined);
  assert.equal(tools[1].exitCode, 1);
  assert.equal(tools[1].durationMs, undefined);
  assert.equal(tools[2].status, 'failed');

  for (const item of [
    { id: 'edit', type: 'file_change', changes: [{ path: '/private/README.md' }, { path: 'index.ts' }] },
    { id: 'web', type: 'web_search', query: 'usage examples', results: ['PRIVATE'] },
    { id: 'worker', type: 'collab_tool_call', tool: 'spawn_agent', prompt: 'PRIVATE', agents_states: { one: { message: 'PRIVATE' } } },
  ]) {
    codexAcc.ingestLine(JSON.stringify({ type: 'item.started', item }));
    codexAcc.ingestLine(JSON.stringify({ type: 'item.completed', item }));
  }
  const more = codexAcc.buildTranscript()[1].content.slice(3);
  assert.deepEqual(more.map(tool => [tool.name, tool.arguments]), [
    ['file_change', { message: 'README.md 等 2 个文件' }],
    ['web_search', { query: 'usage examples' }],
    ['collab_tool_call', { message: '启动子智能体' }],
  ]);
  assert.doesNotMatch(JSON.stringify(more), /PRIVATE|\/private/);
});

test('parseMacScutilProxy and applyStudioProxyEnv inject OS system proxy for external CLIs while preserving loopback NO_PROXY', () => {
  const { applyStudioProxyEnv, parseMacScutilProxy } = require('../../electron/main/domains/team/engines/discovery.cjs');
  const parsed = parseMacScutilProxy(`
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : localhost
    2 : *.local
    3 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}
`);
  assert.deepEqual(parsed, {
    http: 'http://127.0.0.1:7897',
    https: 'http://127.0.0.1:7897',
    socks: 'socks5://127.0.0.1:7897',
    bypass: '127.0.0.1,localhost,*.local',
  });

  const injected = applyStudioProxyEnv({ PATH: '/usr/bin' }, parsed, { mode: 'system', proxyUrl: '', bypassRules: '' });
  assert.equal(injected.HTTP_PROXY, 'http://127.0.0.1:7897');
  assert.equal(injected.HTTPS_PROXY, 'http://127.0.0.1:7897');
  assert.equal(injected.https_proxy, 'http://127.0.0.1:7897');
  assert.equal(injected.ALL_PROXY, undefined);
  assert.match(injected.NO_PROXY, /127\.0\.0\.1/);
  assert.match(injected.NO_PROXY, /\*\.local/);

  const direct = applyStudioProxyEnv({ HTTP_PROXY: 'http://127.0.0.1:7897' }, parsed, { mode: 'direct', proxyUrl: '', bypassRules: '' });
  assert.equal(direct.HTTP_PROXY, undefined);
});

test('stream CLI preserves chronological thinking -> tool -> thinking step order', () => {
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const acc = createStreamAccumulator('inspect');
  const firstPlan = 'First plan ' + '长段落 '.repeat(17_000) + 'end';
  acc.ingestLine(JSON.stringify({ type: 'reasoning', part: { text: firstPlan } }));
  acc.ingestLine(JSON.stringify({
    type: 'tool_use',
    part: { callID: 't1', tool: 'read', state: { input: { path: 'src/a.ts' }, status: 'completed', output: 'ok' } },
  }));
  acc.ingestLine(JSON.stringify({ type: 'text', part: { text: 'Intermediate progress note' } }));
  acc.ingestLine(JSON.stringify({ type: 'reasoning', part: { text: 'Latest thought after reading' } }));
  acc.ingestLine(JSON.stringify({ type: 'text', part: { text: 'Done.' } }));
  const streamTranscript = acc.buildTranscript();
  const streamBlocks = streamTranscript[1].content;
  assert.deepEqual(
    streamBlocks.map((b) => b.type),
    ['thinking', 'toolCall', 'text', 'thinking', 'text'],
    'Intermediate text and latest thinking must remain strictly chronological',
  );
  assert.equal(streamBlocks[0].thinking, firstPlan);
  assert.equal(streamBlocks[2].text, 'Intermediate progress note');
  assert.equal(streamBlocks[3].thinking, 'Latest thought after reading');
  assert.equal(streamBlocks[4].text, 'Done.');
});

test('Pi Studio adapter keeps earlier tool calls before the final answer text', () => {
  const { assembleFinalTranscriptBlocks } = require('../../electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs');
  const tool = { type: 'toolCall', id: 'bash-1', name: 'bash', arguments: { command: 'pwd' }, status: 'completed', output: '/repo' };
  const toolProgress = new Map([['bash-1', tool]]);

  // Case 1: live transcript.appended captured both turns; settled.answer only holds the final turn.
  const ordered = assembleFinalTranscriptBlocks({
    committedTurns: [
      [{ type: 'thinking', thinking: 'check cwd' }, { type: 'toolCall', id: 'bash-1', name: 'bash', arguments: { command: 'pwd' } }],
      [{ type: 'thinking', thinking: 'path exists' }, { type: 'text', text: 'Final answer.' }],
    ],
    combinedBlocks: [{ type: 'thinking', thinking: 'path exists' }, { type: 'text', text: 'Final answer.' }],
    toolProgress,
  });
  assert.deepEqual(ordered.map((b) => b.type), ['thinking', 'toolCall', 'thinking', 'text']);
  assert.equal(ordered[1].output, '/repo');
  assert.equal(ordered[3].text, 'Final answer.');

  // Case 2: committedTurns empty (e.g. non-watched run); missing toolProgress entries are prepended before the final answer.
  const fallback = assembleFinalTranscriptBlocks({
    committedTurns: [],
    combinedBlocks: [{ type: 'thinking', thinking: 'path exists' }, { type: 'text', text: 'Final answer.' }],
    toolProgress,
  });
  assert.deepEqual(fallback.map((b) => b.type), ['toolCall', 'thinking', 'text']);
  assert.equal(fallback[2].text, 'Final answer.');
});

test('Durable compactions retain their position, never copy failure details and ignore another turn’s task', async () => {
  const { assembleFinalTranscriptBlocks, createCompactionTrace } = require('../../electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs');
  const turns = [[{ type: 'text', text: '检查输入' }]];
  const task = id => ({ conversationId: 5, kind: 'pi.compaction', state: {
    status: 'terminal', outcome: id === 103 ? { status: 'aborted' } : { status: 'completed', result: { entryId: 32 } },
  } });
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const runtime = { context, storage: { task }, harness: { waitForTask: task } };
  const trace = createCompactionTrace(runtime, 5, block => turns.push([block]), () => {});
  await trace.complete({ taskId: 100 });
  trace.start({ taskId: 101, reason: 'threshold' });
  trace.start({ taskId: 101, reason: 'threshold' });
  assert.deepEqual(turns[1], [{ id: 'compaction:0', type: 'compaction', manual: false, status: 'running' }]);
  turns.push([{ type: 'toolCall', id: 'tool-1', name: 'read' }]);
  trace.start({ taskId: 102, reason: 'manual' });
  await trace.complete({ taskId: 102, error: 'sensitive' });
  await trace.complete({ taskId: 101 });
  assert.equal(turns[1][0].status, 'completed');
  const combinedBlocks = [{ type: 'text', text: '最终回答' }];
  turns.push(combinedBlocks);
  trace.start({ taskId: 103, reason: 'overflow' });
  await trace.finish();
  trace.start({ taskId: 104 });
  const blocks = assembleFinalTranscriptBlocks({ committedTurns: turns, combinedBlocks });
  assert.deepEqual(blocks.map(b => b.status || b.text || b.name), ['检查输入', 'completed', 'read', 'failed', 'cancelled', '最终回答']);
  assert.deepEqual(blocks[3], { id: 'compaction:1', type: 'compaction', manual: true, status: 'failed' });
});

test('Claude compact boundary updates the same step and ordinary text never becomes an event', () => {
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const stream = createStreamAccumulator('test', 'claude-code');
  const system = data => stream.ingestLine(JSON.stringify({ type: 'system', ...data }));
  const text = text => stream.ingestLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));
  const blocks = () => stream.buildTranscript()[1].content;
  text('上下文已自动压缩');
  assert.deepEqual(blocks().map(b => b.type), ['text']);
  system({ subtype: 'status', status: 'compacting' });
  system({ subtype: 'status', status: 'compacting' });
  assert.equal(blocks()[1].status, 'running');
  system({ subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 8000 } });
  text('已完成');
  assert.deepEqual(blocks().map(b => b.type), ['text', 'compaction', 'text']);
  assert.deepEqual(blocks()[1], { id: 'compaction:0', type: 'compaction', manual: true, status: 'completed' });
  system({ subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } });
  assert.equal(blocks().at(-1).manual, false);
});

test('Weave surfaces Durable failure details in both string and object form without bearer values', () => {
  const { submissionFailure } = require('../../electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs');
  const fallback = '执行未完成（model_error）';
  const message = 'Provider is not configured: opencode-go';
  assert.equal(submissionFailure(message, fallback), message);
  assert.equal(submissionFailure({ message }, fallback), message);
  assert.equal(submissionFailure(' ', fallback), fallback);
  assert.equal(submissionFailure({}, fallback), fallback);
  assert.doesNotMatch(submissionFailure('Authorization: Bearer fakeTestValue12345678901234567890', fallback), /fakeTestValue/);
});
