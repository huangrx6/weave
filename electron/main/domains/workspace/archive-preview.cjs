const { inspectZipEntries } = require('../extensions/index.cjs');

const MAX_ARCHIVE_BYTES = 16_000_000;
const formats = new Set(['.docx', '.xlsx', '.pptx', '.zip']);
const documentParts = {
  '.docx': /^word\/document\.xml$/,
  '.xlsx': /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/,
  '.pptx': /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/,
};

// Only bounded metadata and document XML leave the main process. Nothing is extracted to disk.
function archivePreview(extension, buffer) {
  const files = inspectZipEntries(buffer, { stripWrapper: false, limits: {
    maxArchiveBytes: MAX_ARCHIVE_BYTES, maxFileBytes: 16_000_000, maxExtractedBytes: 32_000_000, maxEntries: 2048,
  } });
  if (extension === '.zip') {
    return { format: 'zip', count: files.size, entries: [...files].slice(0, 240).map(([name, entry]) => ({ name, size: entry.content.length })) };
  }
  const parts = {};
  let remaining = 3_000_000;
  let clipped = false;
  // Read the document index and strings before slide or sheet content.
  const names = [...files.keys()].filter(name => documentParts[extension].test(name))
    .sort((a, b) => Number(/\/(?:slides|worksheets)\//.test(a)) - Number(/\/(?:slides|worksheets)\//.test(b)) || a.localeCompare(b, 'en', { numeric: true }));
  for (const name of names) {
    const { content } = files.get(name);
    if (content.length > remaining || Object.keys(parts).length >= 40) { clipped = true; continue; }
    remaining -= content.length;
    parts[name] = content.toString('utf8');
  }
  return { format: extension.slice(1), parts, clipped };
}

// The renderer provides only bytes the user has already selected, never a path.
function previewOfficeUpload({ format, data } = {}) {
  if (!['docx', 'xlsx', 'pptx'].includes(format) || typeof data !== 'string' ||
      !data.length || data.length > 4 * Math.ceil(MAX_ARCHIVE_BYTES / 3)) {
    throw new Error('请添加不超过 16 MB 的 Word、Excel 或 PowerPoint 文档');
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data) throw new Error('文档数据无效');
  return archivePreview('.' + format, bytes);
}

module.exports = { MAX_ARCHIVE_BYTES, archivePreview, previewOfficeUpload, archiveFormats: formats };
