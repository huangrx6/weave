'use strict';

const { createHash } = require('node:crypto');
const { profileFor, legacyPath } = require('./profile.cjs');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { studioDataDirectory, STUDIO_MANAGED_DATA_DIR, managedDataSubdirectory } = require('../../../core/studio-paths.cjs');

// Private commands. The renderer can request an engine ID, never a package, argv or URL.
const providers = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY'];
const recipes = new Map(Object.entries({
  'claude-code': { cask: 'claude-code', npm: '@anthropic-ai/claude-code', login: ['auth', 'login'], status: ['auth', 'status'],
    keys: ['ANTHROPIC_API_KEY'], endpoint: 'ANTHROPIC_BASE_URL' },
  codex: { cask: 'codex', npm: '@openai/codex', login: ['login'], status: ['login', 'status'], keys: ['CODEX_API_KEY'], endpoint: 'OPENAI_BASE_URL' },
  'gemini-cli': { npm: '@google/gemini-cli', keys: ['GEMINI_API_KEY'], endpoint: 'GOOGLE_GEMINI_BASE_URL' },
  'antigravity-cli': { brew: 'antigravity-cli', login: ['login'], status: ['login', '--status'] },
  opencode: { npm: 'opencode-ai', loginProviders: {
    opencode: 'OpenCode Zen', openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google',
    'github-copilot': 'GitHub Copilot', openrouter: 'OpenRouter', deepseek: 'DeepSeek',
  }, login: ['auth', 'login'], keys: [...providers, 'OPENCODE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'] },
  'qwen-code': { npm: '@qwen-code/qwen-code', keys: ['OPENAI_API_KEY'], endpoint: 'OPENAI_BASE_URL' },
  'kimi-cli': { uv: 'kimi-cli', login: ['login'], keys: ['KIMI_API_KEY'], endpoint: 'KIMI_BASE_URL' },
  'codebuddy-cli': { npm: '@tencent-ai/codebuddy-code', keys: ['CODEBUDDY_API_KEY'] },
  'cursor-agent': { brew: 'cursor-cli', login: ['login'], keys: ['CURSOR_API_KEY'] },
  'kiro-cli': { brew: 'kiro-cli', login: ['login'] },
  'copilot-cli': { npm: '@github/copilot', login: ['login'], keys: ['COPILOT_GITHUB_TOKEN'] },
  'factory-droid': { npm: '@factory/cli', keys: ['FACTORY_API_KEY'] },
  'pi-cli': { npm: '@earendil-works/pi-coding-agent', keys: providers },
  aider: { uv: 'aider-chat', keys: providers },
}));

function installationDirectory(id, create = false) {
  if (!recipes.has(id)) throw new Error('不支持此引擎');
  return managedDataSubdirectory(studioDataDirectory(), [STUDIO_MANAGED_DATA_DIR, 'engines', id], { create });
}

function entryPoint(spec, folder) {
  return path.join(folder, recipes.get(spec.id).npm ? 'node_modules/.bin' : 'bin', spec.binaries[0]);
}

function managedInstallation(spec) {
  const recipe = recipes.get(spec.id);
  if (!recipe || recipe.brew) return null;
  const root = installationDirectory(spec.id);
  if (!root) return null;
  const marker = path.join(root, 'current');
  if (!fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return null;
  const version = fs.readFileSync(marker, 'utf8');
  if (!/^install-[a-zA-Z0-9]{6}$/.test(version)) return null;
  const folder = managedDataSubdirectory(root, [version]);
  return folder ? { folder, marker, binary: entryPoint(spec, folder) } : null;
}

// A managed update keeps the same source. A new system binary (including
// a changed symlink destination) requires an explicit key binding.
function connectionTarget(probe) {
  if (!probe?.binaryPath) return '';
  try {
    const real = fs.realpathSync(probe.binaryPath);
    if (probe.managed) {
      const folder = managedInstallation(probe)?.folder;
      return folder && real.startsWith(folder + path.sep) ? 'managed' : '';
    }
    return createHash('sha256').update(real).digest('hex');
  } catch {
    return '';
  }
}

// Some Homebrew casks install a small command wrapper instead of a symlink.
// Only recognize the known wrapper with a matching installed cask and target.
function agyWrapper(binary, folder) {
  const stat = fs.lstatSync(binary);
  if (!stat.isFile() || stat.size > 8192 || !fs.statSync(path.join(folder, '.metadata')).isDirectory()) return false;
  const script = fs.readFileSync(binary, 'utf8');
  if (!script.startsWith('#!') || !script.includes('AGY_CLI_DISABLE_AUTO_UPDATE')) return false;
  return fs.readdirSync(folder).some(version => {
    if (!/^[0-9][a-zA-Z0-9.,_-]*$/.test(version)) return false;
    const target = path.join(folder, version, 'antigravity');
    return script.includes(target) && fs.realpathSync(target) === target && fs.statSync(target).isFile();
  });
}

// Resolve ownership from the selected executable, never from the suggested
// installation command. Keep paths and package manager arguments server-side.
function removalPlan(probe, manager) {
  const recipe = recipes.get(probe.id);
  if (!recipe) return null;
  const binary = probe.binaryPath;
  try {
    let plan;
    if (probe.managed) {
      const current = managedInstallation(probe);
      if (!current || (binary && binary !== current.binary)) return null;
      plan = { source: 'Weave', ...current };
    } else {
      if (!binary || !path.isAbsolute(binary)) return null;
      const link = fs.lstatSync(binary).isSymbolicLink();
      if (!link && probe.id !== 'antigravity-cli') return null;
      const bin = fs.realpathSync(path.dirname(binary));
      const prefix = path.dirname(bin);
      const real = fs.realpathSync(binary);
      const name = path.basename(binary);
      if (!probe.binaries.includes(name)) return null;
      if (recipe.npm && path.basename(bin) === 'bin') {
        const pkg = path.join(prefix, 'lib/node_modules', recipe.npm);
        if (real.startsWith(pkg + path.sep)) {
          const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
          const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[name];
          if (manifest.name !== recipe.npm || !entry || path.resolve(pkg, entry) !== real) return null;
          plan = { source: 'npm', folder: pkg, program: path.join(bin, 'npm'),
            args: ['uninstall', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', recipe.npm] };
        }
      }
      const cask = recipe.brew || recipe.cask;
      if (cask && path.basename(bin) === 'bin') {
        const folder = path.join(prefix, 'Caskroom', cask);
        if ((link && real.startsWith(folder + path.sep)) || (probe.id === 'antigravity-cli' && agyWrapper(binary, folder))) {
          plan = { source: 'Homebrew', folder, cask, program: path.join(bin, 'brew'), args: ['uninstall', '--cask', cask] };
        }
      }
      if (recipe.uv && real.endsWith('/' + recipe.uv + '/bin/' + name)) {
        const toolDir = path.dirname(path.dirname(real));
        const uv = [path.join(bin, 'uv'), manager, '/opt/homebrew/bin/uv', '/usr/local/bin/uv', '/usr/bin/uv'].find(file => file && fs.existsSync(file));
        if (uv && fs.statSync(path.join(toolDir, 'uv-receipt.toml')).isFile()) {
          plan = { source: 'uv', folder: toolDir, program: uv, args: ['tool', 'uninstall', recipe.uv],
            toolDir: path.dirname(toolDir), bin };
        }
      }
      if (!plan) return null;
      fs.accessSync(plan.program, fs.constants.X_OK);
      plan.binary = binary;
      plan.real = real;
      const stat = fs.statSync(real);
      plan.signature = [stat.ino, stat.mtimeMs, stat.size];
    }
    // A changed PATH or a concurrent managed update invalidates confirmation.
    return { ...plan, token: planToken(plan) };
  } catch {
    return null;
  }
}

function planToken(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

function directoryAvailable(dir) {
  if (!dir || !path.isAbsolute(dir) || legacyPath(path.resolve(dir))) return false;
  try {
    return !legacyPath(fs.realpathSync(dir)) && fs.statSync(dir).isDirectory();
  } catch { return false; }
}

function configLocation(profile) {
  if (!profile) return;
  const { directory, managed, file } = profile;
  return { directory, managed, file, available: directoryAvailable(directory) };
}

// Pin the destination, including NVM's active prefix, before showing the dialog.
// No filesystem writes occur until the same plan is confirmed.
function installationChoices(spec, env, program) {
  if (!program || !path.isAbsolute(program) || process.platform === 'win32') return [];
  const { npm, uv, brew } = recipes.get(spec.id);
  const choices = [];
  function add(mode, directory) {
    const config = configLocation(profileFor({ id: spec.id, managed: mode === 'managed' }, env, { installing: true }));
    const choice = { mode, directory, config };
    choices.push({ ...choice, token: planToken([spec.id, program, npm || uv || brew, mode, directory, config?.directory]) });
  }
  if (!brew) add('managed', path.join(studioDataDirectory(), STUDIO_MANAGED_DATA_DIR, 'engines', spec.id));
  const bin = fs.realpathSync(path.dirname(program));
  const prefix = path.dirname(bin);
  if (uv) {
    add('system', path.join(env.HOME || os.homedir(), '.local/share/uv/tools', uv));
  } else if (path.basename(bin) === 'bin' && (!brew || process.platform === 'darwin')) {
    add('system', brew ? path.join(prefix, 'Caskroom', brew) : path.join(prefix, 'lib/node_modules', npm));
  }
  return choices;
}

function installer(recipe) {
  if (recipe.brew) return process.platform === 'darwin' ? 'Homebrew' : '';
  return process.platform === 'win32' ? '' : recipe.npm ? 'npm' : 'uv';
}

function setupOptions(spec, preference, env = process.env, resolve) {
  const recipe = recipes.get(spec.id);
  if (!recipe) return undefined;
  const install = installer(recipe);
  const program = install && resolve?.(recipe.brew ? 'brew' : install, { env });
  const plan = !preference?.binaryOverride && removalPlan(spec, program);
  const removal = plan ? { source: plan.source, token: plan.token } : undefined;
  const directory = plan?.folder || (spec.binaryPath && path.dirname(spec.binaryPath));
  const config = configLocation(profileFor(spec, env));
  const choices = !spec.available && !preference?.binaryOverride ? installationChoices(spec, env, program) : [];
  return { install, packageName: recipe.npm || recipe.uv || recipe.brew, removal, config, choices, directory: directoryAvailable(directory) ? directory : undefined,
    loginProviders: recipe.loginProviders, target: connectionTarget(spec), login: !!recipe.login, keys: recipe.keys || [], endpoint: !!recipe.endpoint };
}

function normalizeConnection(id, input) {
  if (!input) return null;
  const recipe = recipes.get(id);
  if (!recipe?.keys?.includes(input.key) || typeof input.secretName !== 'string'
    || !/^[A-Z][A-Z0-9_]{0,63}$/.test(input.secretName)) throw new Error('请选择有效的引擎密钥');
  if (typeof input.target !== 'string' || !/^(managed|[a-f0-9]{64})$/.test(input.target)) {
    throw new Error('无法识别引擎程序，请重新扫描后绑定');
  }
  const baseUrl = String(input.baseUrl || '').trim();
  if (baseUrl) {
    const url = URL.parse(baseUrl);
    if (!recipe.endpoint || !url || url.username || url.password || url.search || url.hash
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
      throw new Error('服务地址需为 HTTPS 或本机 HTTP 地址，不能携带凭据或查询参数');
    }
  }
  return { target: input.target, key: input.key, secretName: input.secretName, baseUrl };
}

module.exports = { recipes, installer, installationChoices, removalPlan, installationDirectory, entryPoint, managedInstallation, setupOptions, connectionTarget, normalizeConnection };
