/**
 * Local-path detection behind the clickable file links in chat markdown.
 *
 * The detector decides whether a token becomes a link, so the cases below pin
 * both directions: real deliverables must link, prose and URLs must not.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const { localHrefPath, pathToken, resolvePathToken, trimPathPunctuation } = await import('../../web/src/shared/files/file-path-links.ts');
const rehypeLocalPaths = (await import('../../web/src/shared/markdown/rehype-local-paths.ts')).default;
const { openMarkdownFile } = await import('../../web/src/shared/markdown/markdown-actions.ts');

test('links deliverable paths in the shapes the model writes', () => {
  for (const value of [
    'travel/一周旅游计划.md',
    '一周旅游计划.md',
    '/Users/me/report.pdf',
    '~/notes/x.md',
    'docflux-20261104-code-linux-amd64-upgrade.zip',
    'docker-compose.yml',
    'travel/',
  ]) {
    assert.equal(pathToken(value), value, value);
  }
});

test('leaves prose, URLs, schemes and bare words alone', () => {
  for (const value of [
    'SHA-256',
    '校验文件',
    'readme',
    'https://example.com/a.md',
    'mailto:someone@example.com',
    'node:24-alpine',
    'a b.md',
    '见 travel/x.md',
    '-',
    '/',
  ]) {
    assert.equal(pathToken(value), null, value);
  }
});

test('trims prose punctuation but keeps the path intact', () => {
  assert.equal(trimPathPunctuation('a.md。'), 'a.md');
  assert.equal(trimPathPunctuation('travel/x.md,'), 'travel/x.md');
  assert.equal(pathToken('一周旅游计划.md。'), '一周旅游计划.md');
});

test('resolves relative tokens against the conversation cwd', () => {
  assert.equal(resolvePathToken('travel/x.md', '/repo'), '/repo/travel/x.md');
  assert.equal(resolvePathToken('./travel/x.md', '/repo'), '/repo/travel/x.md');
  assert.equal(resolvePathToken('../x.md', '/repo/sub'), '/repo/x.md');
  assert.equal(resolvePathToken('/abs/x.md', '/repo'), '/abs/x.md');
  assert.equal(resolvePathToken('~/x.md', '/repo'), '~/x.md');
});

test('local file URLs keep their validated target before Markdown sanitizes the href', () => {
  for (const [href, target] of [
    ['file:///repo/web/src/App.tsx#L5', '/repo/web/src/App.tsx'],
    ['file://other-host/repo/app.tsx', undefined],
    ['https://example.com/app.tsx', undefined],
  ]) {
    const link = { type: 'element', tagName: 'a', properties: { href }, children: [] };
    rehypeLocalPaths()({ type: 'root', children: [link] });
    assert.equal(link.properties.dataPath, target);
  }
});

test('local links use the active preview and member worktree, respecting system and HTML choices', async t => {
  const calls = [];
  const cwd = '/worktrees/member';
  const file = resolvePathToken('web/src/main.tsx', cwd);
  const actions = {
    cwd,
    openLink: url => calls.push(['browser', url]),
    openLocalFile: (path, root) => calls.push(['preview', path, root]),
    openFile: () => assert.fail('unexpected fallback'),
  };
  const original = globalThis.window;
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  let target = 'workbench';
  globalThis.window = { piApi: {
    browserAdvancedSettings: async () => ({ localLinkOpenTarget: target }),
    openWith: async input => calls.push(['system', input]),
  } };
  await openMarkdownFile(actions, file);
  await openMarkdownFile(actions, cwd + '/index.html');
  target = 'system';
  await openMarkdownFile(actions, file);
  globalThis.window.piApi.openWith = async () => { throw new Error('no application'); };
  await openMarkdownFile(actions, file);
  assert.deepEqual(calls, [
    ['preview', file, cwd], ['browser', cwd + '/index.html'],
    ['system', { cwd, path: file, source: 'external' }], ['preview', file, cwd],
  ]);
});

test('Windows file links retain their drive and resolve relative to the conversation', () => {
  const cwd = 'C:\\Studio\\project';
  const document = 'D:\\My Documents\\周报.md';
  assert.equal(pathToken(document), document);
  assert.equal(resolvePathToken(document, cwd), document);
  assert.equal(resolvePathToken('notes/周报.md', cwd), cwd + '\\notes\\周报.md');
  assert.equal(resolvePathToken('..\\周报.md', cwd), 'C:\\Studio\\周报.md');
  assert.equal(resolvePathToken('../../周报.md', 'C:\\'), 'C:\\周报.md');
  assert.equal(pathToken('D:relative.md'), null);
  const href = 'file:///D:/My%20Documents/%E5%91%A8%E6%8A%A5.md';
  assert.equal(localHrefPath(href), 'D:/My Documents/周报.md');
  const link = { type: 'element', tagName: 'a', properties: { href }, children: [{ type: 'text', value: '周报' }] };
  rehypeLocalPaths()({ type: 'root', children: [link] });
  assert.equal(link.properties.dataPath, 'D:/My Documents/周报.md');
  assert.equal(localHrefPath('file://other-host/D:/notes.md'), null);
});

test('an explicit link keeps its target when its code label also matches a local file', () => {
  const code = { type: 'element', tagName: 'code', properties: {}, children: [{ type: 'text', value: 'README.md' }] };
  const href = 'https://github.com/huangrx6/weave/blob/main/README.md';
  const link = { type: 'element', tagName: 'a', properties: { href }, children: [code] };
  rehypeLocalPaths()({ type: 'root', children: [link] });
  assert.equal(link.properties.href, href);
  assert.equal(link.children[0], code);
});

test('table cells preserve short paths and separators in text and in one inline code span', () => {
  const text = value => ({ type: 'text', value });
  const code = value => ({ type: 'element', tagName: 'code', properties: {}, children: [text(value)] });
  const children = [text('web/src/App.tsx、SpatialStudioShell.tsx，remote-hosts/ '),
    code('preload/index.cjs、ipc/index.cjs'), text(' '), code('run a.ts, b.ts')];
  const content = node => node.value ?? node.children.map(content).join('');
  const cell = { type: 'element', tagName: 'td', properties: {}, children };
  const before = content(cell);
  rehypeLocalPaths()({ type: 'root', children: [cell] });
  assert.equal(content(cell), before);
  assert.deepEqual(cell.children.filter(node => node.tagName === 'a').map(node => node.properties.dataPath),
    ['web/src/App.tsx', 'SpatialStudioShell.tsx', 'remote-hosts/', 'preload/index.cjs', 'ipc/index.cjs']);
});

test('the rehype plugin links inline code and prose, never code blocks', () => {
  const text = (value) => ({ type: 'text', value });
  const code = (value) => ({ type: 'element', tagName: 'code', properties: {}, children: [text(value)] });
  const tree = {
    type: 'root',
    children: [{
      type: 'element',
      tagName: 'p',
      properties: {},
      children: [text('见 '), code('travel/一周旅游计划.md'), text(' 与 '), text('notes/a.txt'), text('，不要改 main.tsx?')],
    }, {
      type: 'element',
      tagName: 'pre',
      properties: {},
      children: [code('build/artifact.zip')],
    }],
  };
  rehypeLocalPaths()(tree);
  const paragraph = tree.children[0].children;
  const links = paragraph.filter((node) => node.type === 'element' && node.tagName === 'a');
  // `main.tsx?` keeps the file and drops the prose question mark.
  assert.deepEqual(links.map((link) => link.properties.dataPath), ['travel/一周旅游计划.md', 'notes/a.txt', 'main.tsx']);
  assert.equal(links[0].children[0].tagName, 'code', 'inline code keeps its element');
  const label = links[0].children[0].children;
  assert.equal(label[1].tagName, 'wbr');
  assert.equal(label.map(node => node.value).join(''), links[0].properties.dataPath);
  // Code blocks stay verbatim.
  const pre = tree.children[1];
  assert.equal(pre.children[0].tagName, 'code');
  assert.ok(!JSON.stringify(pre).includes('dataPath'));
});

test('中文文件名与裸产物名都会被识别成可打开的文件链接', () => {
  assert.equal(pathToken('AI提效工作情况汇报-代码开发方向.docx'), 'AI提效工作情况汇报-代码开发方向.docx');
  assert.equal(pathToken('gen_ai_report_docx.py'), 'gen_ai_report_docx.py');
  assert.equal(pathToken('output/AI提效工作情况汇报.docx'), 'output/AI提效工作情况汇报.docx');
  // 只在句子里出现、又不是文件名的中文词保持原样。
  assert.equal(pathToken('文档已经生成'), null);
});
