'use strict';

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStudioDatabase } = require('../../../core/studio-db.cjs');
const { discoverSkills, skillReferenceId } = require('../../skills/index.cjs');
const { getEngineSpec } = require('./catalog.cjs');
const { issueTaskMcpBridgeGrant } = require('./team-mcp-bridge.cjs');

/**
 * Worktree-scoped capability overlay for external CLI agents:
 *
 * 1. Skills: projects ONLY the Bot's selected Weave skills into the task's
 *    isolated Worktree (`.agents/skills/<name>` + engine-specific skill dir)
 *    via read-only symlinks/junctions, and registers them in `.git/info/exclude`
 *    so git status / git diff / commits stay 100% clean. Never touches user
 *    global CLI config directories (~/.claude, ~/.codex, ~/.gemini, ~/.pi).
 * 2. MCP: injects selected Weave MCP servers + optional loopback
 *    `pi-studio-team` MCP bridge via per-run temporary config files, CLI flags,
 *    or env vars (`OPENCODE_CONFIG_CONTENT`) — cleaned up
 *    automatically in `finally`.
 */

function sanitizeSegment(raw, fallback = 'item') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

function resolveGitInfoExcludePath(executionCwd) {
  try {
    const raw = execFileSync('git', ['-C', executionCwd, 'rev-parse', '--git-path', 'info/exclude'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return '';
    return path.isAbsolute(raw) ? raw : path.resolve(executionCwd, raw);
  } catch {
    return '';
  }
}

function addGitExcludeBlock(excludePath, markerId, relPaths) {
  if (!excludePath || !relPaths.length) return () => {};
  const unique = [...new Set(relPaths.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')))];
  const startTag = `# >>> pi-studio-team-overlay:${markerId}`;
  const endTag = `# <<< pi-studio-team-overlay:${markerId}`;
  const block = `\n${startTag}\n${unique.join('\n')}\n${endTag}\n`;

  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prev = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    fs.writeFileSync(excludePath, `${prev.replace(/\s*$/, '')}${block}`, 'utf8');
  } catch {
    return () => {};
  }

  return () => {
    try {
      if (!fs.existsSync(excludePath)) return;
      const current = fs.readFileSync(excludePath, 'utf8');
      const escapedStart = startTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedEnd = endTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`\\n?${escapedStart}[\\s\\S]*?${escapedEnd}\\n?`, 'g');
      const cleaned = current.replace(pattern, '\n').replace(/\n{3,}/g, '\n\n');
      fs.writeFileSync(excludePath, cleaned, 'utf8');
    } catch {
      // Best-effort cleanup.
    }
  };
}

function removeEmptyParentDirs(startDir, stopDir) {
  let cur = startDir;
  const resolvedStop = path.resolve(stopDir);
  while (cur && path.resolve(cur) !== resolvedStop && path.resolve(cur).startsWith(resolvedStop + path.sep)) {
    try {
      if (fs.readdirSync(cur).length > 0) break;
      fs.rmdirSync(cur);
      cur = path.dirname(cur);
    } catch {
      break;
    }
  }
}

function selectBotSkills(bot, workspace) {
  if (!bot || bot.capabilityMode !== 'overlay_studio') return [];
  const requested = Array.isArray(bot.skills) ? bot.skills : null;
  if (requested && requested.length === 0) return [];

  let discovered = [];
  try {
    const result = discoverSkills(workspace);
    discovered = Array.isArray(result) ? result : (Array.isArray(result?.skills) ? result.skills : []);
  } catch {
    return [];
  }

  const wantedSet = requested ? new Set(requested) : null;
  const matched = [];
  for (const skill of discovered) {
    const filePath = skill?.path || skill?.filePath || '';
    if (!filePath) continue;
    const refId = typeof skillReferenceId === 'function' ? skillReferenceId(skill) : (skill.id || skill.name);
    if (wantedSet && !wantedSet.has(refId) && !wantedSet.has(skill.name) && !wantedSet.has(filePath)) {
      continue;
    }
    matched.push({
      id: refId,
      name: skill.name || path.basename(path.dirname(filePath)),
      description: skill.description || '',
      filePath,
      dirPath: skill.baseDir || path.dirname(filePath),
    });
  }
  return matched;
}

function selectBotMcpServers(bot) {
  if (!bot || bot.capabilityMode !== 'overlay_studio') return [];
  const requested = Array.isArray(bot.mcpServers) ? bot.mcpServers : null;
  if (requested && requested.length === 0) return [];

  let servers = [];
  try {
    const studio = getStudioDatabase();
    servers = studio.listMcpServers({ includeSecrets: true }) || [];
  } catch {
    return [];
  }

  const wantedSet = requested ? new Set(requested) : null;
  return servers
    .filter((srv) => srv.enabled !== false)
    .filter((srv) => !wantedSet || wantedSet.has(srv.name))
    .map((srv) => ({
      name: srv.name,
      transport: srv.transport || 'stdio',
      command: srv.command || '',
      args: Array.isArray(srv.args) ? srv.args : [],
      cwd: srv.cwd || '',
      url: srv.url || '',
      env: srv.env && typeof srv.env === 'object' ? srv.env : {},
      headers: srv.headers && typeof srv.headers === 'object' ? srv.headers : {},
    }));
}

function toStandardMcpConfigObject(servers) {
  const mcpServers = {};
  for (const srv of servers) {
    if (srv.transport === 'http' && srv.url) {
      mcpServers[srv.name] = {
        type: 'http',
        url: srv.url,
        ...(Object.keys(srv.headers || {}).length ? { headers: srv.headers } : {}),
      };
    } else if (srv.command) {
      mcpServers[srv.name] = {
        command: srv.command,
        args: srv.args || [],
        ...(srv.cwd ? { cwd: srv.cwd } : {}),
        ...(Object.keys(srv.env || {}).length ? { env: srv.env } : {}),
      };
    }
  }
  return { mcpServers };
}

function toOpenCodeMcpConfigObject(servers) {
  const mcp = {};
  for (const srv of servers) {
    if (srv.transport === 'http' && srv.url) {
      mcp[srv.name] = {
        type: 'remote',
        url: srv.url,
        ...(Object.keys(srv.headers || {}).length ? { headers: srv.headers } : {}),
      };
    } else if (srv.command) {
      mcp[srv.name] = {
        type: 'local',
        command: [srv.command, ...(srv.args || [])],
        ...(Object.keys(srv.env || {}).length ? { environment: srv.env } : {}),
      };
    }
  }
  return { mcp };
}

function toCodexOverrideArgs(servers, extraEnv = {}) {
  const args = [];
  for (const srv of servers) {
    if (srv.transport === 'stdio' && srv.command) {
      const safeName = sanitizeSegment(srv.name, 'mcp');
      args.push('-c', `mcp_servers.${safeName}.command=${JSON.stringify(srv.command)}`);
      if (srv.args?.length) {
        args.push('-c', `mcp_servers.${safeName}.args=${JSON.stringify(srv.args)}`);
      }
      for (const [k, v] of Object.entries(srv.env || {})) {
        if (k === 'PI_TEAM_BRIDGE_TOKEN' && srv.name === 'pi-studio-team') {
          // A command line is visible in process listings. Forward the
          // per-turn grant by name so it never becomes an argv value.
          extraEnv[k] = String(v);
          args.push('-c', `mcp_servers.${safeName}.env_vars=${JSON.stringify([k])}`);
          continue;
        }
        args.push('-c', `mcp_servers.${safeName}.env.${k}=${JSON.stringify(String(v))}`);
      }
    }
  }
  return args;
}

function buildSkillPromptBlock(skills) {
  if (!skills.length) return '';
  const lines = [
    '',
    '[本次任务可用的 Weave Skills]',
    '如需使用下列专项技能，可直接读取对应 SKILL.md 指南：',
  ];
  for (const skill of skills) {
    lines.push(`- ${skill.name}${skill.description ? `：${skill.description}` : ''} (${skill.filePath})`);
  }
  return lines.join('\n');
}

/**
 * Prepares isolated Worktree skill symlinks, `.git/info/exclude` entries,
 * per-run temporary MCP config/flags, and loopback `pi-studio-team` MCP bridge.
 */
async function prepareCapabilityOverlay(options) {
  const cleanups = [];
  const cleanup = () => {
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* Continue revoking the other grants. */ }
    }
  };
  try {
    return { ...await buildOverlay(options, cleanups), cleanup };
  } catch (error) {
    // The caller cannot revoke a grant if setup failed before returning it.
    cleanup();
    throw error;
  }
}

async function buildOverlay({
  task,
  answerEventId,
  bot,
  executionCwd,
  isolated = true,
  shared = false,
  onTeamChange,
}, cleanupFns) {
  const spec = getEngineSpec(bot?.engineId);
  if (spec.id === 'pi-studio' || bot?.roleId) {
    return {
      extraArgs: [],
      extraEnv: {},
      skillPromptBlock: '',
      injectedSkills: [],
      injectedMcps: [],
    };
  }

  const runMarker = crypto.randomBytes(6).toString('hex');
  const excludeEntries = [];
  const injectedSkills = [];
  const extraArgs = [];
  const extraEnv = {};

  // A room may run several CLIs in one directory. A symlink or credential
  // file in that directory would be discoverable by every other member.
  const readOnly = task?.fileAccess === 'read-only';
  const canProject = isolated && !shared && !readOnly && executionCwd;
  const canInject = !readOnly && (spec.id === 'opencode'
    || ['flag_mcp_config', 'flag_codex_override'].includes(spec.mcpInjection)
    || (spec.mcpInjection === 'worktree_json' && canProject && spec.worktreeMcpFile
      && !fs.existsSync(path.join(executionCwd, spec.worktreeMcpFile))));

  // 1. Shared rooms keep skill references in the prompt only.
  const skills = selectBotSkills(bot, task.workspace);
  const targetSkillDirs = Array.isArray(spec.skillDirs) && spec.skillDirs.length
    ? spec.skillDirs
    : ['.agents/skills'];

  if (skills.length && canProject && fs.existsSync(executionCwd)) {
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    for (const relDir of targetSkillDirs) {
      const absBase = path.join(executionCwd, relDir);
      fs.mkdirSync(absBase, { recursive: true });
      for (const skill of skills) {
        const folderName = sanitizeSegment(skill.name, 'skill');
        const linkPath = path.join(absBase, folderName);
        if (fs.existsSync(linkPath)) continue; // Never overwrite repo-tracked skills.
        try {
          fs.symlinkSync(skill.dirPath, linkPath, symlinkType);
          const relLink = path.relative(executionCwd, linkPath).replace(/\\/g, '/');
          excludeEntries.push(relLink);
          cleanupFns.push(() => {
            try {
              if (fs.lstatSync(linkPath).isSymbolicLink()) fs.unlinkSync(linkPath);
            } catch {
              // ignore
            }
            removeEmptyParentDirs(path.dirname(linkPath), executionCwd);
          });
          if (!injectedSkills.some((item) => item.id === skill.id)) {
            injectedSkills.push({ id: skill.id, name: skill.name, linkPath: relLink });
          }
        } catch {
          // Prompt fallback still exposes skill.filePath.
        }
      }
    }
  }

  // 2. Collect MCP servers: selected Studio MCPs + optional loopback Team MCP Bridge.
  const mcpList = canInject ? selectBotMcpServers(bot) : [];
  if (canInject && bot?.enableTeamMcp !== false && task?.id) {
    try {
      const grant = await issueTaskMcpBridgeGrant({
        taskId: task.id,
        answerEventId,
        botId: bot.id,
        onChange: onTeamChange,
      });
      cleanupFns.push(() => grant.revoke());
      mcpList.push(grant.stdioServerSpec);
    } catch {
      // Non-fatal if loopback bind is restricted in sandboxed tests.
    }
  }

  const injectedMcps = mcpList.map((m) => m.name);

  if (spec.id === 'opencode' && !readOnly) {
    const ocConfig = {};
    if (mcpList.length > 0) {
      Object.assign(ocConfig, toOpenCodeMcpConfigObject(mcpList));
    }
    if (bot?.enginePermissionMode === 'full_auto') {
      ocConfig.permission = {
        edit: 'allow',
        write: 'allow',
        bash: 'allow',
        read: 'allow',
        glob: 'allow',
        grep: 'allow',
        external_directory: 'allow',
      };
    } else if (bot?.enginePermissionMode === 'workspace_auto') {
      ocConfig.permission = {
        edit: 'allow',
        write: 'allow',
        read: 'allow',
        glob: 'allow',
        grep: 'allow',
      };
    }
    if (Object.keys(ocConfig).length > 0) {
      extraEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify(ocConfig);
    }
  } else if (mcpList.length > 0) {
    if (spec.mcpInjection === 'flag_mcp_config') {
      const tmpPath = path.join(os.tmpdir(), `pi-studio-team-mcp-${runMarker}.json`);
      fs.writeFileSync(tmpPath, JSON.stringify(toStandardMcpConfigObject(mcpList), null, 2), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      extraArgs.push('--mcp-config', tmpPath);
      cleanupFns.push(() => {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
      });
    } else if (spec.mcpInjection === 'flag_codex_override') {
      extraArgs.push(...toCodexOverrideArgs(mcpList, extraEnv));
    } else if (spec.mcpInjection === 'worktree_json' && spec.worktreeMcpFile && canProject) {
      const targetFile = path.join(executionCwd, spec.worktreeMcpFile);
      if (!fs.existsSync(targetFile)) {
        fs.mkdirSync(path.dirname(targetFile), { recursive: true });
        fs.writeFileSync(targetFile, JSON.stringify(toStandardMcpConfigObject(mcpList), null, 2), {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
        excludeEntries.push(spec.worktreeMcpFile);
        cleanupFns.push(() => {
          try {
            fs.rmSync(targetFile, { force: true });
          } catch {
            // ignore
          }
          removeEmptyParentDirs(path.dirname(targetFile), executionCwd);
        });
      }
    }
  }

  // 3. Register all Worktree-projected paths in git's private info/exclude so git diff stays spotless.
  if (excludeEntries.length > 0 && executionCwd) {
    const excludePath = resolveGitInfoExcludePath(executionCwd);
    const removeExclude = addGitExcludeBlock(excludePath, runMarker, excludeEntries);
    cleanupFns.push(removeExclude);
  }

  return {
    extraArgs,
    extraEnv,
    skillPromptBlock: buildSkillPromptBlock(skills),
    injectedSkills,
    injectedMcps,
  };
}

module.exports = {
  addGitExcludeBlock,
  buildSkillPromptBlock,
  prepareCapabilityOverlay,
  resolveGitInfoExcludePath,
  toCodexOverrideArgs,
  toOpenCodeMcpConfigObject,
  toStandardMcpConfigObject,
};
