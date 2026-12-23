// The public key comes from the desktop distribution or an operator, never
// from the catalog, its cache, or the renderer. Leave existing catalogs
// explicitly unverified until the official release key has been provisioned.
const { createPublicKey, verify } = require('node:crypto');
const { pluginError } = require('./plugin-package.cjs');

const OFFICIAL_KEY = '';

function pinnedKey(source) {
  if (!source.builtin || source.id !== 'official') return '';
  return OFFICIAL_KEY || process.env.PI_STUDIO_OFFICIAL_PLUGINS_PUBLIC_KEY || '';
}

function verifyRegistry(bytes, signature, pin) {
  let valid = false;
  try {
    const key = createPublicKey(pin);
    valid = key.asymmetricKeyType === 'ed25519' && signature.length === 64 &&
      verify(null, bytes, key, signature);
  } catch { /* Report a single user-facing error for invalid key material. */ }
  if (!valid) throw pluginError('INVALID_SIGNATURE', '官方插件目录签名验证失败，已停止安装');
}

module.exports = { pinnedKey, verifyRegistry };
