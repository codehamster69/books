import { emitMainProcessError, getDefaultMetaFieldValueMap } from '../helpers';
import { DatabaseManager } from './manager';
import { FieldValueMap, Patch } from './types';

export async function runPatches(
  patches: Patch[],
  dm: DatabaseManager,
  version: string
) {
  const list: { name: string; success: boolean }[] = [];
  for (const patch of patches) {
    const success = await runPatch(patch, dm, version);
    list.push({ name: patch.name, success });
  }
  return list;
}

async function runPatch(
  patch: Patch,
  dm: DatabaseManager,
  version: string
): Promise<boolean> {
  try {
    await patch.patch.execute(dm);
  } catch (error) {
    if (error instanceof Error) {
      error.message = `Patch Failed: ${patch.name}\n${error.message}`;
      emitMainProcessError(error, { patchName: patch.name, notifyUser: false });
    }
    await makeEntry(patch.name, version, true, dm);
    if (patch.beforeAuditOnly) {
      throw error;
    }
    return false;
  }

  await makeEntry(patch.name, version, false, dm);
  return true;
}

async function makeEntry(
  patchName: string,
  version: string,
  failed: boolean,
  dm: DatabaseManager
) {
  const defaultFieldValueMap = getDefaultMetaFieldValueMap() as FieldValueMap;

  defaultFieldValueMap.name = patchName;
  defaultFieldValueMap.failed = failed;
  defaultFieldValueMap.version = version;

  try {
    const db = dm.db!;
    if (await db.exists('PatchRun', patchName)) {
      await db.update('PatchRun', {
        name: patchName,
        failed,
        version,
        modified: defaultFieldValueMap.modified,
        modifiedBy: defaultFieldValueMap.modifiedBy,
      });
    } else {
      await db.insert('PatchRun', defaultFieldValueMap);
    }
  } catch {
    /**
     * Error is thrown if PatchRun table hasn't been migrated.
     * In this case, PatchRun will migrated post pre-migration-patches
     * are run and rerun the patch.
     */
    return;
  }
}
