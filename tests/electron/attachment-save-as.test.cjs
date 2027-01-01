const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { saveFileAs } = require('../../electron/main/domains/workspace/save-file-as.cjs');

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'weave-save-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const src = file('source.xls');
  await fs.writeFile(src, Buffer.from([255, 0, 1, 2]));
  return { file, src, resolveSharedFile: () => src };
}

test('save as keeps binary contents and honors only the native dialog destination', async t => {
  const { file, src, resolveSharedFile } = await fixture(t);
  const target = file('copy.xls');
  const payload = { source: 'attachment', path: src, name: '../../报告.xls', filePath: file('untrusted') };
  await fs.writeFile(target, 'old');
  const choose = async options => {
    assert.equal(options.defaultPath, '报告.xls');
    assert.ok(options.properties.includes('showOverwriteConfirmation'));
    return { filePath: target };
  };
  assert.deepEqual(await saveFileAs(payload, { resolveSharedFile, choose }), { canceled: false });
  assert.deepEqual(await fs.readFile(target), await fs.readFile(src));
  assert.deepEqual((await fs.readdir(path.dirname(target))).sort(), ['copy.xls', 'source.xls']);
  assert.deepEqual(await saveFileAs(payload, { resolveSharedFile, choose: () => ({ canceled: true }) }), { canceled: true });
  const saveTo = filePath => saveFileAs(payload, { resolveSharedFile, choose: () => ({ filePath }) });
  await assert.rejects(saveTo(src), /不同/);
  await assert.rejects(saveTo(file('.env')), /凭据/);
  await fs.symlink(src, file('link'));
  await assert.rejects(saveTo(file('link')), /普通文件/);
  let requests = 0;
  await assert.rejects(saveFileAs(payload, { resolveSharedFile: () => ++requests === 1 ? src : target, choose }), /已更改/);
});

test('inline attachment export uses a decoded PNG, with no external URL reads', async t => {
  const { file } = await fixture(t);
  let opened = false;
  const target = file('out.png');
  const choose = options => {
    opened = true;
    assert.equal(options.defaultPath, '截图.png');
    return { filePath: target };
  };
  const input = { source: 'image', name: '截图.jpeg', src: 'https://example.invalid/image.jpg' };
  await assert.rejects(saveFileAs(input, { choose }), /不支持/);
  assert.equal(opened, false);
  await saveFileAs({ ...input, src: 'data:image/jpeg;base64,AAAA' }, { choose, encodeImage: () => Buffer.from('PNG') });
  assert.equal(await fs.readFile(target, 'utf8'), 'PNG');
});
