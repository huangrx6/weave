const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');

// Only user-selected paths cross IPC. Maven reads its settings itself.
const fields = {
  module: { title: '选择模块构建文件', project: true, extensions: ['xml', 'gradle', 'kts'] },
  entry: { title: '选择项目入口文件', project: true },
  workdir: { title: '选择项目目录', project: true, directory: true },
  runtime: { title: '选择可执行文件' },
  mavenHome: { title: '选择 Maven 安装目录', directory: true },
  settings: { title: '选择 Maven 设置文件', extensions: ['xml'] },
  repository: { title: '选择 Maven 本地仓库', directory: true },
};

function field(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(fields, kind)) throw new Error('不支持的启动路径类型');
  return fields[kind];
}

function pickerOptions(cwd, kind) {
  const { title, project, directory, extensions } = field(kind);
  return {
    title,
    properties: [directory ? 'openDirectory' : 'openFile', 'showHiddenFiles'],
    ...(extensions && { filters: [{ name: title, extensions }] }),
    ...(project ? { defaultPath: cwd } : kind === 'settings' || kind === 'repository'
      ? { defaultPath: path.join(os.homedir(), '.m2') } : {}),
  };
}

function launchPath(cwd, kind, file) {
  const { project, directory } = field(kind);
  const excluded = name => name.split(path.sep).includes('.pi');
  if (!path.isAbsolute(file) || excluded(file) || excluded(fs.realpathSync(file))) throw new Error('请选择其他路径');
  assertNotProtected(fs.realpathSync(file), { projectRoot: cwd });
  const stat = fs.statSync(file);
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error('选择的路径类型不正确');
  if (kind === 'settings' && !/\.xml$/i.test(file)) throw new Error('请选择 XML 文件');
  if (kind === 'module' && !/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(path.basename(file))) {
    throw new Error('请选择 pom.xml、build.gradle 或 build.gradle.kts');
  }
  if (!project) return file;
  try {
    return path.relative(fs.realpathSync(cwd), workspaceFile(cwd, file)).split(path.sep).join('/') || '.';
  } catch { throw new Error('请选择当前项目中的文件或目录'); }
}

module.exports = { pickerOptions, launchPath };
