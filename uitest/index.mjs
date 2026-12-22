import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dirname, '..');
const appSourcePath = path.join(root, 'dist_electron', 'build', 'main.js');

/** Starts Ledra as if on a computer of its own, with its files in `home`. */
async function launch(home, extraMain = '') {
  await access(appSourcePath);
  const paths = {
    appData: path.join(home, 'app-data'),
    userData: path.join(home, 'profile'),
    sessionData: path.join(home, 'profile'),
    documents: path.join(home, 'Documents'),
  };
  for (const directory of new Set(Object.values(paths))) {
    await mkdir(directory, { recursive: true });
  }

  // Isolate paths before startup reads config or migrates legacy data.
  const entry = path.join(home, 'main.cjs');
  await writeFile(
    entry,
    `const { app, dialog } = require('electron');
for (const [name, directory] of Object.entries(${JSON.stringify(paths)})) {
  app.setPath(name, directory);
}
${extraMain}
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
  const window = await electronApp.firstWindow({ timeout: 60_000 });
  window.setDefaultTimeout(process.env.QUICK ? 15_000 : 60_000);
  return { electronApp, window, documents: paths.documents };
}

async function createCompany(window) {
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
  await expectCompany(window);
}

async function expectCompany(window) {
  const companyName = window.getByTestId('company-name');
  await companyName.waitFor();
  assert.equal(await companyName.innerText(), 'Test Company');
}

test('create a company, back it up to a folder, restore it elsewhere', async () => {
  const testRoot = await mkdtemp(path.join(tmpdir(), 'ledra-uitest-'));
  const backupFolder = path.join(testRoot, 'pendrive');
  await mkdir(backupFolder);
  const pickFolder = `dialog.showOpenDialog = async () => ({
  canceled: false,
  filePaths: [${JSON.stringify(backupFolder)}],
});`;
  const copies = async () =>
    (await readdir(backupFolder, { recursive: true })).filter((name) =>
      name.endsWith('.books.db.enc')
    );

  try {
    const first = await launch(path.join(testRoot, 'first'), pickFolder);
    try {
      const { window } = first;
      await createCompany(window);
      const database = await stat(
        path.join(first.documents, 'Ledra', 'Test Company.books.db')
      );
      assert.ok(database.isFile() && database.size > 0, 'database created');

      // A new company has no backup, so Ledra offers to set one up.
      await window.getByText('Set Up Backup').click();
      const panel = window.getByTestId('offsite-backup');
      await panel.waitFor();
      await panel.getByText('Choose Folder').click();
      await panel.getByText('Safe as of').waitFor();
      await panel.getByText('Set Password').click();
      await window.locator('input[type=password]').first().fill('test-pass-1');
      await window.locator('input[type=password]').last().fill('test-pass-1');
      await window.getByRole('button', { name: 'Save' }).last().click();
      await panel.getByText('locked with your password').waitFor();
      await panel.getByText('Safe as of').waitFor();
      if (process.env.SHOTS) {
        await window.screenshot({ path: `${process.env.SHOTS}/settings.png` });
      }
    } finally {
      await first.electronApp.close();
    }
    assert.ok((await copies()).length > 0, 'copies are in the folder');

    const second = await launch(path.join(testRoot, 'second'), pickFolder);
    try {
      const { window } = second;
      await window.getByTestId('restore-company').click();
      await window.getByTestId('restore-folder').click();
      await window.getByTestId('copy').waitFor();
      const restore = window.getByTestId('restore-submit');
      assert.equal(await restore.isDisabled(), true, 'needs the password');
      await window.locator('input[type=password]').fill('wrong-pass');
      await restore.click();
      await window.getByRole('alert').waitFor();
      if (process.env.SHOTS) {
        await window.screenshot({ path: `${process.env.SHOTS}/restore.png` });
      }
      await window.locator('input[type=password]').fill('test-pass-1');
      await restore.click();
      await expectCompany(window);
      await access(
        path.join(second.documents, 'Ledra', 'Test Company.books.db')
      );
    } finally {
      await second.electronApp.close();
    }
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});
