// Standalone component regression. No desktop instance, real CLI, IPC or stored credentials.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { TeamEnginesSettings } from '../../../web/src/features/team/TeamEnginesSettings';

const directory = '/Users/example/.weave/data/engines/claude-code';
const config = { managed: true, directory: directory + '/profile/.claude', file: 'settings.json', available: true };
const choices = [
  { mode: 'managed', directory, config, token: 'first' },
  { mode: 'system', directory: '/Users/example/.nvm/versions/node/v24.16.0/lib/node_modules/@anthropic-ai/claude-code',
    config: { managed: false, directory: '/Users/example/.claude' }, token: 'second' },
];
const setup = { choices, packageName: '@anthropic-ai/claude-code', target: 'managed', install: 'npm', login: true, keys: ['ANTHROPIC_API_KEY'], endpoint: true };
const engine = { id: 'claude-code', name: 'Claude Code', setup, available: false, authStatus: 'unconfigured', version: '2.1.0' };
const openCode = { id: 'opencode', name: 'OpenCode', protocol: 'pty', version: '1.19.6', available: true, authStatus: 'unknown',
  binaryPath: '/Users/example/.nvm/versions/node/v24.16.0/bin/opencode',
  setup: { ...setup, directory: '/Users/example/.nvm/versions/node/v24.16.0/lib/node_modules/opencode-ai',
    config: { directory: '/Users/example/.config/opencode', available: true, managed: false, file: 'opencode.json' }, target: 'global', removal: { source: 'npm', token: 'global' }, loginProviders: {
    opencode: 'OpenCode Zen', openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google',
    'github-copilot': 'GitHub Copilot', openrouter: 'OpenRouter', deepseek: 'DeepSeek',
  } } };
const listeners = new Set<(event: object) => void>();
const settings = { engines: {}, defaultEngineId: '' };
const calls: string[] = [];
let cancel: (() => void) | undefined;
let first = true;
Object.assign(window, { calls, piApi: {
  platform: 'darwin',
  teamEngines: async () => [{ id: 'pi-studio', name: 'Weave 内置', available: true }, { ...openCode },
    { ...engine, managed: engine.available, protocol: 'stream-json',
      binaryPath: engine.available ? directory + '/install-xyz123/node_modules/.bin/claude' : '',
      setup: { ...setup, directory: engine.available ? directory + '/install-xyz123' : undefined, config, removal: engine.available ? { source: 'Weave', token: 'managed' } : undefined }, authStatus: settings.engines[engine.id]?.connection ? 'configured' : engine.authStatus }],
  teamSettings: async () => settings,
  teamEngineModels: async () => [],
  teamSaveSettings: async patch => Object.assign(settings, patch),
  setSecret: async ({ name, value }) => {
    if (value !== 'test-entry') throw new Error('Unexpected test input');
    calls.push('setSecret');
    return { name };
  },
  listSecrets: async () => [{ name: 'FIXTURE_KEY' }],
  onTeamEngineProgress: listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  teamEngineControl: async (_id, data) => { if (data === null) cancel?.(); },
  teamEngineOpenDirectory: async (id, kind) => { calls.push(id + ':' + kind); },
  teamEngineSetup: async (id, action, options) => {
    if (action === 'install' && !choices.some(c => c.token === options?.token && c.mode === options?.mode)) throw new Error('Unconfirmed');
    if (action === 'update') {
      calls.push(action + ':' + options?.token);
      return;
    }
    if (action === 'remove') {
      if (options?.token !== (id === 'opencode' ? 'global' : 'managed')) throw new Error('Wrong target');
      calls.push(action);
      if (id === 'opencode') openCode.available = false;
      else engine.available = false;
      return;
    }
    if (id === 'opencode') {
      calls.push('provider:' + options?.provider);
      listeners.forEach(fn => fn({ id, data: 'Select login method\r\n\r\n  ● Sign in with browser\r\n  ○ API Key' }));
      return new Promise((_, reject) => { cancel = () => reject(new Error('操作已取消')); });
    }
    calls.push(options?.mode === 'system' ? 'install:system' : action);
    if (action === 'login' || first) {
      first = false;
      return new Promise((_, reject) => { cancel = () => reject(new Error('操作已取消')); });
    }
    engine.available = true;
  },
} });
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider>
  <div className="settings-preference-page" style={{ maxWidth: 860, margin: 'auto' }}><TeamEnginesSettings embedded /></div>
</ToastProvider></StrictMode>);
