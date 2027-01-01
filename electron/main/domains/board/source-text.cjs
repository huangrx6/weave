'use strict';

const { createHash } = require('node:crypto');
const { fail, identifier } = require('./errors.cjs');

function normalizeRef(raw, roomId = raw?.roomId) {
  if (identifier(roomId, 'scope') !== raw?.roomId) fail('scope', raw?.sourceId);
  const sourceId = identifier(raw.sourceId);
  const ref = { roomId, sourceId, versionId: identifier(raw.versionId, 'version') };
  if (raw.ranges === undefined) {
    if (raw.part === 'answer' || raw.part === 'question') ref.part = raw.part;
    else if (raw.part !== undefined && raw.part !== 'turn') fail('range', sourceId);
    return ref;
  }
  if ((raw.part !== undefined && raw.part !== 'excerpt') || !Array.isArray(raw.ranges) || !raw.ranges.length) {
    fail('range', sourceId);
  }
  ref.ranges = [];
  for (const range of raw.ranges) {
    const blockId = identifier(range?.blockId);
    const { start, end } = range;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) fail('range', sourceId);
    ref.ranges.push({ blockId, start, end });
  }
  return ref;
}

function canonicalRef(ref) {
  // Keep the original boundaries until the owner has checked every offset,
  // including a shared boundary that might split a surrogate pair.
  const normalized = normalizeRef(ref);
  if (normalized.ranges) {
    const merged = [];
    for (const range of normalized.ranges) {
      const last = merged.at(-1);
      if (last?.blockId === range.blockId && range.start === last.end) last.end = range.end;
      else merged.push(range);
    }
    normalized.ranges = merged;
  }
  return normalized;
}

function refKey(ref) {
  return JSON.stringify(canonicalRef(ref));
}

// The block allowlist is deliberately smaller than the event format. Raw tool
// calls, thinking blocks, Markdown, paths and provider metadata stay upstream.
function publicBlocks(input, sourceId) {
  if (!Array.isArray(input) || input.length === 0) fail('invalidated', sourceId);
  const ids = new Set();
  return input.map(block => {
    const id = identifier(block?.id);
    if (ids.has(id) || block.truncated || !['question', 'answer', 'text'].includes(block.role)
      || typeof block.text !== 'string' || !block.text.isWellFormed()) fail('invalidated', sourceId);
    ids.add(id);
    return { id, role: block.role, text: block.text.replace(/\r\n?/g, '\n'), ...(block.stable === true && { stable: true }) };
  });
}

function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

function blocksHash(blocks) {
  return digest(JSON.stringify(publicBlocks(blocks)));
}

function excerpt(text) {
  // Only display summaries have a length cap. Never truncate request content.
  if (text.length <= 120) return text;
  return text.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

function selectBlocks(blocks, ref, status, purpose) {
  const { ranges, part, sourceId } = ref;
  const sending = purpose !== 'read';
  if (sending && status !== 'complete' && !(status === 'running' && ranges)) fail('invalidated', sourceId);
  if (!ranges) {
    const selected = part ? blocks.filter(block => block.role === part) : blocks;
    if (part && !selected.length) fail('range', sourceId);
    return selected;
  }
  const positions = new Map(blocks.map((block, index) => [block.id, index]));
  let previous = -1, offset = 0;
  const selected = [];
  for (const { blockId, start, end } of ranges) {
    const index = positions.get(blockId);
    if (index === undefined || index < previous || (index === previous && start < offset)) fail('range', sourceId);
    const block = blocks[index];
    const { text } = block;
    if (sending && status === 'running' && !block.stable) fail('invalidated', sourceId);
    if (end > text.length || text.codePointAt(start - 1) > 0xffff || text.codePointAt(end - 1) > 0xffff) {
      fail('range', sourceId);
    }
    if (index === previous && start === offset) selected.at(-1).text += text.slice(start, end);
    else selected.push({ ...block, text: text.slice(start, end) });
    previous = index;
    offset = end;
  }
  return selected;
}

const images = new Set(['image/png', 'image/jpeg', 'image/webp']);
const documents = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

function fileMetadata(record) {
  const { sourceId, kind, mimeType, sizeBytes } = record;
  if (!['file', 'tool', 'image'].includes(kind)) return;
  if (record.shareable !== true || (!images.has(mimeType) && !documents.has(mimeType))
    || (kind === 'image' && !images.has(mimeType))) fail('forbidden', sourceId);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > 10_500_000) fail('limit', sourceId);
  return { mimeType, sizeBytes };
}

function matchesImage(bytes, mimeType) {
  if (mimeType === 'image/png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (mimeType === 'image/jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  return mimeType === 'image/webp' && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
}

// File IDs name grants issued by the owner. Never try to read a renderer path.
// The owner returns the exact version's bytes, including CRLF before normalization.
function readFileVersion(body, summary, hash) {
  const { sourceId, mimeType, sizeBytes } = summary;
  if (body.shareable !== true) fail('forbidden', sourceId);
  if (body.mimeType !== mimeType || body.sizeBytes !== sizeBytes) fail('version', sourceId);
  if (images.has(mimeType)) {
    const data = body.attachment?.data;
    if (typeof data !== 'string' || data.length !== Math.ceil(sizeBytes / 3) * 4) fail('version', sourceId);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length !== sizeBytes || bytes.toString('base64') !== data || digest(bytes) !== hash) fail('version', sourceId);
    if (!matchesImage(bytes, mimeType)) fail('forbidden', sourceId);
    return { blocks: [], attachment: { type: 'image', mimeType, data } };
  }
  if (body.blocks?.length !== 1 || body.blocks[0]?.role !== 'text') fail('invalidated', sourceId);
  const blocks = publicBlocks(body.blocks, sourceId);
  if (blocks[0].text.includes('\0')) fail('forbidden', sourceId);
  const bytes = Buffer.from(body.blocks[0].text);
  if (bytes.length !== sizeBytes || digest(bytes) !== hash) fail('version', sourceId);
  return { blocks };
}

module.exports = { normalizeRef, canonicalRef, refKey, publicBlocks, selectBlocks, blocksHash, digest, excerpt, fileMetadata, readFileVersion };
