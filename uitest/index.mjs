import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dirname, '..');
const appSourcePath = path.join(root, 'dist_electron', 'build', 'main.js');

test('create a company in a fresh Ledra profile', async () => {
  await access(appSourcePath);

  const testRoot = await mkdtemp(path.join(tmpdir(), 'ledra-uitest-'));
  const paths = {
    appData: path.join(testRoot, 'app-data'),
    userData: path.join(testRoot, 'profile'),
    sessionData: path.join(testRoot, 'profile'),
    documents: path.join(testRoot, 'Documents'),
  };
  const entry = path.join(testRoot, 'main.cjs');

  try {
    for (const directory of new Set(Object.values(paths))) {
      await mkdir(directory);
    }

    // Isolate paths before startup reads config or migrates legacy data.
    await writeFile(
      entry,
      `const { app } = require('electron');
for (const [name, directory] of Object.entries(${JSON.stringify(paths)})) {
  app.setPath(name, directory);
}
require(${JSON.stringify(appSourcePath)});
`
    );

    // Linux CI runners cannot use Chromium's setuid sandbox.
    const sandbox =
      process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [];
    const electronApp = await _electron.launch({
      args: [`--user-data-dir=${paths.userData}`, entry, ...sandbox],
      env: { ...process.env, NODE_ENV: 'production', IS_TEST: 'true' },
    });

    try {
      const window = await electronApp.firstWindow({ timeout: 60_000 });
      window.setDefaultTimeout(60_000);

      const createNew = window.getByTestId('create-new-file');
      await createNew.waitFor();
      assert.equal(await window.title(), 'Ledra');
      await createNew.click();

      const submit = window.getByTestId('submit-button');
      await submit.waitFor();
      assert.equal(await submit.isDisabled(), true);

      await window.getByPlaceholder('Company Name').fill('Test Company');
      await window.getByPlaceholder('John Doe').fill('Test Owner');
      await window.getByPlaceholder('john@doe.com').fill('test@example.com');

      const country = window.getByPlaceholder('Select Country');
      await country.fill('India');
      await country.blur();

      const bankName = window.getByPlaceholder('Prime Bank');
      await bankName.fill('Test Bank');
      await bankName.blur();

      await submit.click();
      const companyName = window.getByTestId('company-name');
      await companyName.waitFor();
      assert.equal(await companyName.innerText(), 'Test Company');

      const database = await stat(
        path.join(paths.documents, 'Ledra', 'Test Company.books.db')
      );
      assert.ok(database.isFile() && database.size > 0, 'database created');
    } finally {
      await electronApp.close();
    }
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});
