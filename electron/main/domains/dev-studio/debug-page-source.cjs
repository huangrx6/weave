// Translate only local scripts and v3 maps backed by the current workspace.
// No fetch: external maps are read through the same project boundary as sources.
const fs = require('node:fs');
const path = require('node:path');
const { SourceMap } = require('node:module');
const { createHash } = require('node:crypto');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');

const sourceFile = /\.(?:[cm]?[jt]sx?|vue)$/i;
const ignored = new Set(['..', '.pi', '.git', 'node_modules', '.vite', '.yarn', '.pnpm']);
const limit = 4 * 1024 * 1024;
const digest = text => createHash('sha256').update(text).digest('hex');

// Tiny VLQ fields can expand to many decoded records. Bound allocations by
// record count as well as JSON length; a v3 segment has at most five fields.
function countSegments(text, remaining) {
  const max = Math.min(65536, remaining);
  if (max < 1 || typeof text !== 'string' || text.length > 1024 * 1024 || !/^[a-zA-Z0-9+/;,]+$/.test(text)) return 0;
  let count = 1, width = 0;
  for (const ch of text) {
    if (ch === ',' || ch === ';') {
      if (++count > max) return 0;
      width = 0;
    } else if (++width > 35) return 0;
  }
  return count;
}

function local(url) {
  if (url.username || url.password) return false;
  if (url.protocol === 'file:') return !url.host;
  return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

function localSources({ root, pageRoot = root, relative, send }) {
  root = fs.realpathSync(root);
  pageRoot = workspaceFile(root, pageRoot);

  function inside(file) {
    const name = path.relative(root, file);
    return !!name && !path.isAbsolute(name) && !name.split(path.sep).some(p => ignored.has(p));
  }

  function localPath(url) {
    if (!local(url)) return;
    if (url.protocol === 'file:') return fileURLToPath(url);
    const name = decodeURIComponent(url.pathname);
    if (name.includes('\\') || name.includes('\0')) return;
    // Vite can expose an absolute workspace filename under /@fs/.
    return name.startsWith('/@fs/') ? path.resolve(name.slice(5)) : path.resolve(pageRoot, '.' + name);
  }

  function read(file, extension = sourceFile) {
    if (!file || !inside(file) || !extension.test(file)) return;
    try {
      const real = workspaceFile(root, file);
      if (!inside(real) || !extension.test(real)) return;
      assertNotProtected(real, { projectRoot: root });
      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size > limit) return;
      return { file: real, text: fs.readFileSync(real, 'utf8') };
    } catch { /* moved, unavailable or protected file */ }
  }

  function match(file, text) {
    const source = read(file);
    if (!source || source.text !== text) return;
    const name = relative?.(source.file) ?? path.relative(root, source.file).split(path.sep).join('/');
    if (!name) return;
    const hash = digest(text), canonical = source.file;
    return {
      path: name, lines: text.split('\n').length,
      current() {
        const disk = read(canonical);
        return disk?.file === canonical && digest(disk.text) === hash;
      },
    };
  }

  function candidate({ url, scriptId, sourceMapURL, executionContextId, length, startLine, startColumn }) {
    if (length > limit || startLine || startColumn || !url || url.length > 8192) return;
    try {
      const address = new URL(url);
      if (/^\/(?:@vite\/|@react-refresh|@id\/)/.test(address.pathname)) return;
      const file = localPath(address);
      if (!file || !inside(file) || (!sourceFile.test(file) && !sourceMapURL)) return;
      if (sourceMapURL?.length > limit) return;
      if (address.protocol === 'file:' && !read(file)) return;
      const name = relative?.(file) ?? path.relative(root, file).split(path.sep).join('/');
      return { address, file, path: name, scriptId, sourceMapURL, executionContextId };
    } catch { /* e.g. anonymous eval */ }
  }

  function mapPayload(script, text) {
    const ref = script.sourceMapURL;
    if (!ref) return;
    if (/^data:application\/json[;,]/i.test(ref)) {
      const split = ref.indexOf(',');
      if (split === -1) return;
      const json = /;base64$/i.test(ref.slice(0, split))
        ? Buffer.from(ref.slice(split + 1), 'base64').toString('utf8')
        : decodeURIComponent(ref.slice(split + 1));
      return { data: JSON.parse(json), base: script.address };
    }
    const base = new URL(ref, script.address);
    if (base.origin !== script.address.origin || !local(base)) return;
    // A disk map alongside an older bundle must never bind against a
    // differently transformed script returned by the development server.
    if (read(script.file)?.text !== text) return;
    const map = read(localPath(base), /\.map$/i);
    if (map) return { data: JSON.parse(map.text), base };
  }

  function sourcePath(source, base) {
    if (typeof source !== 'string' || !source || source.length > 8192) return;
    if (path.isAbsolute(source) && inside(source)) return source;
    const address = new URL(source, base);
    if (address.protocol !== 'file:' && address.origin !== base.origin) return;
    return localPath(address);
  }

  function mapped({ data, base }, script, remaining) {
    if (data?.version !== 3 || !Array.isArray(data.sources) || !Array.isArray(data.sourcesContent)
      || data.sources.length > 2048) return;
    const count = countSegments(data.mappings, remaining);
    if (!count) return;
    if (data.sourceRoot) {
      const prefix = String(data.sourceRoot).replace(/\/?$/, '/');
      base = path.isAbsolute(prefix) && inside(prefix) ? pathToFileURL(prefix) : new URL(prefix, base);
    }
    const files = new Map();
    for (const [i, source] of data.sources.entries()) {
      const content = data.sourcesContent[i];
      if (typeof content !== 'string') continue;
      try {
        const original = match(sourcePath(source, base), content);
        if (original) {
          files.set(String(i), original);
          script.paths.add(original.path);
        }
      } catch { /* malformed URL or non-workspace entry in a bundled script */ }
    }
    if (!files.size) return;
    script.segmentCount = count;
    // Use opaque indices, so duplicate filenames and sourceRoot normalization
    // cannot associate the wrong source with a generated column.
    const payload = {
      version: 3, names: [], sources: data.sources.map((_, i) => String(i)), mappings: data.mappings,
    };
    let map;
    return location => {
      map ??= new SourceMap(payload);
      const entry = map.findEntry(location.lineNumber, location.columnNumber || 0);
      if (entry.generatedLine !== location.lineNumber || !Number.isInteger(entry.originalLine)) return;
      const source = files.get(entry.originalSource);
      if (source && entry.originalLine >= 0 && entry.originalLine < source.lines) return { source, line: entry.originalLine + 1 };
    };
  }

  async function load(script, remaining = 65536) {
    const { scriptSource } = await send('Debugger.getScriptSource', { scriptId: script.scriptId });
    if (typeof scriptSource !== 'string' || scriptSource.length > limit) return;
    const direct = match(script.file, scriptSource);
    script.paths = new Set(direct ? [direct.path] : []);
    let translate;
    try {
      const payload = mapPayload(script, scriptSource);
      if (payload) translate = mapped(payload, script, remaining);
    } catch { /* malformed or unsupported maps cannot provide verified locations */ }
    if (!direct && !translate) return;
    return (location, requestedPath) => {
      if (direct && requestedPath === direct.path) return { source: direct, line: location.lineNumber + 1 };
      return translate?.(location) ?? (direct && { source: direct, line: location.lineNumber + 1 });
    };
  }

  return { candidate, load };
}

module.exports = { localSources, sourceFile, local };
