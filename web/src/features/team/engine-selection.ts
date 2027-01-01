import type { TeamBot, TeamEngineInfo, TeamEngineLaunchMode, TeamExecutionHost, TeamSettings } from '../../types/team';

export const ENGINE_PROTOCOL_LABEL: Record<TeamEngineInfo['protocol'], string> = {
  durable: 'Weave 内置',
  'stream-json': 'CLI 事件流',
  pty: 'CLI 终端',
};

export const managedCliEngines = ['codex', 'gemini-cli', 'antigravity-cli', 'claude-code'];

export function usesManagedCli(engineId?: string, custom?: TeamBot['customEngine']) {
  return managedCliEngines.includes(engineId || '') && !custom?.binaryPath && !custom?.args?.length
    && !Object.keys(custom?.env || {}).length;
}

export function isCliRole(target?: { botPresetId?: string; engineId?: string; executionHostId?: string }, bot?: TeamBot) {
  return Boolean(target?.botPresetId && target.engineId && target.engineId !== 'pi-studio'
    && ((target.executionHostId && target.executionHostId !== 'local') || !usesManagedCli(target.engineId, bot?.engineId === target.engineId ? bot.customEngine : undefined)));
}

export function supportsPlanning(engineId: string) {
  // Only engines that enforce a read-only planning turn can act as a lead.
  return engineId === 'codex' || engineId === 'claude-code' || engineId === 'pi-studio';
}

export function readyTeamEngines(engines: TeamEngineInfo[], settings?: TeamSettings | null) {
  return engines.filter(engine => engine.available && engine.authStatus !== 'unconfigured' && engine.group !== 'custom'
    && (engine.id === 'pi-studio' || settings?.engines?.[engine.id]?.enabled !== false));
}

export function remoteEngineIssue(engine: TeamEngineInfo | null | undefined, mode: TeamEngineLaunchMode = 'chat') {
  if (!engine) return '执行引擎不可用，请重新选择。';
  if (engine.id === 'pi-studio') return '内置 Weave 仅支持在本机运行。';
  if (mode === 'terminal') return '终端模式仅支持在本机运行。';
  if (!engine.locationSupport?.includes('remote_ssh') || engine.supportsChat === false ||
    (engine.protocol && engine.protocol !== 'stream-json')) {
    return '此引擎不支持远程对话，请选择支持远程执行的流式 CLI。';
  }
  return '';
}

export function remoteHostIssue(host?: TeamExecutionHost) {
  if (!host || host.kind !== 'remote_ssh') return '原主机已不存在，请重新选择执行位置。';
  if (host.status === 'fingerprint_mismatch') return '主机指纹不符，请先核对主机。';
  if (!host.defaultWorkdir?.startsWith('/') || /[\x00-\x1f\x7f]/u.test(host.defaultWorkdir)) {
    return '执行目录不明确，请将主机默认工作目录设为绝对路径。';
  }
  if (!host.trusted) return '请先在远程主机设置中测试连接并确认指纹。';
  return '';
}

export function executionHostOptions(hosts: TeamExecutionHost[], selected: string, remoteIssue: string) {
  const remote = hosts.filter(host => host.kind === 'remote_ssh');
  return [
    { value: 'local', label: '本地电脑（本机）' },
    ...remote.map(host => ({
      value: host.id, label: '远程 · ' + host.name, disabled: !!remoteIssue,
      description: remoteIssue || remoteHostIssue(host) || host.defaultWorkdir,
    })),
    ...(selected !== 'local' && !remote.some(host => host.id === selected)
      ? [{ value: selected, label: '远程 · 主机缺失', disabled: true }] : []),
  ];
}

export function canSelectBot(bot: TeamBot, engines: TeamEngineInfo[], settings?: TeamSettings | null) {
  const id = bot.engineId || 'pi-studio';
  const remote = !!bot.executionHostId && bot.executionHostId !== 'local';
  if (id === 'pi-studio') return !remote;
  if (settings?.engines?.[id]?.enabled === false) return false;
  const engine = engines.find(item => item.id === id);
  if (!engine) return false;
  if (engine.group === 'custom' && !bot.customEngine?.binaryPath?.trim()) return false;
  if (remote) return !remoteEngineIssue(engine, bot.engineLaunchMode);
  return engine.group === 'custom' || (engine.available && engine.authStatus !== 'unconfigured');
}

// Callers pass the filtered, local engine list. Never execute a replacement
// when an explicitly chosen engine has disappeared or been disabled.
export function preferredEngineId(ready: TeamEngineInfo[], configured = '', planning = false) {
  const choices = planning ? ready.filter(engine => supportsPlanning(engine.id)) : ready;
  if (configured) return choices.some(engine => engine.id === configured) ? configured : '';
  return choices.find(engine => engine.id !== 'pi-studio')?.id || choices[0]?.id || '';
}
