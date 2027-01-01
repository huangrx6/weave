// Restrict the debug window to a deliberately chosen local development site.
// Reject ambiguous URL spellings before WHATWG normalization and never store
// query strings or credentials in the launcher's SQLite settings.
function browserUrl(raw) {
  const invalid = () => { throw new Error('请使用本机 HTTP 或 HTTPS 地址，不要包含凭据、查询参数或片段。'); };
  if (typeof raw !== 'string' || raw.length > 4096 || /[\s\\?#\x00-\x1f\x7f]/.test(raw) ||
      !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?(?:\/|$)/i.test(raw)) invalid();
  let url;
  try { url = new URL(raw); } catch { invalid(); }
  if (url.username || url.password || url.port === '0') invalid();
  return url;
}

module.exports = { browserUrl };
