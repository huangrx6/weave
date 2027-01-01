import { errorText } from '../../shared/lib/error-text';
import { useEffect, useState, type ReactNode } from 'react';
import { Cable, Coffee, Copy, FileCode2, Globe2, Layers, Leaf, Monitor, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { Select } from '../../shared/ui/Select';
import type { DialogSize } from '../../shared/ui/useModalDialog';
import type { LaunchConfig, Point, StudioRun } from '../../types/dev-studio';
import { canDebug, configError, draftText, fileConfig, isDebugOnly, kinds, preview, resolveTargets, springDefaults } from './studio-model';
import { clearMaven, SpringEntry, SpringOptions } from './SpringLaunch';
import { LaunchPath } from './LaunchPath';
import { LaunchGroup } from './LaunchGroup';
import { PackageLaunch } from './PackageLaunch';
import { packageLaunch, packageScriptPreview } from './package-launch';
import './styles/launch.css';

type ModalProps = {title: string; size?: DialogSize; onClose: () => void; children: ReactNode; actions: ReactNode; busy?: boolean};
export function StudioDialog({title, size, onClose, children, actions, busy}: ModalProps) {
  return <DetailDialog label={title} size={size} className="ds-dialog" onClose={onClose} dismissable={!busy}>
    {close => <>
      <DetailHeader title={title} onClose={close} closeDisabled={busy} />
      <div className="detail-body">{children}</div>
      <footer className="detail-footer"><button className="settings-outline" disabled={busy} onClick={close}>取消</button>{actions}</footer>
    </>}
  </DetailDialog>;
}

export function Preview({cwd, config, all, debug}: {cwd: string; config: LaunchConfig; all: LaunchConfig[]; debug?: boolean}) {
  return <div className="ds-preview">
    <span>本机 · {cwd}</span>
    {resolveTargets(config, all).map(item => {
      const script = packageScriptPreview(item, all);
      return <div key={item.id}>
        <strong>{config.kind === 'group' && debug && (canDebug(item) ? '调试 · ' : '运行 · ')}{item.name}{item.name !== kinds[item.kind] && ' · ' + (item.source || kinds[item.kind])}</strong>
        <pre>{preview(item)}</pre>
        {!!item.env?.length && <p>
          应用环境变量　{item.env.map(line => line.split('=', 1)[0]).join('、')}
        </p>}
        {(item.kind === 'java-jar' || item.kind === 'spring-boot') && item.jasyptSecretName && <p>
          仅应用进程通过 <code>JASYPT_ENCRYPTOR_PASSWORD</code> 接收密钥 <bdi>{item.jasyptSecretName}</bdi>。
        </p>}
        {script && <pre>项目脚本　{script}</pre>}
        {item.kind === 'browser' && <div className="ds-launch-note" data-kind="browser">
          <Globe2 aria-hidden /><div>将在新的隔离窗口中调试页面。请先启动本机开发服务。</div>
        </div>}
        {item.kind === 'electron' && <div className="ds-launch-note" data-kind="electron">
          <Monitor aria-hidden /><div><b>仅启动你信任的项目。</b> 工作台会启动独立的 Electron 应用，使用临时用户数据目录，同时调试主进程和渲染进程。应用仍可访问本机文件。</div>
        </div>}
      </div>;
    })}
    {config.kind === 'group' && <span>按顺序启动。{debug && '调试服务启动后继续下一项，不等待端口监听。'}普通服务设有端口时等待监听。失败时保留已启动的服务。</span>}
  </div>;
}

const modeInfo = {
  node: [FileCode2, '运行或调试脚本'],
  browser: [Globe2, '本机页面 · 仅调试'],
  electron: [Monitor, '主进程和渲染进程 · 仅调试'],
  python: [FileCode2, '运行或调试脚本'],
  java: [Coffee, '运行或调试 main 入口'],
  'spring-boot': [Leaf, '编译模块并运行或调试主类'],
  'java-jar': [Coffee, '运行已打包的可执行 JAR'],
  'java-attach': [Cable, '连接已有进程 · 仅调试'],
  command: [Terminal, '运行 package.json 脚本或自定义命令'],
  group: [Layers, '按顺序启动多个服务'],
} as const;
const modeOptions = (Object.keys(kinds) as Array<keyof typeof kinds>).map(value => {
  const [Icon, description] = modeInfo[value];
  return { value, label: kinds[value], description, icon: <Icon aria-hidden /> };
});

const hints = {
  node: '直接运行 .js / .mjs / .cjs。TypeScript 需要支持原生类型擦除的 Node。调试前端页面请选择「浏览器」。',
  browser: '可从运行日志中的本机地址创建配置。源码根目录相对项目根目录，例如 packages/web。调试转译源码需要开发服务提供 source map。',
  electron: '应用入口可填项目根目录 .、应用目录或主进程文件。默认使用项目内安装的 Electron。',
  python: '使用本机 Python 3。可填写虚拟环境的 Python 解释器路径。',
  java: '适合带 main 的单文件。调试需要完整 JDK。Spring 项目请选择「Spring Boot」。',
  'spring-boot': '运行和调试前自动编译模块及其依赖，无需打包。',
  'java-jar': '启动时自动添加 -jar。使用 Jasypt 时，请在「设置 → 密钥管理」添加密码并选择密钥，或在启动 Weave 前设置环境变量 JASYPT_ENCRYPTOR_PASSWORD。',
  'java-attach': '仅连接本机回环地址上的 JDWP，请确认端口所属服务。停止时仅断开调试，保留原进程。',
  command: '服务端口会写入 PORT 和 SERVER_PORT。命令中请勿填写密码和令牌。',
  group: '按列表顺序启动。调试组合时，脚本命令和 JAR 仍按普通方式运行。',
};

function OptionLines({ label, lines, placeholder, change }: {
  label: string; lines?: string[]; placeholder: string; change: (lines: string[]) => void;
}) {
  return <label className="ds-wide">{label} · 每行一个
    <textarea aria-label={label + ' · 每行一个'} spellCheck={false} autoComplete="off" rows={3} placeholder={placeholder} value={lines?.join('\n') ?? ''}
      onChange={event => change(event.target.value ? event.target.value.split('\n') : [])} />
  </label>;
}

type ConfigureProps = {
  cwd: string; initial: LaunchConfig; all: LaunchConfig[]; active: string; onClose: () => void;
  onSave: (config: LaunchConfig) => Promise<void>; onRemove: (id: string) => Promise<void>;
  onRun: (config: LaunchConfig, debug: boolean) => void; refresh: () => Promise<void>;
};
export function LaunchDialog({cwd, initial, all, active, onSave, onClose, onRemove, onRun, refresh}: ConfigureProps) {
  const [config, set] = useState(initial);
  const [section, showSection] = useState<'main' | 'parameters' | 'build' | 'preview'>('main');
  const [error, report] = useState('');
  const [busy, lock] = useState(false);
  const [deleting, confirm] = useState(false);
  const group = config.kind === 'group';
  const attach = config.kind === 'java-attach';
  const debugOnly = isDebugOnly(config);
  const browser = config.kind === 'browser';
  const electron = config.kind === 'electron';
  const jar = config.kind === 'java-jar';
  const spring = config.kind === 'spring-boot';
  const javaOptions = jar || spring;
  const command = config.kind === 'command';
  const java = javaOptions || config.kind === 'java';
  const python = config.kind === 'python';
  const hasOptions = !group && !attach && !browser;
  const sections = [
    { id: 'main', name: '常规', visible: true },
    { id: 'parameters', name: '参数与环境', visible: hasOptions },
    { id: 'build', name: config.entry.endsWith('pom.xml') ? 'Maven 构建' : config.entry.includes('build.gradle') ? 'Gradle 构建' : '构建设置', visible: spring },
    { id: 'preview', name: '启动预览', visible: true },
  ] as const;
  const [secretNames, setSecretNames] = useState<string[] | null>();
  useEffect(() => {
    if (!javaOptions) return;
    let current = true;
    setSecretNames(undefined);
    window.piApi.listSecrets().then(items => {
      if (current) setSecretNames(items.map(item => item.name));
    }).catch(() => { if (current) setSecretNames(null); });
    return () => { current = false; };
  }, [javaOptions]);
  const unavailable = javaOptions && config.jasyptSecretName && !secretNames?.includes(config.jasyptSecretName);
  const exists = all.some(item => item.id === config.id);
  const invalid = configError(config, all) || (unavailable && secretNames ? '所选密钥已不存在，请重新选择。' : '');
  const latest = all.find(item => item.id === config.id);
  const missing = !!config.source && !latest;
  const resolved = config.source && latest ? latest : config;
  function patch(changes: Partial<LaunchConfig>) {
    set(prev => ({ ...prev, ...(prev.source ? {id: crypto.randomUUID(), source: undefined, script: undefined, legacyId: undefined} : {}), ...changes }));
    report('');
    confirm(false);
  }
  function choose(value: LaunchConfig) {
    set(value);
    showSection('main');
    report('');
    confirm(false);
  }
  function changeMode(value: string) {
    const kind = value as LaunchConfig['kind'];
    if (kind === config.kind) return;
    const app = kind === 'browser' || kind === 'electron';
    const springTarget = kind === 'spring-boot' ? springDefaults(config, all, active) : undefined;
    const defaultName = !config.name.trim() || config.source || config.name === kinds[config.kind]
      || (!exists && config.entry === active && config.name === active.split('/').pop());
    patch({
      kind, args: [], vmArgs: undefined, jasyptSecretName: undefined, runtime: undefined,
      buildTool: undefined, profiles: undefined, ...clearMaven, env: undefined, runtimeArgs: undefined,
      buildRoot: springTarget?.buildRoot, mainClass: springTarget?.mainClass,
      members: undefined, port: kind === 'java-attach' ? 5005 : undefined, packagePort: undefined,
      name: defaultName ? (kind === 'command' ? '' : springTarget?.name ?? kinds[kind]) : config.name,
      dir: springTarget?.dir ?? (app || kind === 'java-jar' ? config.dir || '.' : '.'),
      entry: springTarget?.entry ?? (kind === 'electron' ? '.' : kind === fileConfig(active).kind && kind !== 'command' ? active : ''),
    });
  }
  async function perform(fn: () => Promise<void>) {
    lock(true);
    try { await fn(); } catch (err) { report(errorText(err)); } finally { lock(false); }
  }
  return <StudioDialog title="启动配置" size="lg" onClose={onClose} busy={busy} actions={<>
    {!debugOnly && <button className="settings-outline" disabled={busy || !!invalid || missing} onClick={() => onRun(resolved, false)}>仅运行这次</button>}
    {canDebug(config, all) && <button className="settings-outline" disabled={busy || !!invalid || missing} onClick={() => onRun(resolved, true)}>仅调试这次</button>}
    <button className="settings-save" disabled={busy || !!invalid || missing} onClick={() => void perform(() =>
      onSave(config.source ? {...config, id: crypto.randomUUID(), source: undefined, script: undefined, legacyId: undefined} : config))}>
      {config.source ? '另存为本机配置' : '保存配置'}</button>
  </>}>
    <div className="ds-line ds-config-bar">
      <Select label="选择已有配置" value={config.id} placeholder={config.name ? '未保存 · ' + config.name : '新建配置'} options={all.map(item => ({
        value: item.id, label: item.name, description: item.source || kinds[item.kind],
      }))} onChange={id => choose(all.find(item => item.id === id)!)} />
      <button type="button" className="icon-button" title="新建配置" aria-label="新建配置" onClick={() => choose(fileConfig(active))}><Plus /></button>
      <button type="button" className="icon-button" title="复制配置" aria-label="复制配置" onClick={() => { showSection('main'); patch({id: crypto.randomUUID(), name: config.name + ' 副本'}); }}><Copy /></button>
      <button type="button" className="icon-button" title="刷新检测结果" aria-label="刷新检测结果" onClick={() => void perform(refresh)}><RefreshCw /></button>
      {exists && !config.source && <button type="button" className="icon-button is-danger-hover" title="删除配置" aria-label="删除配置" aria-expanded={deleting} onClick={() => confirm(!deleting)}><Trash2 /></button>}
    </div>
    {deleting && <div className="ds-config-delete"><span>删除「{config.name}」的本机配置？</span>
      <button className="dialog-text-action is-danger-hover" disabled={busy} onClick={() => void perform(() => onRemove(config.id))}>确认删除</button></div>}
    <div className="ds-config-sections" role="group" aria-label="配置内容">
      {sections.filter(tab => tab.visible).map(tab => <button type="button" key={tab.id} aria-pressed={section === tab.id}
        onClick={() => showSection(tab.id)}>{tab.name}</button>)}
    </div>
    {section === 'main' && <div className="ds-fields ds-config-fields">
      <label>名称<input className="ds-config-name" value={config.name} placeholder="例如 订单服务" onChange={e => patch({name:e.target.value})} /></label>
      <div>启动方式<Select value={config.kind} label="启动方式" options={modeOptions} onChange={changeMode} /></div>
      {browser && <>
        <label className="ds-wide">本机页面地址
          <input type="url" spellCheck={false} autoComplete="off" value={config.entry}
            onChange={e => patch({entry:e.target.value})} placeholder="http://localhost:5173/" /></label>
        <LaunchPath wide cwd={cwd} kind="workdir" label="源码根目录" value={config.dir}
          onChange={dir => patch({dir})} placeholder="." />
      </>}
      {spring && <SpringEntry cwd={cwd} config={config} all={all} patch={patch} />}
      {command && <PackageLaunch key={config.id} config={config} all={all} patch={patch} />}
      {hasOptions && !spring && !command && <LaunchPath wide cwd={cwd} kind="entry"
        label={electron ? '应用入口 · 相对项目根目录' : jar ? 'JAR 文件 · 相对项目根目录' : '入口文件 · 相对项目根目录'}
        value={config.entry} onChange={entry => patch({entry, jasyptSecretName: undefined})}
        placeholder={electron ? '. 或 apps/desktop/main.cjs' : jar ? 'server/target/app.jar' : 'src/main…'} />}
      {hasOptions && <LaunchPath cwd={cwd} kind="workdir" label="工作目录" value={config.dir}
        onChange={dir => patch({dir, packagePort: undefined})} placeholder="." />}
      {!group && !browser && !electron && <label>{attach ? '本机 JDWP 端口' : '服务端口 · 可选'}<input inputMode="numeric" value={config.port ?? ''}
        onChange={e => {if (/^\d{0,6}$/.test(e.target.value)) patch(e.target.value ? { port: Number(e.target.value) } :
          { port: undefined, packagePort: undefined });}} placeholder="由程序决定" /></label>}
      {command && !!config.port && (config.packagePort || packageLaunch(config, all).selected) &&
        <label className="ds-check ds-wide"><input type="checkbox" checked={!!config.packagePort}
          onChange={e => patch({ packagePort: e.target.checked || undefined })} />
          同时向脚本传入 --port {config.port}</label>}
      {!group && !browser && !command && <LaunchPath cwd={cwd} kind="runtime"
        label={java || attach ? 'Java 可执行文件' : python ? 'Python 解释器' : electron ? 'Electron 可执行文件' : 'Node.js 可执行文件'}
        value={config.runtime} placeholder={electron ? '使用项目内 Electron' : python ? '系统 python3 或虚拟环境路径' : java || attach ? '系统 java' : '系统 node'}
        onChange={runtime => patch({runtime:runtime || undefined})} />}
      {javaOptions && <>
        <div>Jasypt 密钥 · 可选
          <Select label="Jasypt 密钥" value={config.jasyptSecretName ?? ''} options={[
            { value: '', label: '使用系统环境' },
            ...(unavailable && config.jasyptSecretName ? [{ value: config.jasyptSecretName, label: config.jasyptSecretName, disabled: true }] : []),
            ...(secretNames ?? []).map(name => ({ value: name, label: name })),
          ]} onChange={name => patch({ jasyptSecretName: name || undefined })} />
          {secretNames === null && <span role="status">密钥名称读取失败，请重新打开配置。</span>}
        </div>
      </>}
      {group && <LaunchGroup config={config} all={all} patch={patch} />}
      <p className="ds-wide">{command && config.packagePort ? '运行时会同时传入端口参数和环境变量，请勿在脚本中重复设置端口。' : hints[config.kind]}</p>
    </div>}
    {section === 'parameters' && <div className="ds-fields ds-config-fields">
      {java && <OptionLines label="JVM 参数" lines={config.vmArgs} placeholder="-Xmx512m" change={vmArgs => patch({vmArgs})} />}
      {(python || config.kind === 'node') && <OptionLines label={python ? '解释器选项' : 'Node.js 选项'}
        lines={config.runtimeArgs} placeholder={python ? '-Xdev' : '--enable-source-maps'} change={runtimeArgs => patch({runtimeArgs})} />}
      {!command && <OptionLines label="程序参数" lines={config.args} change={args => patch({args})}
        placeholder={jar ? '--spring.profiles.active=test' : spring ? '--spring.servlet.multipart.location=/tmp' : '例如 --verbose'} />}
      <OptionLines label="环境变量" lines={config.env} change={env => patch({env})} placeholder="KEY=value" />
      <p className="ds-wide">仅填写非敏感变量。配置会保存在本机，密码和令牌请使用系统环境{javaOptions && '或 Jasypt 密钥'}。</p>
    </div>}
    {section === 'build' && <div className="ds-fields ds-config-fields"><SpringOptions cwd={cwd} config={config} patch={patch} /></div>}
    {missing ? <p role="alert">已找不到这个入口，请重新选择或新建配置。</p> :
      invalid ? <p role="status" className="ds-launch-error">{invalid}</p> :
      section === 'preview' && <Preview cwd={cwd} config={resolved} all={all} />}
    {error && <p role="alert">{error}</p>}
  </StudioDialog>;
}

export function DraftDialog({point, run, onDraft, onClose}: {point?:Point; run?:StudioRun; onDraft:(text:string)=>void; onClose:()=>void}) {
  const [selected, choose] = useState<number[]>([]);
  const variables = run?.variables?.filter(item => item.value !== '[已隐藏]') || [];
  const text = draftText(point, variables, selected);
  return <StudioDialog title="带回对话" onClose={onClose} actions={<button className="settings-save" onClick={() => onDraft(text)}>放入草稿</button>}>
    <p>仅将下方预览放入输入框，由你检查后发送。请勿勾选敏感数据。</p>
    {variables.map((v,i) => <label key={i} className="dialog-list-row"><input type="checkbox" checked={selected.includes(i)}
      onChange={() => choose(old => old.includes(i) ? old.filter(n => n !== i) : [...old,i])} />
      <span className="dialog-row-title" title={v.name + " = " + v.value}>{v.name} = {v.value}</span>
    </label>)}
    <div className="ds-preview"><pre>{text}</pre></div>
  </StudioDialog>;
}
