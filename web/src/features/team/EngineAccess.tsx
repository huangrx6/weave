import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Ellipsis } from 'lucide-react';
import { ProviderIcon } from '../models/ProviderIcon';
import { TeamEngineIcon } from './TeamEngineBadge';
import { errorText } from '../../shared/lib/error-text';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { Select } from '../../shared/ui/Select';
import type { EngineConnection, TeamEngineInfo } from '../../types/team';
import { SecretPicker } from '../secrets/SecretPicker';
import { studioTerminalTheme } from '../terminal/terminal-themes';
import '@xterm/xterm/css/xterm.css';

export function EngineKeyDialog({ engine, current, onSave, onClose }: {
  engine: TeamEngineInfo;
  current?: EngineConnection | null;
  onSave: (connection: EngineConnection) => Promise<void>;
  onClose: () => void;
}) {
  const keys = engine.setup!.keys;
  const [key, setKey] = useState(current?.key || keys[0]);
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl || '');
  const [secret, setSecret] = useState(current ? `{{secret:${current.secretName}}}` : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reference = /^\{\{secret:([A-Z][A-Z0-9_]{0,63})\}\}$/.exec(secret)?.[1];

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const target = engine.setup?.target;
      if (!target) throw new Error('无法识别程序，请重新扫描后绑定');
      if (baseUrl.trim()) {
        const url = new URL(baseUrl.trim());
        if (url.username || url.password || url.search || url.hash ||
          !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
          throw new Error('服务地址需为 HTTPS 或本机 HTTP 地址，不能携带凭据或查询参数');
        }
      }
      let secretName = reference;
      if (!secretName) {
        if (!secret.trim() || secret.includes('{{') || /[\r\n]/.test(secret)) throw new Error('请输入有效的 API Key');
        const name = 'ENGINE_' + engine.id.toUpperCase().replaceAll('-', '_') + '_' + crypto.randomUUID().slice(0, 8).toUpperCase();
        const saved = await window.piApi.setSecret({ name, value: secret.trim() });
        secretName = saved.name;
        setSecret(`{{secret:${secretName}}}`);
      }
      await onSave({ target, key, secretName, baseUrl: baseUrl.trim() });
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <SettingsDialog title={engine.name + ' · API Key'} action="保存并使用" busy={busy}
    description={engine.setup?.endpoint
      ? '密钥由 Weave 保管，用于本机对话和向指定服务查询模型列表。请确认信任该地址、程序及其工具。'
      : '密钥由 Weave 保管，用于此引擎的本机对话。请确认信任该程序及其工具。'}
    loading={false} onClose={onClose} error={error} onSubmit={() => void save()} unavailable={!secret.trim()}>
    {keys.length > 1 && <div className="settings-field">
      <span>供应商密钥</span>
      <Select label="供应商密钥" value={key} options={keys.map(value => ({ value, label: value }))}
        onChange={value => { setKey(value); setSecret(''); }} />
    </div>}
    <div className="settings-field">
      <label htmlFor="engine-secret">API Key</label>
      <div className="engine-key-input">
        <input id="engine-secret" autoComplete="off" spellCheck={false} placeholder="输入新密钥或选择已有密钥"
          type={reference ? 'text' : 'password'} value={secret} onChange={e => setSecret(e.target.value)} />
        <SecretPicker onPick={setSecret} />
      </div>
    </div>
    {engine.setup?.endpoint && <label className="settings-field">
      <span>服务地址</span>
      <input type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)}
        placeholder="留空使用默认地址" autoComplete="off" spellCheck={false} />
    </label>}
  </SettingsDialog>;
}

export function EngineLogin({ engine, onFinish }: {
  engine: TeamEngineInfo;
  onFinish: (error?: string) => void;
}) {
  const providers = engine.setup?.loginProviders;
  const [provider, choose] = useState<string | undefined>(providers ? undefined : '');
  const title = engine.name + ' 登录';
  return <DetailDialog size="sm" className="engine-login-dialog" label={title} onClose={() => onFinish()}>
    {close => <>
      <DetailHeader title={title} icon={providers && provider !== undefined
        ? <button type="button" className="icon-button" aria-label="返回服务商列表" onClick={() => choose(undefined)}>
            <ChevronLeft aria-hidden />
          </button>
        : <TeamEngineIcon engineId={engine.id} size={20} />}
        context={provider && providers?.[provider]} onClose={close} closeLabel="取消登录" />
      <div className="detail-body engine-login">
        {provider === undefined && providers ? <>
          <p>选择服务商</p>
          <div className="engine-login-options" onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll('button'));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
          }}>
            {Object.entries(providers).map(([id, name]) => (
              <button key={id} className="dialog-list-row" type="button" onClick={() => choose(id)}>
                <ProviderIcon provider={id} name={name} size={22} />
                <span className="dialog-row-title">{name}</span>
                <ChevronRight aria-hidden />
              </button>
            ))}
            <button className="dialog-list-row" type="button" onClick={() => choose('')}>
              <Ellipsis aria-hidden />
              <span className="dialog-row-title">其他服务商</span>
              <ChevronRight aria-hidden />
            </button>
          </div>
        </> : <LoginTerminal engine={engine} provider={provider} onFinish={onFinish} />}
      </div>
    </>}
  </DetailDialog>;
}

function LoginTerminal({ engine, provider, onFinish }: {
  engine: TeamEngineInfo;
  provider?: string;
  onFinish: (error?: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    async function start() {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (!active || !host.current) return;
      const container = host.current;
      const style = getComputedStyle(container);
      const terminal = new Terminal({ rows: 16, scrollback: 0, theme: studioTerminalTheme(),
        lineHeight: 1.3, fontFamily: style.fontFamily, fontSize: parseFloat(style.fontSize) });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container);
      // Keep a stable PTY size for interactive prompts, but omit empty trailing
      // lines from the dialog. Include the cursor even on an empty input line.
      const fitHeight = () => {
        const buffer = terminal.buffer.active;
        let rows = terminal.rows;
        while (rows > Math.max(5, buffer.cursorY + 1)
          && !buffer.getLine(buffer.viewportY + rows - 1)?.translateToString(true)) rows--;
        const height = terminal.element?.offsetHeight;
        if (height) container.style.height = Math.ceil(height * rows / terminal.rows) + 'px';
      };
      terminal.onWriteParsed(fitHeight);
      const appearance = new MutationObserver(() => { terminal.options.theme = studioTerminalTheme(); });
      appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette', 'style'] });
      terminal.attachCustomKeyEventHandler(event => event.key !== 'Escape');
      const fitWidth = () => {
        const cols = fit.proposeDimensions()?.cols;
        if (cols && cols >= 24 && cols !== terminal.cols) terminal.resize(cols, 16);
      };
      fitWidth();
      fitHeight();
      terminal.onResize(({ cols }) => { void window.piApi.teamEngineControl(engine.id, { cols }); });
      const observer = new ResizeObserver(fitWidth);
      observer.observe(container);
      terminal.focus();
      const off = window.piApi.onTeamEngineProgress(event => {
        if (event.id === engine.id && event.data) terminal.write(event.data);
      });
      terminal.onData(input => { void window.piApi.teamEngineControl(engine.id, input); });
      dispose = () => {
        appearance.disconnect();
        observer.disconnect();
        off();
        terminal.dispose();
        void window.piApi.teamEngineControl(engine.id, null);
      };
      await window.piApi.teamEngineSetup(engine.id, 'login', { provider, cols: terminal.cols });
    }
    void start().then(() => { if (active) finish.current(); }, cause => {
      if (active) finish.current(errorText(cause));
    });
    return () => { active = false; dispose?.(); };
  }, [engine.id, provider]);

  return <>
    <div className="engine-login-console"><div ref={host} /></div>
    <p>按提示完成授权。关闭窗口将取消登录，Weave 不保存登录记录。</p>
  </>;
}
