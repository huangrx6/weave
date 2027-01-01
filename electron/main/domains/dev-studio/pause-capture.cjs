const { redact } = require('./output.cjs');

const secret = /password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$|session.?id|^pin$|^cvv$/i;
const reserved = /^(?:__proto__|constructor|prototype)$/;
const short = (v, n) => typeof v === 'string' && v.length <= n && !/[\u0000-\u001f]/.test(v) && redact(v) === v ? v : '';

// Never derive arguments from the Variables display, which may be truncated,
// redacted or a textual representation of an object. Reject partial objects.
function safeCapture(raw, password) {
  if (!raw || !short(raw.method, 160) || !Array.isArray(raw.params) || raw.params.length > 32) return;
  let remaining = 32768, nodes = 1024;
  function copy(value, depth) {
    if (depth > 5 || --nodes < 0) throw Error();
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
    if (typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && !(password && value.includes(password)) && redact(value) === value) {
      remaining -= Buffer.byteLength(value);
      if (remaining >= 0) return value;
    }
    if (Array.isArray(value) && value.length <= 64) return value.map(v => copy(v, depth + 1));
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length <= 48) {
      return Object.fromEntries(Object.entries(value).map(([k,v]) => {
        if (!short(k,128) || secret.test(k) || reserved.test(k) || (password && k.includes(password))) throw Error();
        return [k,copy(v,depth + 1)];
      }));
    }
    throw Error();
  }
  function field(item, index) {
    const name = short(item?.name, 120);
    const meta = {name: name || 'arg' + index, type: short(item?.type, 192) || '?'};
    if (!name || secret.test(name) || reserved.test(name)) return {...meta,missing:'敏感或无效字段'};
    if (item.missing || !Object.hasOwn(item,'value')) return {...meta,missing:'无法完整读取'};
    try { return {...meta,value:copy(item.value,0)}; }
    catch { return {...meta,missing:'字段敏感、过大或不支持'}; }
  }
  const params = raw.params.map(field);
  const entry = Array.isArray(raw.entry) && raw.entry.length === params.length ? raw.entry.map(field) : undefined;
  const locals = Array.isArray(raw.locals) ? raw.locals.slice(0,64).map(field) : [];
  return {method:raw.method,owner:short(raw.owner,384),descriptor:short(raw.descriptor,1024),
    thread:short(String(raw.thread ?? ''),96),params,locals,entry};
}

module.exports = { safeCapture };
