import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import test from 'tape';
import { getDefaultMetaFieldValueMap } from '../../helpers';
import { DatabaseManager } from '../manager';

const retailSetting = {
  parent: 'AccountingSettings',
  fieldname: 'showRetailFeatures',
};

async function withCompanyDatabase(
  run: (dbPath: string, dm: DatabaseManager) => Promise<void>
) {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'ledra-retail-patches-'));
  const dm = new DatabaseManager();
  try {
    await run(path.join(tempDir, 'company.db'), dm);
  } finally {
    await dm.db?.close();
    await rm(tempDir, { recursive: true, force: true });
  }
}

test('retail visibility defaults off in a new company', async (t) => {
  await withCompanyDatabase(async (dbPath, dm) => {
    await dm.createNewDatabase(dbPath, 'in');
    const [setting] = await dm.db!.getSingleValues(retailSetting);
    t.equal(Number(setting?.value), 0);
  });
});

test('an upgrade preserves access to existing retail records and respects a later opt-out', async (t) => {
  await withCompanyDatabase(async (dbPath, dm) => {
    await dm._connect(dbPath, 'in');
    await dm.db!.migrate();
    const knex = dm.db!.knex!;
    await knex('SingleValue').where(retailSetting).delete();
    await dm.db!.update('SystemSettings', { version: '0.37.0' });
    await knex('Lead').insert({
      ...getDefaultMetaFieldValueMap(),
      name: 'existing-lead',
      status: 'Open',
    });

    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    const upgraded = dm.db!.knex!;
    const [setting] = await dm.db!.getSingleValues(retailSetting);
    t.equal(Number(setting?.value), 1, 'historical records enable visibility');
    t.ok(await upgraded('Lead').where({ name: 'existing-lead' }).first());

    await dm.db!.update('AccountingSettings', { showRetailFeatures: 0 });
    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    const [optedOut] = await dm.db!.getSingleValues(retailSetting);
    t.equal(Number(optedOut?.value), 0, 'opt-out persists on reconnect');
  });
});

test('an upgrade preserves visibility for a previously enabled retail feature', async (t) => {
  await withCompanyDatabase(async (dbPath, dm) => {
    await dm._connect(dbPath, 'in');
    await dm.db!.migrate();
    await dm.db!.knex!('SingleValue').where(retailSetting).delete();
    await dm.db!.update('SystemSettings', { version: '0.37.0' });
    await dm.db!.update('InventorySettings', { enablePointOfSale: 1 });

    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    const [setting] = await dm.db!.getSingleValues(retailSetting);
    t.equal(Number(setting?.value), 1);
  });
});

test('special allowance of older books moves to the 50% test', async (t) => {
  await withCompanyDatabase(async (dbPath, dm) => {
    await dm.createNewDatabase(dbPath, 'in');
    const name = 'Special Allowance';
    await dm.db!.update('SalaryComponent', { name, wageKind: 'Wages' });
    await dm.db!.delete('PatchRun', 'countSpecialAllowance');
    await dm.db!.update('SystemSettings', { version: '0.41.1' });

    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    const read = async () =>
      (
        await dm.db!.getAll('SalaryComponent', {
          fields: ['wageKind'],
          filters: { name },
        })
      )[0].wageKind;
    t.equal(await read(), 'Allowance');

    await dm.db!.update('SalaryComponent', { name, wageKind: 'Wages' });
    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    t.equal(await read(), 'Wages', 'a later choice of the user is kept');
  });
});

test('older books get the component for arrears of a raise', async (t) => {
  await withCompanyDatabase(async (dbPath, dm) => {
    await dm.createNewDatabase(dbPath, 'in');
    const name = 'Arrears of a Raise';
    await dm.db!.delete('SalaryComponent', name);
    await dm.db!.delete('PatchRun', 'addRaiseArrears');
    await dm.db!.update('SystemSettings', { version: '0.41.2' });

    await dm.call('close');
    await dm.connectToDatabase(dbPath, 'in');
    const [row] = await dm.db!.getAll('SalaryComponent', {
      fields: ['wageKind', 'taxTreatment'],
      filters: { name },
    });
    t.equal(row?.wageKind, 'Not ESI');
    t.equal(row?.taxTreatment, 'Basic');
  });
});
