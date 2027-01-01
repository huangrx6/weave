const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { Arch } = require('electron-builder');
const { signAsync } = require('@electron/osx-sign');
const { ensurePtyHelpers } = require('../pty/ensure-executable.cjs');
const { ensureBuildIdentity } = require('./build-identity.cjs');

// The ASAR header is prepared before the payload is copied. Editing a source
// during that interval can shift every later entry, even in a signed .app.
// Read with the packager's own ASAR implementation (also for older Windows tags).
function verifyArchive(archive) {
  const builder = createRequire(require.resolve('electron-builder/package.json'));
  const asar = createRequire(builder.resolve('app-builder-lib/package.json'))('@electron/asar');
  try {
    for (const entry of asar.listPackage(archive)) {
      const file = entry.slice(1);
      const stat = asar.statFile(archive, file, false);
      if (stat.files || stat.link || stat.unpacked) continue;
      const { algorithm, hash } = stat.integrity ?? {};
      if (!hash || createHash(algorithm).update(asar.extractFile(archive, file)).digest('hex') !== hash) {
        throw new Error('ASAR integrity mismatch in ' + file + '. Rebuild after source edits finish.');
      }
    }
  } finally {
    asar.uncache(archive);
  }
}
exports.verifyArchive = verifyArchive;

/**
 * Store the identity used by the platform's update feed in the finished app.
 * On macOS, sign the complete bundle with the stable Squirrel.Mac identity.
 */
exports.default = async function preparePackagedApp(context) {
  const platform = context.electronPlatformName;
  if (platform !== 'darwin' && platform !== 'win32') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resources = platform === 'win32'
    ? path.join(context.appOutDir, 'resources')
    : path.join(app, 'Contents', 'Resources');
  verifyArchive(path.join(resources, 'app.asar'));
  const buildIdentity = ensureBuildIdentity(process.cwd());
  fs.writeFileSync(
    path.join(resources, 'pi-studio-build.json'),
    `${JSON.stringify({
      version: context.packager.appInfo.version,
      buildId: buildIdentity.buildId,
      buildNumber: buildIdentity.buildNumber,
      nativeBuildVersion: context.packager.appInfo.buildVersion,
      commit: buildIdentity.commit,
    }, null, 2)}\n`,
  );
  if (platform === 'win32') return;

  const signingIdentity = process.env.PI_STUDIO_CODESIGN_IDENTITY || 'Pi Studio Self Signed';
  const keychain = process.env.PI_STUDIO_SIGNING_KEYCHAIN;
  if (!keychain) {
    throw new Error('PI_STUDIO_SIGNING_KEYCHAIN is required for a signed macOS package.');
  }
  require('../icons/install-mac-icon.cjs').installMacIcon(app);
  ensurePtyHelpers(path.join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty'));

  const targetArch = Arch[context.arch];
  if (targetArch !== 'arm64' && targetArch !== 'x64') {
    throw new Error(`Unsupported macOS helper architecture: ${targetArch ?? context.arch}`);
  }
  const helpersDir = path.join(app, 'Contents', 'Helpers');
  fs.mkdirSync(helpersDir, { recursive: true });
  execFileSync(
    process.execPath,
    [
      path.join(process.cwd(), 'scripts', 'build', 'build-computer-use-helper.mjs'),
      '--out', helpersDir,
      '--arch', targetArch,
      '--force',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        PI_STUDIO_CODESIGN_IDENTITY: signingIdentity,
        PI_STUDIO_SIGNING_KEYCHAIN: keychain,
      },
    },
  );

  await signAsync({
    app,
    identity: signingIdentity,
    keychain,
    platform: 'darwin',
    type: 'development',
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    // Chromium's locale archives are data sealed by the framework signature.
    // Avoid invoking codesign on every .pak again for each framework symlink.
    ignore: /\/Electron Framework\.framework\/(?:Versions\/[^/]+\/)?Resources\/[^/]+\.lproj\/locale\.pak$/,
    strictVerify: false,
    timestamp: 'none',
    optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
  });
};
