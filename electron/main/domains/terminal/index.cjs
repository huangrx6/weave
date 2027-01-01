/**
 * Public domain boundary for Terminal (`electron/main/domains/terminal`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./background-processes.cjs'), ['backgroundProcesses']],
  [() => require('./workspace-scripts.cjs'), ['readWorkspaceScripts']],
  [() => require('./terminal-replay.cjs'), [
    'createTerminalReplay',
  ]],
  [() => require('./terminal-sessions.cjs'), [
    'shellForPlatform',
    'shellArgsForPlatform',
    'resolveRequestedShell',
    'normalizeCustomShellArgs',
    'normalizeCustomEnv',
  ]],
  [() => require('./shell-integration.cjs'), [
    'shellIntegrationSetup',
  ]],
  [() => require('./ipc.cjs'), [
    'createProjectTerminal',
    'closeTerminalForOwner',
    'listRunningLocalTerminals',
  ]],
]);
