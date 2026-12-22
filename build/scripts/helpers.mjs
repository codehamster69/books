import fs from 'fs';
import path from 'path';

/**
 * Common ESBuild config used for building main process source
 * code for both dev and production.
 *
 * @param {string} root
 * @returns {import('esbuild').BuildOptions}
 */
export function getMainProcessCommonConfig(root) {
  return {
    entryPoints: [
      path.join(root, 'main.ts'),
      path.join(root, 'main', 'preload.ts'),
    ],
    bundle: true,
    sourcemap: true,
    sourcesContent: false,
    platform: 'node',
    target: 'node24',
    external: ['knex', 'electron', 'better-sqlite3', 'electron-store'],
    plugins: [excludeRendererUI, excludeVendorFromSourceMap],
    write: true,
    // Empty unless set when building: see main/contactMothership.ts and
    // main/offsite.ts (Google Drive backup is hidden without a client id).
    define: Object.fromEntries(
      [
        'LEDRA_ERROR_LOG_URL',
        'LEDRA_TELEMETRY_URL',
        'LEDRA_LOG_TOKEN',
        'LEDRA_GOOGLE_CLIENT_ID',
        'LEDRA_GOOGLE_CLIENT_SECRET',
      ].map((key) => [
        `process.env.${key}`,
        JSON.stringify(process.env[key] ?? ''),
      ])
    ),
  };
}

// Shared models lazily load these modules for renderer interactions.
const excludeRendererUI = {
  name: 'exclude-renderer-ui',
  setup(build) {
    build.onResolve(
      { filter: /^src\/utils\/(interactive|printTemplates|ui)$/ },
      ({ kind }) => (kind === 'dynamic-import' ? { external: true } : null)
    );
  },
};

/**
 * ESBuild plugin used to prevent source maps from being generated for
 * packages inside node_modules, only first-party code source maps
 * are to be included.
 *
 * Note, this is used only for the main process source code.
 *
 * source: https://github.com/evanw/esbuild/issues/1685#issuecomment-944916409
 * @type {import('esbuild').Plugin}
 */
export const excludeVendorFromSourceMap = {
  name: 'excludeVendorFromSourceMap',
  setup(build) {
    build.onLoad({ filter: /node_modules/ }, (args) => {
      if (args.path.endsWith('.json')) {
        return;
      }

      return {
        contents:
          fs.readFileSync(args.path, 'utf8') +
          '\n//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIiJdLCJtYXBwaW5ncyI6IkEifQ==',
        loader: 'default',
      };
    });
  },
};
