import DatabaseCore from 'backend/database/core';
import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { importTallyMasters } from './importMasters';
import type { TallyImportResult } from './importMasters';
import { importTallyVouchers } from './importVouchers';
import type { TallyVoucherImportResult } from './importVouchers';
import type { TallyMasters } from './masters';
import { reconcileTally } from './reconcileTally';
import type { TallyVoucher } from './vouchers';

interface TallyImportRun {
  masters: TallyImportResult;
  vouchers: TallyVoucherImportResult;
  reconciliation: Awaited<ReturnType<typeof reconcileTally>>;
}

class PreviewRollback extends Error {
  constructor(readonly result: TallyImportRun) {
    super('Roll back Tally preview');
  }
}

export async function runTallyImport(
  db: DatabaseCore,
  masters: TallyMasters,
  vouchers: TallyVoucher[],
  options: { preview: boolean; toDate: string; user: string }
): Promise<TallyImportRun> {
  if (!db.knex) {
    throw new Error('No company database is open');
  }

  const { models, getRegionalModels } = await import('models/index');
  try {
    return await db.knex.transaction(async (trx) => {
      const scopedDb = new DatabaseCore(db.dbPath);
      scopedDb.knex = trx;
      scopedDb.setSchemaMap(db.schemaMap);

      class ScopedDatabaseManager extends DatabaseManager {
        db = scopedDb;
      }

      // Use independent model caches and keep every database call on trx.
      const fyo = new Fyo({
        DatabaseDemux: ScopedDatabaseManager,
        isElectron: false,
      });
      const [countryCode] = await scopedDb.getSingleValues({
        parent: 'SystemSettings',
        fieldname: 'countryCode',
      });
      await fyo.initializeAndRegister(
        models,
        await getRegionalModels(String(countryCode?.value ?? 'in'))
      );
      fyo.auth.user = options.user;
      for (const schema of Object.values(fyo.schemaMap)) {
        if (schema?.isSingle && schema.name !== 'SetupWizard') {
          await fyo.doc.getDoc(schema.name);
        }
      }

      const masterResult = await importTallyMasters(fyo, masters);
      const voucherResult = await importTallyVouchers(fyo, vouchers, {
        mapping: masterResult,
      });
      const reconciliation = await reconcileTally(fyo, masters, vouchers, {
        toDate: options.toDate,
        mapping: masterResult,
      });
      const result = {
        masters: masterResult,
        vouchers: voucherResult,
        reconciliation,
      };
      if (options.preview) {
        throw new PreviewRollback(result);
      }
      return result;
    });
  } catch (error) {
    if (error instanceof PreviewRollback) {
      return error.result;
    }
    throw error;
  }
}
