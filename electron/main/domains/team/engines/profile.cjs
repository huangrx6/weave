'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { studioDataDirectory, STUDIO_MANAGED_DATA_DIR, managedDataSubdirectory } = require('../../../core/studio-paths.cjs');

// Global CLI settings only. Never enumerate the profile or read credentials.
const profiles = new Map(Object.entries({
  codex: ['.codex', 'config.toml', 'CODEX_HOME'],
  'claude-code': ['.claude', 'settings.json', 'CLAUDE_CONFIG_DIR'],
  'gemini-cli': ['.gemini', 'settings.json'],
  'antigravity-cli': ['.gemini/antigravity-cli', 'settings.json'],
  opencode: ['.config/opencode', 'opencode.json'],
  'qwen-code': ['.qwen', 'settings.json'],
  'kimi-cli': ['.kimi', 'config.toml', 'KIMI_SHARE_DIR'],
  'codebuddy-cli': ['.codebuddy', 'models.json'],
  'cursor-agent': ['.cursor', 'cli-config.json'],
  'kiro-cli': ['.kiro/settings', 'cli.json'],
  'copilot-cli': ['.copilot', 'config.json', 'COPILOT_HOME'],
  'factory-droid': ['.factory', 'settings.json'],
  'pi-cli': ['agent', '', 'PI_CODING_AGENT_DIR'],
  aider: ['', '.aider.conf.yml'],
}));

function legacyPath(file) {
  const legacy = path.resolve(os.homedir(), '.pi');
  return file === legacy || file.startsWith(legacy + path.sep);
}

function profileFor({ id, managed, binaryPath }, env, { installing = false, create = false } = {}) {
  if (!profiles.has(id)) return;
  const [relative, file, variable] = profiles.get(id);
  const pi = id === 'pi-cli';
  const parts = pi ? [STUDIO_MANAGED_DATA_DIR, 'pi-cli'] : [STUDIO_MANAGED_DATA_DIR, 'engines', id, 'profile'];
  const root = studioDataDirectory();
  // Pre-profile managed builds used the user's native settings. Preserve them
  // on update. A retained profile can still be opened after uninstallation.
  const owned = pi || ((managed || (!installing && !binaryPath)) &&
    (installing || !!managedDataSubdirectory(root, parts)));
  if (owned) {
    const home = create ? managedDataSubdirectory(root, parts, { create }) : path.join(root, ...parts);
    const directory = create && relative
      ? managedDataSubdirectory(home, relative.split('/'), { create }) : path.join(home, relative);
    return { managed: true, home, directory, file, variable };
  }
  const home = env.HOME || os.homedir();
  let directory = path.join(home, relative);
  if (variable && env[variable]) directory = env[variable];
  if (id === 'gemini-cli' && env.GEMINI_CLI_HOME) directory = path.join(env.GEMINI_CLI_HOME, relative);
  if (id === 'opencode') {
    if (env.OPENCODE_CONFIG) return nativeProfile(path.dirname(env.OPENCODE_CONFIG), path.basename(env.OPENCODE_CONFIG));
    if (env.XDG_CONFIG_HOME) directory = path.join(env.XDG_CONFIG_HOME, 'opencode');
  }
  if (id === 'kimi-cli' && !env.KIMI_SHARE_DIR && fs.existsSync(path.join(home, '.kimi-code', file))) {
    directory = path.join(home, '.kimi-code');
  }
  return nativeProfile(directory, file);
}

function nativeProfile(directory, file) {
  if (!path.isAbsolute(directory) || legacyPath(path.resolve(directory))) return;
  return { managed: false, directory: path.resolve(directory), file };
}

function cliEnvironment(probe, env, options) {
  const profile = profileFor(probe, env, { ...options, create: true });
  if (!profile?.managed) return env;
  const { home, directory, variable } = profile;
  if (probe.id === 'pi-cli') return { ...env, HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: directory };
  const result = { ...env, HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache') };
  if (variable) result[variable] = directory;
  if (probe.id === 'gemini-cli') result.GEMINI_CLI_HOME = home;
  if (probe.id === 'opencode') {
    delete result.OPENCODE_CONFIG;
    delete result.OPENCODE_CONFIG_DIR;
  }
  return result;
}

module.exports = { profileFor, cliEnvironment, legacyPath };
