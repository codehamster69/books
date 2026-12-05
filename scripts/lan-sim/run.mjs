// Two-PC LAN simulation for Ledra's host/client sharing.
//
// Runs the host and two office computers as separate processes (separate
// memory, real TCP over the machine's network address, not loopback), with
// a proxy between them that adds Wi-Fi-like latency and can cut the
// network. Scenarios: both bill at once; the network drops; the host
// computer crashes and restarts. Afterwards the company file is checked
// directly with SQLite.
//
// Usage: node scripts/lan-sim/run.mjs [hostAddress]   (needs python3)
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
const address =
  process.argv[2] ??
  Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal)?.address ??
  '127.0.0.1';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ledra-lan-'));
const dbPath = path.join(work, 'company.books.db');
const code = 'SIMULATION-CODE-2026';
const HOST_PORT = 47830;
const PROXY_PORT = 47831;
const LATENCY_MS = 60;

function runner(script, args, env = {}) {
  return spawn(path.join(root, 'scripts/runner.sh'), [script, ...args], {
    cwd: root,
    env: { ...process.env, IS_TEST: 'true', ...env },
    // Own process group, so a kill reaches Electron, not just the wrapper.
    detached: true,
  });
}

function lines(child, onLine) {
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      onLine(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
  });
  child.stderr.on('data', (chunk) => {
    if (process.env.LAN_SIM_DEBUG) process.stderr.write(chunk);
  });
}

function startHost() {
  return new Promise((resolve, reject) => {
    const child = runner('scripts/lan-sim/host.ts', [
      dbPath,
      String(HOST_PORT),
      code,
    ]);
    lines(child, (line) => line.startsWith('READY') && resolve(child));
    child.on('exit', (status) => reject(new Error(`host exited ${status}`)));
  });
}

// Latency each way, and a switch that drops every connection.
let networkUp = true;
const sockets = new Set();
const proxy = net.createServer((inbound) => {
  if (!networkUp) return inbound.destroy();
  const outbound = net.connect(HOST_PORT, address);
  sockets.add(inbound).add(outbound);
  const pipe = (from, to) =>
    from.on('data', (chunk) =>
      setTimeout(
        () => networkUp && !to.destroyed && to.write(chunk),
        LATENCY_MS
      )
    );
  pipe(inbound, outbound);
  pipe(outbound, inbound);
  const close = () => {
    inbound.destroy();
    outbound.destroy();
    sockets.delete(inbound);
    sockets.delete(outbound);
  };
  inbound.on('close', close).on('error', close);
  outbound.on('close', close).on('error', close);
});
function cutNetwork(ms) {
  networkUp = false;
  for (const socket of sockets) socket.destroy();
  setTimeout(() => (networkUp = true), ms);
}

function client(id, user, password, count, env = {}) {
  return new Promise((resolve) => {
    const results = [];
    const child = runner(
      'scripts/lan-sim/client.ts',
      [address, String(PROXY_PORT), code, id, user, password, String(count)],
      env
    );
    const signedIn = new Promise((ok) =>
      lines(child, (line) => {
        if (process.env.LAN_SIM_DEBUG) console.error(`[${id}] ${line}`);
        if (line === 'SIGNED_IN') ok();
        else if (line.startsWith('{')) {
          results.push(JSON.parse(line));
          progress++;
        }
      })
    );
    child.on('exit', (status) => {
      if (status && !results.some((r) => r.fatal)) {
        results.push({ fatal: `exited with ${status}` });
      }
      resolve({ id, results });
    });
    client.signedIn = signedIn;
  });
}

function sql(query) {
  return execFileSync('python3', [
    '-I',
    '-c',
    'import sqlite3,sys,json;c=sqlite3.connect(sys.argv[1]);print(json.dumps(c.execute(sys.argv[2]).fetchall()))',
    dbPath,
    query,
  ])
    .toString()
    .trim();
}

function check(scenario, runs) {
  const ok = runs.flatMap((r) =>
    r.results.filter((x) => x.ok).map((x) => x.name)
  );
  const errors = runs.flatMap((r) => r.results.filter((x) => !x.ok));
  const fatal = runs.flatMap((r) => r.results.filter((x) => x.fatal));
  const submitted = JSON.parse(
    sql('select name from SalesInvoice where submitted = 1')
  ).map((r) => r[0]);
  const drafts = JSON.parse(
    sql('select name from SalesInvoice where submitted = 0')
  ).map((r) => r[0]);
  const missing = ok.filter((name) => !submitted.includes(name));
  const ledger = JSON.parse(
    sql(
      'select round(sum(debit) - sum(credit), 2) from AccountingLedgerEntry where reverted = 0'
    )
  )[0][0];
  const debtorsRows = Number(
    JSON.parse(
      sql(
        "select count(*) from AccountingLedgerEntry where account = 'Debtors'"
      )
    )[0][0]
  );
  const integrity = JSON.parse(sql('pragma integrity_check'))[0][0];
  const result = {
    scenario,
    acknowledged: ok.length,
    uniqueNumbers: new Set(ok).size === ok.length,
    errors: errors.length,
    errorKinds: [...new Set(errors.map((e) => e.error.replace(/\d+/g, 'N')))],
    fatal: fatal.map((f) => f.fatal),
    acknowledgedMissingOnHost: missing,
    submittedOnHost: submitted.length,
    draftsOnHost: drafts.length,
    debtorsPostingsEqualSubmitted: debtorsRows === submitted.length,
    ledgerBalanced: Number(ledger) === 0,
    integrity,
  };
  console.log(JSON.stringify(result, null, 2));
  return result;
}

let progress = 0;
async function afterInvoices(n) {
  const start = progress;
  const deadline = Date.now() + 120_000;
  while (progress - start < n) {
    if (Date.now() > deadline) throw new Error('clients made no progress');
    await sleep(200);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(
    `Host address ${address}, latency ${LATENCY_MS} ms each way, files in ${work}`
  );
  let host = await startHost();
  await new Promise((r) => proxy.listen(PROXY_PORT, address, r));
  const results = [];
  const only = process.env.LAN_SIM_SCENARIOS?.split(',');
  const runs = (n) => !only || only.includes(String(n));

  // 1. Both computers bill at once.
  if (runs(1))
    results.push(
      check(
        'both bill at once',
        await Promise.all([
          client('pc1', 'clerk1', 'clerk-pass-1', 15),
          client('pc2', 'clerk2', 'clerk-pass-2', 15),
        ])
      )
    );

  // 2. The network drops for 5 seconds in the middle.
  if (runs(2)) {
    const runs = Promise.all([
      client('pc1', 'clerk1', 'clerk-pass-1', 25),
      client('pc2', 'clerk2', 'clerk-pass-2', 25),
    ]);
    await afterInvoices(10);
    cutNetwork(5000);
    results.push(check('network drops for 5 s', await runs));
  }

  // 3. The host computer crashes (power cut) and comes back.
  if (runs(3)) {
    const runs = Promise.all([
      client('pc1', 'clerk1', 'clerk-pass-1', 25),
      client('pc2', 'clerk2', 'clerk-pass-2', 25),
    ]);
    await afterInvoices(10);
    process.kill(-host.pid, 'SIGKILL');
    await sleep(4000);
    host = await startHost();
    results.push(check('host crashes and restarts', await runs));
  }

  // 4. After the host restarts, a computer that does not sign in again is
  // refused with "Sign in to ..." (open this company, change the books),
  // the message the app
  // answers by going back to its sign-in screen (isLanSessionLost).
  if (runs(4)) {
    const run = client('pc3', 'clerk1', 'clerk-pass-1', 30, {
      LAN_SIM_RELOGIN: '0',
    });
    await afterInvoices(2);
    process.kill(-host.pid, 'SIGKILL');
    await sleep(3000);
    host = await startHost();
    const result = check('host restarts, no sign-in again', [await run]);
    result.signInAsked = result.errorKinds.some((e) =>
      /^Sign in (to |first)/.test(e)
    );
    console.log(`signInAsked: ${result.signInAsked}`);
    results.push(result);
  }

  process.kill(-host.pid, 'SIGTERM');
  proxy.close();
  const failed = results.filter(
    (r) =>
      !r.uniqueNumbers ||
      r.acknowledgedMissingOnHost.length ||
      !r.ledgerBalanced ||
      !r.debtorsPostingsEqualSubmitted ||
      r.integrity !== 'ok' ||
      r.signInAsked === false ||
      r.fatal.length
  );
  console.log(
    failed.length
      ? `FAILED: ${failed.map((r) => r.scenario)}`
      : 'ALL CHECKS PASSED'
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
