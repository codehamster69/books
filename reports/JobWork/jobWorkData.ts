/**
 * Goods sent to job workers and received back, for Form GST ITC-04.
 *
 * A location whose Job Worker is set is that job worker's premises. A
 * Material Transfer into it sends goods out on a delivery challan (the
 * movement); a transfer out of it brings them back. Receipts are matched to
 * the oldest goods sent of the same item (first in, first out), which gives
 * the original challan ITC-04 asks for and how long goods have been away.
 * Inputs not back within a year (capital goods: three) are treated as
 * supplied by law, so those are flagged.
 */
import type { Fyo } from 'fyo';
import { ModelNameEnum } from 'models/types';

export interface JobWorkSent {
  challan: string;
  date: string;
  jobWorker: string;
  gstin: string;
  item: string;
  hsn: string;
  unit: string;
  quantity: number;
  value: number;
}

export interface JobWorkReceived {
  challan: string;
  date: string;
  jobWorker: string;
  gstin: string;
  item: string;
  unit: string;
  quantity: number;
  /** The challan the goods went out on */
  originalChallan: string;
  originalDate: string;
}

export interface JobWorkPending {
  jobWorker: string;
  item: string;
  challan: string;
  date: string;
  quantity: number;
  /** Days away at the end of the period */
  days: number;
  /** Past the one year (inputs) or three years (capital goods) limit */
  overdue: boolean;
}

export interface JobWorkData {
  sent: JobWorkSent[];
  received: JobWorkReceived[];
  pending: JobWorkPending[];
}

const day = (value: unknown) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value ?? '').slice(0, 10);
const round = (value: number) => Math.round(value * 1e6) / 1e6 || 0;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export async function getJobWork(
  fyo: Fyo,
  options: { fromDate: string; toDate: string }
): Promise<JobWorkData> {
  const locations = (await fyo.db.getAllRaw(ModelNameEnum.Location, {
    fields: ['name', 'jobWorker'],
  })) as { name: string; jobWorker: string | null }[];
  const workerAt = new Map(
    locations
      .filter((l) => l.jobWorker)
      .map((l) => [l.name, String(l.jobWorker)])
  );
  const empty: JobWorkData = { sent: [], received: [], pending: [] };
  if (!workerAt.size) {
    return empty;
  }

  const movements = (await fyo.db.getAllRaw(ModelNameEnum.StockMovement, {
    fields: ['name', 'date'],
    filters: {
      submitted: true,
      cancelled: false,
      movementType: 'MaterialTransfer',
    },
  })) as { name: string; date: string }[];
  const dateOf = new Map(movements.map((m) => [m.name, day(m.date)]));
  if (!dateOf.size) {
    return empty;
  }
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.StockMovementItem, {
    fields: [
      'parent',
      'item',
      'fromLocation',
      'toLocation',
      'quantity',
      'amount',
      'unit',
    ],
    filters: { parent: ['in', [...dateOf.keys()]] },
  })) as {
    parent: string;
    item: string;
    fromLocation: string | null;
    toLocation: string | null;
    quantity: number;
    amount: string | number;
    unit: string | null;
  }[];

  const workers = [...new Set(workerAt.values())];
  const parties = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'gstin'],
    filters: { name: ['in', workers] },
  });
  const gstinOf = new Map(
    parties.map((p) => [String(p.name), String(p.gstin ?? '')])
  );
  const items = await fyo.db.getAllRaw(ModelNameEnum.Item, {
    fields: ['name', 'hsnCode'],
    filters: { name: ['in', [...new Set(rows.map((r) => r.item))]] },
  });
  const hsnOf = new Map(
    items.map((i) => [String(i.name), String(i.hsnCode ?? '')])
  );
  const assetAccounts = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { rootType: 'Asset' },
      })
    ).map((a) => String(a.name))
  );
  const itemAccounts = new Map(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Item, {
        fields: ['name', 'expenseAccount'],
      })
    ).map((i) => [String(i.name), String(i.expenseAccount ?? '')])
  );
  // Capital goods are items bought into an asset account.
  const isCapital = (item: string) =>
    assetAccounts.has(itemAccounts.get(item) ?? '');

  // Everything up to the period end, oldest first, sends before receipts
  // on the same day.
  const events = rows
    .map((row) => ({
      ...row,
      date: dateOf.get(row.parent)!,
      sentTo: row.toLocation ? workerAt.get(row.toLocation) : undefined,
      backFrom: row.fromLocation ? workerAt.get(row.fromLocation) : undefined,
    }))
    .filter((e) => (e.sentTo || e.backFrom) && e.date <= options.toDate)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        Number(!!a.backFrom) - Number(!!b.backFrom) ||
        a.parent.localeCompare(b.parent)
    );

  const queues = new Map<
    string,
    { challan: string; date: string; quantity: number }[]
  >();
  const data: JobWorkData = { sent: [], received: [], pending: [] };
  const inPeriod = (date: string) => date >= options.fromDate;

  for (const event of events) {
    const quantity = Math.abs(Number(event.quantity) || 0);
    const unit = String(event.unit ?? '');
    if (event.sentTo && event.backFrom) {
      continue; // moved between two job workers: not a send or a return
    }
    if (event.sentTo) {
      const key = `${event.sentTo}\u0000${event.item}`;
      const queue = queues.get(key) ?? [];
      queue.push({ challan: event.parent, date: event.date, quantity });
      queues.set(key, queue);
      if (inPeriod(event.date)) {
        data.sent.push({
          challan: event.parent,
          date: event.date,
          jobWorker: event.sentTo,
          gstin: gstinOf.get(event.sentTo) ?? '',
          item: event.item,
          hsn: hsnOf.get(event.item) ?? '',
          unit,
          quantity,
          value: fyo.pesa(event.amount ?? 0).float,
        });
      }
      continue;
    }

    const worker = event.backFrom!;
    const queue = queues.get(`${worker}\u0000${event.item}`) ?? [];
    let left = quantity;
    while (left > 0 && queue.length) {
      const oldest = queue[0];
      const used = Math.min(left, oldest.quantity);
      if (inPeriod(event.date)) {
        data.received.push({
          challan: event.parent,
          date: event.date,
          jobWorker: worker,
          gstin: gstinOf.get(worker) ?? '',
          item: event.item,
          unit,
          quantity: round(used),
          originalChallan: oldest.challan,
          originalDate: oldest.date,
        });
      }
      oldest.quantity = round(oldest.quantity - used);
      left = round(left - used);
      if (oldest.quantity <= 0) {
        queue.shift();
      }
    }
  }

  for (const [key, queue] of queues) {
    const [jobWorker, item] = key.split('\u0000');
    for (const lot of queue) {
      const days = daysBetween(lot.date, options.toDate);
      data.pending.push({
        jobWorker,
        item,
        challan: lot.challan,
        date: lot.date,
        quantity: lot.quantity,
        days,
        overdue: days > (isCapital(item) ? 3 * 365 : 365),
      });
    }
  }
  data.pending.sort(
    (a, b) => a.date.localeCompare(b.date) || a.item.localeCompare(b.item)
  );
  return data;
}
