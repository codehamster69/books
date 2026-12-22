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
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dirname, '..');
const { version } = createRequire(import.meta.url)('../package.json');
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

test('hide and show the menu, see the version, check for updates', async () => {
  const testRoot = await mkdtemp(path.join(tmpdir(), 'ledra-uitest-'));
  // An update server of our own. It lists `latest` but has no installer to
  // download. Without `latest` it doesn't answer.
  let latest = '99.0.0';
  const server = createServer((request, response) => {
    if (!latest) {
      request.socket.destroy();
    } else if (request.url.startsWith('/latest-linux.yml')) {
      response.end(
        `version: ${latest}\npath: Ledra.AppImage\nsha512: abc\n` +
          `files:\n  - url: Ledra.AppImage\n    sha512: abc\n    size: 1\n`
      );
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await writeFile(
    path.join(testRoot, 'app-update.yml'),
    `provider: generic\nurl: http://127.0.0.1:${server.address().port}\n` +
      `updaterCacheDirName: ledra-uitest\n`
  );
  const { electronApp, window } = await launch(
    testRoot,
    `process.env.APPIMAGE = ${JSON.stringify(path.join(testRoot, 'app'))};
Object.defineProperty(process, 'resourcesPath', {
  value: ${JSON.stringify(testRoot)},
});
app.setVersion(${JSON.stringify(version)});
global.dialogs = [];
dialog.showMessageBox = async (options) => {
  global.dialogs.push(options.message);
  return { response: 1 };
};`
  );
  const shot = async (name) => {
    if (process.env.SHOTS) {
      await window.waitForTimeout(400);
      await window.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
    }
  };

  try {
    // The version is shown before any company is open.
    await window.getByTestId('about').waitFor();
    await shot('welcome');
    await createCompany(window);

    const company = window.getByTestId('company-name');
    const show = window.getByTestId('show-sidebar');
    assert.equal(await show.count(), 0);
    await shot('menu-shown');
    await window.getByTestId('hide-sidebar').click();
    await company.waitFor({ state: 'hidden' });
    await shot('menu-hidden');
    for (const route of ['/list/SalesInvoice', '/report/GeneralLedger']) {
      await window.evaluate((to) => {
        window.location.hash = to;
      }, route);
      await window.waitForTimeout(500);
      const box = await show.filter({ visible: true }).boundingBox();
      assert.ok(box && box.x < 120 && box.y < 80, `button on ${route}`);
    }
    await show.filter({ visible: true }).click();
    await company.waitFor();

    // Only an installed app looks for updates.
    await electronApp.evaluate(({ app }) => {
      Object.defineProperty(app, 'isPackaged', { value: true });
    });
    await window.getByTestId('about').click();
    await window.getByText(`Version ${version}`, { exact: true }).waitFor();
    const check = window.getByTestId('check-updates');
    const expectStatus = (hasText) =>
      window.getByTestId('update-status').filter({ hasText }).waitFor();

    // Linux and Windows download by themselves, and say so if that fails.
    await check.click();
    await expectStatus('Version 99.0.0 is being downloaded');
    for (let i = 0; i < 100; i += 1) {
      const count = await electronApp.evaluate(() => global.dialogs.length);
      if (count) break;
      await window.waitForTimeout(100);
    }
    assert.deepEqual(await electronApp.evaluate(() => global.dialogs), [
      'Ledra could not update itself',
    ]);

    // A Mac is sent to the download page, never to the installer.
    await electronApp.evaluate(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
    });
    await check.click();
    await expectStatus('Version 99.0.0 is available');
    await window.getByText('Download', { exact: true }).waitFor();
    await shot('update-available');

    latest = version;
    await check.click();
    await expectStatus('You have the latest version');
    await shot('update-latest');
    await window.keyboard.press('Escape');
    await check.waitFor({ state: 'hidden' });

    // The same from the menu bar, which also starts the check.
    latest = '';
    await electronApp.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu().items.flatMap(
        ({ submenu }) => submenu?.items ?? []
      );
      items.find(({ label }) => label.startsWith('Check for Updates')).click();
    });
    await expectStatus('Could not check for updates');
    assert.equal(await electronApp.evaluate(() => global.dialogs.length), 1);
  } finally {
    await electronApp.close();
    server.close();
    await rm(testRoot, { recursive: true, force: true });
  }
});
