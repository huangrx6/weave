'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_BYTES = 64 * 1024;

function readImage(root, relative, containingRoot, limit) {
  if (!root || typeof relative !== 'string' || path.isAbsolute(relative)
    || relative.split(/[/\\]/).includes('..')) return '';
  try {
    const base = fs.realpathSync(root);
    const containingBase = fs.realpathSync(containingRoot);
    if (base !== containingBase && !base.startsWith(`${containingBase}${path.sep}`)) return '';
    const file = fs.realpathSync(path.resolve(base, relative));
    if (!file.startsWith(`${base}${path.sep}`)) return '';
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 20 || stat.size > limit) return;
    const bytes = fs.readFileSync(file);
    if (bytes.length === stat.size) return bytes;
  } catch {
    // Missing or inaccessible artwork falls back to the icon.
  }
}

function readPluginIcon(root, relative, containingRoot = root) {
  if (typeof relative !== 'string' || !/\.png$/i.test(relative)) return '';
  const bytes = readImage(root, relative, containingRoot, MAX_BYTES);
  if (!bytes || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG)
    || bytes.toString('ascii', 12, 16) !== 'IHDR') return '';
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 512 || height > 512) return '';
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function readPluginArtwork(root, containingRoot = root) {
  const bytes = readImage(root, 'assets/artwork.webp', containingRoot, 256 * 1024);
  if (!bytes || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.readUInt32LE(4) + 8 !== bytes.length
    || bytes.toString('ascii', 8, 15) !== 'WEBPVP8') return '';
  return `data:image/webp;base64,${bytes.toString('base64')}`;
}

module.exports = { readPluginIcon, readPluginArtwork };
