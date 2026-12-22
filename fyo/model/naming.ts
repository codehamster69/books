import { Fyo } from 'fyo';
import NumberSeries from 'fyo/models/NumberSeries';
import { DEFAULT_SERIES_START } from 'fyo/utils/consts';
import { BaseError, ConflictError } from 'fyo/utils/errors';
import { getRandomString } from 'utils';
import { Doc } from './doc';

export function isNameAutoSet(schemaName: string, fyo: Fyo): boolean {
  const schema = fyo.schemaMap[schemaName]!;
  if (schema.naming === 'manual') {
    return false;
  }

  if (schema.naming === 'autoincrement') {
    return true;
  }

  if (schema.naming === 'random') {
    return true;
  }

  const numberSeries = fyo.getField(schema.name, 'numberSeries');
  if (numberSeries) {
    return true;
  }

  return false;
}

export async function setName(doc: Doc, fyo: Fyo) {
  if (doc.schema.naming === 'manual') {
    return await replaceTakenTemporaryName(doc, fyo);
  }

  if (doc.schema.naming === 'autoincrement') {
    return (doc.name = await getNextId(doc.schemaName, fyo));
  }

  if (doc.numberSeries !== undefined) {
    return (doc.name = await getSeriesNext(
      doc.numberSeries as string,
      doc.schemaName,
      fyo
    ));
  }

  // name === schemaName for Single
  if (doc.schema.isSingle) {
    return (doc.name = doc.schemaName);
  }

  // Assign a random name by default
  if (!doc.name) {
    doc.name = getRandomString();
  }

  return doc.name;
}

/**
 * "New Address 01" starts again from 01 every time the app opens, so an
 * entry saved without typing a name must not reuse one saved earlier.
 */
async function replaceTakenTemporaryName(doc: Doc, fyo: Fyo) {
  while (
    doc.name &&
    fyo.doc.isTemporaryName(doc.name, doc.schema) &&
    (await fyo.db.exists(doc.schemaName, doc.name))
  ) {
    doc.name = fyo.doc.getTemporaryName(doc.schema);
  }
}

export async function getNextId(schemaName: string, fyo: Fyo): Promise<string> {
  const lastInserted = await fyo.db.getLastInserted(schemaName);
  return String(lastInserted + 1).padStart(9, '0');
}

export async function getSeriesNext(
  prefix: string,
  schemaName: string,
  fyo: Fyo
) {
  let series: NumberSeries;

  try {
    series = (await fyo.doc.getDoc('NumberSeries', prefix)) as NumberSeries;
  } catch (e) {
    const { statusCode } = e as BaseError;
    if (!statusCode || statusCode !== 404) {
      throw e;
    }

    await createNumberSeries(prefix, schemaName, DEFAULT_SERIES_START, fyo);
    series = (await fyo.doc.getDoc('NumberSeries', prefix)) as NumberSeries;
  }

  // Another computer sharing the company may have used numbers since this
  // copy was loaded, so start from the stored value and try again if it
  // moves on while this one is being saved. Numbers from this window are
  // taken one at a time, as they all share the one cached series.
  return await withSeriesLock(fyo, prefix, async () => {
    for (let attempt = 0; ; attempt++) {
      await series.load();
      try {
        return await series.next(schemaName);
      } catch (error) {
        if (!(error instanceof ConflictError) || attempt >= 9) {
          throw error;
        }
      }
    }
  });
}

const seriesLocks = new WeakMap<Fyo, Map<string, Promise<unknown>>>();

function withSeriesLock<T>(
  fyo: Fyo,
  prefix: string,
  operation: () => Promise<T>
): Promise<T> {
  let locks = seriesLocks.get(fyo);
  if (!locks) {
    locks = new Map();
    seriesLocks.set(fyo, locks);
  }
  const previous = locks.get(prefix) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  locks.set(
    prefix,
    result.catch(() => undefined)
  );
  return result;
}

export async function createNumberSeries(
  prefix: string,
  referenceType: string,
  start: number,
  fyo: Fyo
) {
  const exists = await fyo.db.exists('NumberSeries', prefix);
  if (exists) {
    return;
  }

  const series = fyo.doc.getNewDoc('NumberSeries', {
    name: prefix,
    start,
    referenceType,
  });

  await series.sync();
}
