/**
 * Keeps this window up to date while a company is shared over the LAN: when
 * another computer saves something, open documents that have no unsaved
 * edits here are reloaded, and lists and reports are told to refresh. A
 * document with unsaved edits is left alone; saving it then asks the user
 * to reload, because it was changed elsewhere after it was opened.
 */
import type { Fyo } from 'fyo';
import type { Doc } from 'fyo/model/doc';
import type { LanStatus } from 'main/lan';
import type { BackendResponse } from 'utils/ipc/types';

export type { LanStatus };

export interface LanChangeBatch {
  changes: { schemaName: string; name: string }[];
  reload: boolean;
}

export async function unwrap<T>(response: Promise<BackendResponse>) {
  const { data, error } = await response;
  if (error) {
    throw new Error(error.message);
  }
  return data as T;
}

function cachedDocs(fyo: Fyo, schemaName: string): Doc[] {
  const docMap = fyo.doc.docs.get(schemaName);
  return Object.values(docMap ?? {}).filter((doc): doc is Doc => !!doc);
}

async function refreshDoc(fyo: Fyo, doc: Doc) {
  if (doc.dirty || !doc.name) {
    return;
  }
  const { schemaName, name } = doc;
  if (!doc.schema.isSingle && !(await fyo.db.exists(schemaName, name))) {
    fyo.doc.removeFromCache(schemaName, name);
    return;
  }
  await doc.load();
}

export async function applyLanChanges(fyo: Fyo, batch: LanChangeBatch) {
  const touched = new Map<string, Set<string>>();
  if (batch.reload) {
    // Too much changed to say what: refresh everything that is open.
    const open = Object.keys(fyo.doc.docs).filter(
      (key) => !!fyo.schemaMap[key]
    );
    for (const schemaName of open) {
      touched.set(schemaName, new Set(['']));
    }
  }
  for (const { schemaName, name } of batch.changes) {
    const names = touched.get(schemaName) ?? new Set<string>();
    names.add(name);
    touched.set(schemaName, names);
  }

  for (const [schemaName, names] of touched) {
    const docs = cachedDocs(fyo, schemaName).filter(
      (doc) => names.has('') || names.has(doc.name ?? '')
    );
    for (const doc of docs) {
      await refreshDoc(fyo, doc).catch(() => undefined);
    }
    for (const name of names) {
      await fyo.doc.observer.trigger(`sync:${schemaName}`, name);
      if (name && !fyo.schemaMap[schemaName]?.isSingle) {
        const exists = await fyo.db.exists(schemaName, name).catch(() => true);
        if (!exists) {
          await fyo.db.observer.trigger(`delete:${schemaName}`, name);
        }
      }
    }
  }
}
