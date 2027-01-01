'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { assertNotProtected } = require('./file-target.cjs');
const { inlineImagePng } = require('../conversation/index.cjs');

// A renderer can suggest only a basename. The destination comes exclusively
// from the native save dialog, including confirmation of an overwrite.
async function saveFileAs(payload, { resolveSharedFile, choose, encodeImage = inlineImagePng }) {
  const image = payload?.source === 'image';
  const source = image ? null : resolveSharedFile(payload);
  const png = image ? encodeImage(payload.src) : null;
  const suggestion = typeof payload?.name === 'string' ? payload.name : '';
  const basename = path.basename(suggestion || source || '图片').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const name = basename.replace(/^\.+/, '') || '附件';
  const result = await choose({
    title: '另存为',
    defaultPath: image ? path.parse(name).name + '.png' : name,
    properties: ['createDirectory', 'showOverwriteConfirmation'],
    ...(image ? { filters: [{ name: 'PNG 图片', extensions: ['png'] }] } : {}),
  });
  if (result.canceled || !result.filePath) return { canceled: true };

  if (!image && source !== resolveSharedFile(payload)) throw new Error('源文件已更改，请重新选择');
  return saveChosenFile(result.filePath, { source, bytes: png });
}

// Main-process callers only. The file path must come from the native dialog.
async function saveChosenFile(filePath, { source, bytes }) {
  const dir = await fs.realpath(path.dirname(filePath));
  const target = path.join(dir, path.basename(filePath));
  assertNotProtected(target);
  if (source === target) throw new Error('请选择与原文件不同的保存位置');
  const existing = await fs.lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && !existing.isFile()) throw new Error('请选择普通文件作为保存目标');

  // Stage beside the chosen file. Never truncate the existing file if a
  // large copy fails or the source disappears during the save dialog.
  const temp = path.join(dir, '.weave-' + randomUUID() + '.tmp');
  if (!source) {
    const file = await fs.open(temp, 'wx', 0o600);
    try {
      await file.writeFile(bytes);
    } catch (error) {
      await fs.unlink(temp).catch(() => {});
      throw error;
    } finally {
      await file.close();
    }
  } else {
    await fs.copyFile(source, temp, fs.constants.COPYFILE_EXCL);
  }
  try {
    await fs.rename(temp, target);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
  return { canceled: false };
}

module.exports = { saveFileAs, saveChosenFile };
