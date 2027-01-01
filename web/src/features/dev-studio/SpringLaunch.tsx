import { Select } from '../../shared/ui/Select';
import type { LaunchConfig } from '../../types/dev-studio';
import { isMavenModule, kinds, springModuleDir } from './studio-model';
import { LaunchPath } from './LaunchPath';

type Props = {
  cwd: string;
  config: LaunchConfig;
  patch: (changes: Partial<LaunchConfig>) => void;
};

export const clearMaven = {
  mavenProfiles: undefined, mavenSettings: undefined, mavenRepository: undefined, mavenOffline: undefined,
};

export function SpringEntry({ cwd, config, all, patch }: Props & { all: LaunchConfig[] }) {
  const entries = all.filter(item => item.kind === 'spring-boot' && item.source);
  function select(item: LaunchConfig) {
    const defaultName = config.name === kinds['spring-boot'] || entries.some(entry => entry.name === config.name);
    patch({
      entry: item.entry, mainClass: item.mainClass, dir: item.dir, buildRoot: item.buildRoot,
      name: defaultName ? item.name : config.name,
      ...(isMavenModule(item.entry) === isMavenModule(config.entry) ? {} : { buildTool: undefined, ...clearMaven }),
      jasyptSecretName: item.entry === config.entry && item.mainClass === config.mainClass ? config.jasyptSecretName : undefined,
    });
  }
  function edit(entry: string) {
    if (entry === config.entry) return;
    const matches = entries.filter(item => item.entry === entry);
    if (matches.length === 1) return select(matches[0]);
    const gradle = /build\.gradle(?:\.kts)?$/.test(entry);
    const switched = (gradle && config.buildTool?.startsWith('mvn')) || (isMavenModule(entry) && config.buildTool?.startsWith('gradle'));
    patch({ entry, jasyptSecretName: undefined, ...(gradle ? clearMaven : {}), ...(switched ? { buildTool: undefined } : {}) });
  }
  return <>
    <div className="ds-wide ds-spring-module">
      <LaunchPath cwd={cwd} kind="module" label="模块构建文件" value={config.entry} onChange={edit}
        placeholder="server/pom.xml 或 server/build.gradle" />
      {!!entries.length && <Select label="选择模块入口" value="" placeholder="选择入口" options={entries.map(item => ({
        value: item.id, label: item.mainClass || item.name, description: item.entry,
      }))} onChange={id => select(entries.find(item => item.id === id)!)} />}
    </div>
    <label>主类
      <input placeholder="org.example.Application" spellCheck={false} value={config.mainClass ?? ''}
        title={config.mainClass} onChange={event => patch({ mainClass: event.target.value, jasyptSecretName: undefined })} />
    </label>
    <label>激活的 Profile
      <input placeholder="例如 test,local" spellCheck={false} value={config.profiles ?? ''}
        onChange={event => patch({ profiles: event.target.value || undefined })} />
    </label>
  </>;
}

export function SpringOptions({ cwd, config, patch }: Props) {
  const maven = isMavenModule(config.entry);
  const name = maven ? 'Maven' : 'Gradle';
  const tool = maven ? 'mvn' : 'gradle';
  const wrapper = tool + 'w';
  const custom = config.buildTool != null && config.buildTool !== tool && config.buildTool !== wrapper;
  return <>
    <div>{name} 来源
      <Select label={name + ' 来源'} value={custom ? 'custom' : config.buildTool ?? ''} options={[
        { value: '', label: '自动检测', description: '优先使用项目 Wrapper' },
        { value: wrapper, label: '项目 Wrapper', description: wrapper },
        { value: tool, label: '系统 ' + name, description: tool },
        { value: 'custom', label: '自定义路径' },
      ]} onChange={value => patch({ buildTool: value === 'custom' ? (custom ? config.buildTool : '') : value || undefined })} />
    </div>
    <LaunchPath cwd={cwd} kind="workdir" label="构建根目录" value={config.buildRoot}
      placeholder={springModuleDir(config.entry)} onChange={value => patch({ buildRoot: value || undefined })} />
    {custom && <LaunchPath wide cwd={cwd} kind={maven ? 'mavenHome' : 'runtime'}
      label={maven ? 'Maven 安装目录或可执行文件' : 'Gradle 可执行文件'}
      value={config.buildTool} placeholder={maven ? '/opt/apache-maven' : '/opt/gradle/bin/gradle'}
      onChange={value => patch({ buildTool: value })} />}
    {maven && <>
      <LaunchPath wide cwd={cwd} kind="settings" label="用户设置文件" value={config.mavenSettings}
        placeholder="默认使用 ~/.m2/settings.xml" onChange={value => patch({ mavenSettings: value || undefined })} />
      <LaunchPath wide cwd={cwd} kind="repository" label="本地仓库" value={config.mavenRepository}
        placeholder="跟随 Maven 设置，通常为 ~/.m2/repository" onChange={value => patch({ mavenRepository: value || undefined })} />
      <label>Maven Profile
        <input spellCheck={false} value={config.mavenProfiles ?? ''} placeholder="仅用于构建，例如 dev,local"
          onChange={event => patch({ mavenProfiles: event.target.value || undefined })} />
      </label>
      <label className="ds-check ds-offline"><input type="checkbox" checked={!!config.mavenOffline}
        onChange={event => patch({ mavenOffline: event.target.checked || undefined })} />离线构建</label>
    </>}
    <p className="ds-wide">多模块项目请选聚合工程根目录。{maven && '镜像与私服由 Maven 读取，Weave 仅保存路径。'}</p>
  </>;
}
