// Resolve abbreviated Markdown references within one opened project. Only
// names are indexed, and an incomplete traversal cannot establish uniqueness.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SEARCH_IGNORED_DIRS } = require('./workspace.cjs');
const { assertNotProtected, inspectUserEntry } = require('./file-target.cjs');

const indexes = new Map();
const INDEX_TTL = 15_000;
const MAX_ENTRIES = 50_000;

async function buildIndex(root) {
  const names = new Map();
  const directories = [''];
  const deadline = Date.now() + 3_000;
  let count = 0;
  for (const relative of directories) {
    if (Date.now() > deadline) return null;
    const directory = path.join(root, relative);
    // Skip symlinks, including directories replaced while this scan was queued.
    try { assertNotProtected(directory); } catch { continue; }
    if (await fs.realpath(directory) !== directory) continue;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (++count > MAX_ENTRIES) return null;
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isFile())) continue;
      if (entry.isDirectory() && SEARCH_IGNORED_DIRS.has(entry.name)) continue;
      const file = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) directories.push(file);
      const key = entry.name + (entry.isDirectory() ? '/' : '');
      if (!names.has(key)) names.set(key, []);
      names.get(key).push(file);
    }
  }
  return names;
}

// Reuse the same walk for concurrent IPC batches and streamed replies.
function projectIndex(root) {
  const cached = indexes.get(root);
  if (cached && cached.expires > Date.now()) return cached.promise;
  indexes.delete(root);
  if (indexes.size >= 4) indexes.delete(indexes.keys().next().value);
  const promise = buildIndex(root).catch(() => null);
  indexes.set(root, { expires: Date.now() + INDEX_TTL, promise });
  return promise;
}

function suffixFor(token) {
  if (token.length > 400 || /^[~\\/]/.test(token) || /[:\0]/.test(token)) return null;
  const normalized = token.replaceAll('\\', '/');
  const directory = normalized.endsWith('/');
  const suffix = directory ? normalized.slice(0, -1) : normalized;
  const parts = suffix.split('/');
  if (parts.some(part => !part || part.startsWith('.'))) return null;
  if (!directory && !parts.at(-1).includes('.')) return null;
  return { suffix, key: parts.at(-1) + (directory ? '/' : ''), kind: directory ? 'directory' : 'file' };
}

async function matchProjectPaths(cwd, paths, exact) {
  const requests = paths.map((token, i) => exact[i].exists ? null : suffixFor(token));
  if (!requests.some(Boolean)) return exact;
  const root = await fs.realpath(cwd).catch(() => null);
  if (!root || root === path.parse(root).root || root === os.homedir()) return exact;
  const names = await projectIndex(root);
  if (!names) return exact;
  return requests.map((request, i) => {
    if (!request) return exact[i];
    const { key, suffix, kind } = request;
    const candidates = names.get(key)?.filter(item => item.endsWith('/' + suffix));
    if (candidates?.length !== 1) return exact[i];
    const [matchedPath] = candidates;
    const absolute = path.join(root, matchedPath);
    const hit = inspectUserEntry(absolute);
    return hit?.kind === kind && hit.target === absolute ? { exists: true, kind, matchedPath } : exact[i];
  });
}

module.exports = { matchProjectPaths };
