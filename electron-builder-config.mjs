// App is tagged with a .mjs extension to allow
import path from 'path';
import { fileURLToPath } from 'url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
// const root = path.join(dirname, '..', '..');
const root = dirname; // redundant, but is meant to keep with the previous line
const buildDirPath = path.join(root, 'dist_electron', 'build');
const packageDirPath = path.join(root, 'dist_electron', 'bundled');

// CI checks that every installer builds but throws the files away, so it skips
// the slow compression. Releases (release.yml) never set this.
const fastBuild = process.env.LEDRA_FAST_BUILD === '1';

/**
 * Packages used only by the window (or by nothing: the Node halves of
 * transformers.js and pdf.js). Vite has already put what the window needs in
 * src/, so a second copy would only add about 500 MB to the app.
 */
const bundledPackages = [
  '@huggingface',
  '@img',
  '@napi-rs',
  '@tesseract.js-data',
  'onnxruntime-node',
  'onnxruntime-web',
  'pdfjs-dist',
  'sharp',
  'tesseract.js',
  'tesseract.js-core',
];

const appBuilderConfig = {
  ...(fastBuild
    ? {
        compression: 'store',
        deb: { compression: 'gz', fpm: ['--deb-compression-level', '1'] },
      }
    : {}),
  productName: 'Ledra',
  appId: 'io.github.codehamster69.ledra',
  artifactName: '${productName}-v${version}-${os}-${arch}.${ext}',
  npmRebuild: false, // better-sqlite3 ships Node-API binaries for each target.
  asarUnpack: '**/*.node',
  // The installed app can't be started as plain Node or with a debugger
  // attached, either of which would run any code under Ledra's name.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
  },
  extraResources: [
    { from: 'translations', to: '../translations' },
    { from: 'templates', to: '../templates' },
    // LICENSE, NOTICE and third-party notices as plain files beside the app.
    { from: 'dist_electron/build/src/legal', to: '../legal' },
  ],
  files: [
    '**',
    ...bundledPackages.map((name) => `!**/node_modules/${name}/**`),
  ],
  extends: null,
  directories: {
    output: packageDirPath,
    app: buildDirPath,
  },
  mac: {
    type: 'distribution',
    artifactName: '${productName}-v${version}-mac-${arch}.${ext}',
    category: 'public.app-category.finance',
    icon: 'build/icon.icns',
    // Without a Developer ID, LEDRA_ADHOC_SIGN=1 (release workflow) ad-hoc
    // signs the app so it launches on Apple silicon. Users still see a
    // Gatekeeper warning once; see the Download page.
    ...(process.env.LEDRA_ADHOC_SIGN === '1' ? { identity: '-' } : {}),
    hardenedRuntime: true,
    gatekeeperAssess: false,
    darkModeSupport: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    extendInfo: {
      NSMicrophoneUsageDescription:
        'Ledra uses the microphone for Voice Entry. Speech is recognised on this Mac and never uploaded.',
    },
    publish: ['github'],
  },
  win: {
    artifactName: '${productName}-v${version}-windows-${arch}.${ext}',
    signExts: ['.dll'],
    icon: 'build/icon.ico',
    publish: ['github'],
    target: [
      {
        target: 'nsis',
        arch: ['x64'],
      },
      {
        target: 'portable',
        arch: ['x64'],
      },
    ],
  },
  // The installer and the portable app need different names, or one
  // overwrites the other in the release.
  portable: {
    artifactName: '${productName}-v${version}-windows-${arch}-portable.${ext}',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    installerIcon: 'build/installerIcon.ico',
    uninstallerIcon: 'build/uninstallerIcon.ico',
    publish: ['github'],
  },
  linux: {
    icon: 'build/icons',
    artifactName: '${productName}-v${version}-linux-${arch}.${ext}',
    category: 'Finance',
    maintainer:
      'Ledra contributors <175239922+codehamster69@users.noreply.github.com>',
    publish: ['github'],
    target: [
      {
        target: 'deb',
        arch: ['x64', 'arm64'],
      },
      {
        target: 'AppImage',
        arch: ['x64'],
      },
      {
        target: 'rpm',
        arch: ['x64', 'arm64'],
      },
    ],
  },
};

export default appBuilderConfig;
