import type { LaunchConfig } from '../../types/dev-studio';

export const packageManagers = ['npm', 'pnpm', 'yarn', 'bun'] as const;
type Manager = typeof packageManagers[number];
type Script = { name: string; manager: Manager; dir: string; detail?: string };

// Recognise only the exact commands produced by discovery. A shell command
// with extra arguments, quoting or operators stays editable as written.
function parse(config: LaunchConfig) {
  if (config.kind !== 'command') return;
  const match = /^(?:(npm|pnpm|yarn|bun) run |yarn )([A-Za-z0-9_][A-Za-z0-9_.:-]*)$/.exec(config.entry);
  if (match) return { manager: (match[1] || 'yarn') as Manager, name: match[2] };
}

export function packageLaunch(config: LaunchConfig, all: LaunchConfig[]) {
  const packages = new Map<string, Script[]>();
  for (const item of all) {
    if (item.source !== 'package.json') continue;
    const script = parse(item);
    if (!script) continue;
    const scripts = packages.get(item.dir) ?? [];
    scripts.push({ ...script, dir: item.dir, detail: item.script });
    packages.set(item.dir, scripts);
  }
  const command = parse(config);
  const scripts = packages.get(config.dir) ?? [];
  const selected = scripts.find(script => script.name === command?.name);
  return { packages, scripts, selected, manager: command?.manager };
}

export function packageScriptPreview(config: LaunchConfig, all: LaunchConfig[]) {
  if (config.kind === 'command') return packageLaunch(config, all).selected?.detail;
}

export function preferredScript(scripts: Script[], previous?: string) {
  for (const name of [previous, 'dev', 'start', 'serve']) {
    const script = scripts.find(item => item.name === name);
    if (script) return script;
  }
  return scripts[0];
}

function commandName(dir: string, entry: string) {
  return dir === '.' ? entry : dir + ' · ' + entry;
}

export function packagePatch(config: LaunchConfig, script: Script, manager = script.manager) {
  const { dir, name } = script;
  // Never interpolate the package path or script body into the Shell command.
  const entry = manager + ' run ' + name;
  const autoName = config.source || !config.name.trim() || config.name === commandName(config.dir, config.entry);
  return { dir, entry, name: autoName ? commandName(dir, entry) : config.name };
}
