const { stripVTControlCharacters } = require('node:util');
const { redactString } = require('../logs/index.cjs');
const { createSecretRedactor, getCachedSecretValues } = require('../secrets/index.cjs');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 5_000;
const MAX_LINE = 64 * 1024;

function redact(raw) {
  const text = stripVTControlCharacters(String(raw));
  return redactString(text, { secretValues: getCachedSecretValues(), homeMatchers: [] })
    .replace(/(\b[A-Z0-9_]*(?:PASSWORD|TOKEN|SECRET|API_KEY)=)\S+/gi, '$1[REDACTED]');
}

// Mask a launch-time credential before buffering or taking snapshots, even if
// stdout/stderr split the value across chunks or the vault changes mid-run.
function pipeOutput(stream, append, password) {
  stream.setEncoding('utf8');
  if (!password) {
    stream.on('data', append);
    return;
  }
  const filter = createSecretRedactor({ JASYPT_ENCRYPTOR_PASSWORD: password });
  const multiline = /[\r\n]/.test(password);
  function push(text, final) {
    const clean = filter.push(text, final);
    if (clean) append(clean.replaceAll('{{secret:JASYPT_ENCRYPTOR_PASSWORD}}', '[REDACTED]'));
  }
  stream.on('data', text => {
    const end = multiline ? 0 : text.lastIndexOf('\n') + 1;
    if (end) push(text.slice(0, end), true);
    if (end < text.length) push(text.slice(end), false);
  });
  stream.on('end', () => push('', true));
}

// Keep incomplete lines per stream so a credential split across writes is
// redacted together. Bound the pending line as well as the committed history.
function createOutput() {
  const partials = new Map();
  let lines = [];
  let bytes = 0;
  let start = 0;
  let cached;

  function append(raw, channel = 'debug') {
    const parts = String(raw).replace(/\r\n?/g, '\n').split('\n');
    const previous = partials.get(channel) || '';
    parts[0] = previous + parts[0];
    const last = parts.pop();
    if (last) partials.set(channel, last.slice(0, MAX_LINE));
    else partials.delete(channel);
    if (!parts.length) return;
    cached = undefined;
    // A single chunk with >5000 newlines completely supersedes previous chunks.
    const clean = redact(parts.slice(-MAX_LINES).map(line => line.slice(0, MAX_LINE)).join('\n'));
    for (const text of clean.split('\n')) {
      const line = text + '\n';
      bytes += Buffer.byteLength(line);
      lines.push(line);
      while (bytes > MAX_BYTES || lines.length - start > MAX_LINES) {
        bytes -= Buffer.byteLength(lines[start]);
        lines[start++] = undefined;
      }
    }
    if (start > MAX_LINES) {
      lines = lines.slice(start);
      start = 0;
    }
  }

  function read() {
    const tail = [...partials.values()].map(redact).join('');
    if (tail === '') return cached ??= lines.slice(start).join('');
    let size = bytes + Buffer.byteLength(tail);
    let from = start;
    while (from < lines.length && (size > MAX_BYTES || lines.length - from >= MAX_LINES)) {
      size -= Buffer.byteLength(lines[from++]);
    }
    return lines.slice(from).join('') + tail;
  }

  function clear() {
    partials.clear();
    lines = [];
    start = bytes = 0;
    cached = undefined;
  }

  return { append, read, clear };
}

module.exports = { createOutput, redact, pipeOutput };
