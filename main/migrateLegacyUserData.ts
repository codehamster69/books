/**
 * Renaming the product changes Electron's `userData` directory. On first
 * launch, if the new directory has no config.json but the legacy
 * ("Frappe Books") one has, it is copied over so that recent files, language
 * etc. carry over. The legacy directory is never modified.
 *
 * This module must be imported before anything that instantiates
 * `electron-store` (utils/config.ts) since that reads config.json eagerly.
 */
import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { LEGACY_PRODUCT_NAME } from '../utils/brand';

export function migrateLegacyUserData() {
  try {
    const userData = app.getPath('userData');
    const configPath = path.join(userData, 'config.json');
    const legacyConfigPath = path.join(
      app.getPath('appData'),
      LEGACY_PRODUCT_NAME,
      'config.json'
    );

    if (
      path.resolve(configPath) === path.resolve(legacyConfigPath) ||
      fs.existsSync(configPath) ||
      !fs.existsSync(legacyConfigPath)
    ) {
      return;
    }

    fs.mkdirSync(userData, { recursive: true });
    fs.copyFileSync(legacyConfigPath, configPath);
  } catch {
    // Migration is best effort, the app works with a fresh config.
  }
}

migrateLegacyUserData();
