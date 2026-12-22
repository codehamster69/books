/**
 * Single source of truth for product branding. Importable from the main
 * process, the renderer and tests.
 */
export const PRODUCT_NAME = 'Ledra';
export const REPO_OWNER = 'codehamster69';
export const REPO_NAME = 'books';
export const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
export const DOCS_URL = 'https://ledra.hokora.xyz/docs';
export const ISSUES_URL = `${REPO_URL}/issues`;
/** Where people download installers; also where unsigned Mac builds update from. */
export const DOWNLOAD_URL = 'https://ledra.hokora.xyz/download';

/**
 * Names used by the upstream project, kept only so that existing user data
 * (settings, database folder) can be found after the rename.
 */
export const LEGACY_PRODUCT_NAME = 'Frappe Books';
