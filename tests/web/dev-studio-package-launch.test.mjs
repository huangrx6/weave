import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  packageLaunch, packageManagers, packagePatch, packageScriptPreview, preferredScript,
} from '../../web/src/features/dev-studio/package-launch.ts';

const blank = { id: 'new', kind: 'command', name: '', entry: '', dir: '.', args: [] };
const web = 'apps/web portal';
const configs = [
  { ...blank, source: 'package.json', entry: 'pnpm run dev', script: 'vite' },
  { ...blank, source: 'package.json', dir: web, entry: 'yarn build', script: 'tsc' },
  { ...blank, source: 'package.json', dir: web, entry: 'yarn dev', script: 'vite --host localhost' },
  { ...blank, source: 'package.json', dir: web, entry: 'yarn dev:mock', script: 'vite --mode mock' },
  { ...blank, source: 'package.json', dir: 'api', entry: 'bun run start', script: 'bun main.ts' },
  { ...blank, source: 'package.json', kind: 'electron', entry: '.' },
  { ...blank, source: 'Makefile', entry: 'make dev' },
  { ...blank, entry: 'npm run dev' },
];

test('按 package.json 分组，同名脚本使用各自目录，切换时保留自定义配置名', () => {
  const { packages } = packageLaunch(blank, configs);
  assert.deepEqual([...packages.keys()], ['.', web, 'api']);
  const scripts = packages.get(web);
  const draft = packagePatch(blank, preferredScript(scripts));
  assert.deepEqual(draft, { name: web + ' · yarn run dev', dir: web, entry: 'yarn run dev' });
  assert.equal(preferredScript(scripts, 'dev:mock').name, 'dev:mock');
  assert.equal(preferredScript(packages.get('api'), 'dev:mock').name, 'start');
  const patch = packagePatch({ ...blank, ...draft, name: '前端预览' }, scripts[2]);
  assert.deepEqual(patch, { name: '前端预览', dir: web, entry: 'yarn run dev:mock' });
});

test('更换包管理器后本机配置仍按当前脚本预览，刷新后不显示失效脚本', () => {
  const detected = configs[2];
  const { selected, manager } = packageLaunch(detected, configs);
  assert.equal(manager, 'yarn');
  for (const runtime of packageManagers) {
    const saved = { ...blank, ...packagePatch(detected, selected, runtime) };
    assert.equal(saved.entry, runtime + ' run dev');
    assert.equal(packageLaunch(saved, configs).manager, runtime);
    assert.equal(packageScriptPreview(saved, configs), detected.script);
    assert.equal(packageScriptPreview(saved, [configs[0]]), undefined);
  }
  assert.equal(packageScriptPreview(configs[0], configs), 'vite');
  assert.equal(packageScriptPreview(detected, []), undefined);
});

test('手写参数、引号和 Shell 运算符不被推断为脚本，命令不拼接路径或脚本内容', () => {
  const unsafe = ['npm run -x', 'npm run dev;echo', 'yarn "dev"', 'bun run dev --host', 'pnpm run dev\nexit'];
  for (const entry of unsafe) {
    const item = { ...blank, entry, source: 'package.json' };
    assert.equal(packageLaunch(item, [item]).packages.size, 0);
    assert.equal(packageScriptPreview(item, configs), undefined);
  }
  const project = { ...configs[0], dir: "apps/it's a & b", script: 'vite && echo check' };
  const { selected } = packageLaunch(project, [project]);
  const patch = packagePatch(blank, selected, 'npm');
  assert.equal(patch.entry, 'npm run dev');
  assert.equal(patch.dir, project.dir);
});
