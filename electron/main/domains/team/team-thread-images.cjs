'use strict';

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { redactString } = require('../logs/index.cjs');

const MAX_BYTES = 6 * 1024 * 1024;
const MAX_IMAGES = 6;
const ASSET_ID = /^asset_[a-f0-9-]{36}$/;

function isSafeImageCaption(text) {
  return !/(?:[\x00-\x1f\x7f]|<\/?(?:script|svg|iframe|object|embed|style|link|meta|base|form|input|img|video|audio|body|html|head|math|a|div|span|p|button|textarea|select|details|dialog|template|noscript|frame|frameset|applet|marquee)\b[^>]*>|<[a-z][a-z0-9-]*\s+[^<>]*=[^<>]*>|(?:\w+:\/\/|javascript:|vbscript:|data:|file:)|(?:^|[\s"'(（：])(?:\/(?:Users|home|tmp|var|etc|opt|usr|System|Library|Applications|private|Volumes|root|proc|dev|mnt|bin|sbin)\/|[A-Za-z]:\\|~\/|\.\.\/)|\{\{secret:|(?:api[_-]?key|password|token)\s*[:=]\s*\S|bearer\s+\S+|\bsk-[a-z0-9_-]{8,})/i.test(text);
}

function caption(alt) {
  const text = typeof alt === 'string' ? redactString(alt.trim().slice(0, 120)) : '';
  return text && isSafeImageCaption(text) ? text : '消息图片';
}

function boundedDimensions(w, h) {
  return w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16_777_216;
}

function validRaster(bytes, mime) {
  if (!bytes.length || bytes.length > MAX_BYTES) return false;
  if (mime === 'image/png') {
    return bytes.length >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && boundedDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) &&
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  }
  if (mime === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && !(bytes[20] & 2)) {
      return boundedDimensions(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3));
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const size = bytes.readUInt32LE(21);
      return boundedDimensions(1 + (size & 0x3fff), 1 + ((size >>> 14) & 0x3fff));
    }
    if (chunk === 'VP8 ' && bytes.readUIntBE(23, 3) === 0x9d012a) {
      return boundedDimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    }
  }
  if (mime !== 'image/jpeg' || bytes.length < 14 || bytes.readUInt16BE() !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  // Find the JPEG start-of-frame marker without decoding attacker-sized images.
  let offset = 2;
  while (offset + 8 < bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc3) {
      return length >= 8 && boundedDimensions(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
    }
    offset += length + 2;
  }
  return false;
}

function parseImageDataUrl(dataUrl) {
  const match = typeof dataUrl === 'string' && dataUrl.length <= MAX_BYTES * 4 / 3 + 32
    && /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error('请选择不超过 6 MB 的 PNG、JPEG 或 WebP 图片');
  const bytes = Buffer.from(match[2], 'base64');
  if (!validRaster(bytes, match[1])) throw new Error('图片格式或尺寸无效');
  return { mime: match[1], bytes };
}

// Decode once before creating a message or submitting a live correction.
// A rejected submission should not leave an event or attachment behind.
function prepareEventImages(images) {
  if (!Array.isArray(images)) return [];
  return images.slice(0, MAX_IMAGES)
    .filter(item => item && typeof item === 'object')
    .map(item => ({ ...parseImageDataUrl(item.dataUrl), alt: caption(item.alt) }));
}

function inputImage({ mime, bytes, alt }) {
  return { type: 'image', data: bytes.toString('base64'), mimeType: mime, name: alt };
}

// User-message attachments share the original SQLite image table so older
// conversations retain their images without moving binary data.
function attachEventImages(eventId, images) {
  if (!Array.isArray(images) || !images.length) return [];
  const db = getStudioDatabase().db;
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM weave_team_board_images WHERE event_id = ?').get(eventId);
  const remaining = Math.max(0, MAX_IMAGES - n);
  const out = [];
  for (const { mime, bytes, alt } of images.slice(0, remaining)) {
    const assetId = 'asset_' + randomUUID();
    db.prepare('INSERT INTO weave_team_board_images(asset_id, event_id, alt, mime, data) VALUES(?, ?, ?, ?, ?)')
      .run(assetId, eventId, alt, mime, bytes);
    out.push({ assetId, alt, ownerEventId: eventId });
  }
  return out;
}

function readEventImages(eventId) {
  if (!eventId) return [];
  const rows = getStudioDatabase().db.prepare(
    'SELECT alt, mime, data FROM weave_team_board_images WHERE event_id = ? ORDER BY rowid',
  ).all(eventId);
  const out = [];
  for (const row of rows) {
    const bytes = Buffer.from(row.data);
    if (!validRaster(bytes, row.mime)) continue;
    out.push(inputImage({ mime: row.mime, bytes, alt: caption(row.alt) }));
  }
  return out;
}

function teamThreadImage(threadId, input) {
  const { eventId, assetId } = input || {};
  if (typeof threadId !== 'string' || typeof eventId !== 'string' ||
      typeof assetId !== 'string' || !ASSET_ID.test(assetId)) return null;
  const row = getStudioDatabase().db.prepare(`
    SELECT i.mime, i.data FROM weave_team_board_images i
    JOIN weave_team_thread_events e ON e.id = i.event_id
    WHERE e.thread_id = ? AND e.kind = 'user_message' AND i.event_id = ? AND i.asset_id = ?
  `).get(threadId, eventId, assetId);
  if (!row) return null;
  const bytes = Buffer.from(row.data);
  return validRaster(bytes, row.mime) ? 'data:' + row.mime + ';base64,' + bytes.toString('base64') : null;
}

module.exports = { prepareEventImages, inputImage, attachEventImages, readEventImages, teamThreadImage };
