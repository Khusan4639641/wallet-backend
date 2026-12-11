import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import {
  assertLedgerBalances,
  assertSafeRejections,
} from './ledger-assertions.mjs';

const evidence = [];
let database;
let connectionString;
let endpoints;
let evidenceFilename = 'e2e-results.json';
const databaseName = 'wallet_regression_test';

export async function connectTestDatabase() {
  connectionString = process.env.WALLET_TEST_DATABASE_URL;
  const url = new URL(connectionString);
  assert.equal(process.env.WALLET_MANAGED_RUN, '1');
  assert.equal(process.env.WALLET_TEST_DATABASE_NAME, databaseName);
  assert.ok(process.env.WALLET_TEST_RUN_ID);
  const dbInfo = JSON.parse(
    execFileSync('docker', [
      'inspect',
      process.env.WALLET_TEST_DB_CONTAINER,
    ]).toString(),
  )[0];
  assert.equal(
    dbInfo.Config.Labels['wallet.test.run'],
    process.env.WALLET_TEST_RUN_ID,
  );
  assert.equal(url.pathname, `/${databaseName}`);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  endpoints = JSON.parse(process.env.WALLET_TEST_ENDPOINTS);
  const replicas = JSON.parse(process.env.WALLET_TEST_REPLICAS);
  assert.equal(endpoints.length, 2);
  assert.equal(replicas.length, 2);
  assert.equal(new Set(replicas).size, 2);
  assert.equal(new Set(endpoints).size, 2);
  for (const endpoint of endpoints) {
    const address = new URL(endpoint);
    assert.equal(address.protocol, 'http:');
    assert.ok(['127.0.0.1', 'localhost'].includes(address.hostname));
  }
  assert.ok(process.env.WALLET_TEST_DB_CONTAINER);
  database = new Client({ connectionString });
  await database.connect();
  const identity = await assertTestDatabase();
  const replicaIdentities = [];
  for (const [index, replica] of replicas.entries()) {
    refreshReplicaEndpoint(index);
    const script = `
      const {Client} = await import('pg');
      const url = new URL(process.env.DATABASE_URL);
      if(url.hostname !== ${JSON.stringify(process.env.WALLET_TEST_DB_CONTAINER)} ||
         url.pathname !== ${JSON.stringify('/' + databaseName)}) throw Error('Unsafe replica URL');
      const client = new Client({connectionString:process.env.DATABASE_URL});
      await client.connect();
      const result = await client.query("SELECT current_database() database, system_identifier::text FROM pg_control_system()");
      console.log(JSON.stringify({host:url.hostname, ...result.rows[0]}));
      await client.end();`;
    const result = JSON.parse(
      execFileSync('docker', [
        'exec',
        replica,
        'node',
        '--input-type=module',
        '-e',
        script,
      ]).toString(),
    );
    assert.equal(result.database, databaseName);
    assert.equal(result.system_identifier, identity.system_identifier);
    replicaIdentities.push(result);
  }
  saveEvidence('replica-identities', replicaIdentities);
}

export async function assertTestDatabase(client = database) {
  const result = await client.query(
    'SELECT current_database() database, system_identifier::text FROM pg_control_system()',
  );
  assert.equal(result.rows[0].database, databaseName);
  return result.rows[0];
}

export async function closeTestDatabase() {
  await database?.end();
}

export function newTestClient() {
  return new Client({ connectionString });
}

export function refreshReplicaEndpoint(index) {
  const name = JSON.parse(process.env.WALLET_TEST_REPLICAS)[index];
  const info = JSON.parse(
    execFileSync('docker', ['inspect', name]).toString(),
  )[0];
  assert.equal(
    info.Config.Labels['wallet.test.run'],
    process.env.WALLET_TEST_RUN_ID,
  );
  const binding = info.NetworkSettings.Ports['3000/tcp'][0];
  assert.equal(binding.HostIp, '127.0.0.1');
  endpoints[index] = `http://127.0.0.1:${binding.HostPort}/graphql`;
  saveEvidence('current-replica-endpoints', endpoints);
  return endpoints[index];
}

export function testEndpoints() {
  return endpoints;
}

export function testConnectionString() {
  return connectionString;
}

export async function sql(query, values = []) {
  return (await database.query(query, values)).rows;
}

export async function write(query, values = []) {
  // No fixture or injected fault can run before the target is verified.
  await assertTestDatabase();
  return sql(query, values);
}

export async function fixture(label, balances = [100, 100], currencies) {
  const name = `wallet_${label}_${randomUUID()}`;
  const user = (
    await write('INSERT INTO users(name) VALUES($1) RETURNING id', [name])
  )[0];
  const ids = [];
  for (let i = 0; i < balances.length; i += 1) {
    const account = (
      await write(
        'INSERT INTO accounts(user_id,currency) VALUES($1,$2) RETURNING id',
        [user.id, currencies?.[i] ?? 'USD'],
      )
    )[0];
    ids.push(account.id);
    if (balances[i] !== 0) {
      await write(
        "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,$2,'COMPLETED','2000-01-01T00:00:00Z')",
        [account.id, balances[i]],
      );
    }
  }
  return { name, ids };
}

export async function gql(query, replica = 0) {
  const response = await fetch(endpoints[replica % endpoints.length], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(40000),
  });
  return { http: response.status, ...(await response.json()) };
}

export function operation(kind, from, amount, to, key) {
  const args =
    kind === 'transfer'
      ? `fromAccountId:${from},toAccountId:${to},amount:${amount}`
      : `accountId:${from},amount:${amount}`;
  const idempotency =
    key === undefined ? '' : `,idempotencyKey:${JSON.stringify(key)}`;
  return `mutation {${kind}(${args}${idempotency}){id amount status parentId createdAt}}`;
}

export function userQuery(name) {
  return `{user(name:${JSON.stringify(name)}){name accounts{currency balance available transactions{id amount status parentId createdAt}} monthlyStats{month currency income expense count}}}`;
}

export async function snapshot(ids) {
  return sql(
    `
    WITH incoming AS (
      SELECT account_to id,SUM(ROUND(amount::numeric*100)) cents
      FROM transactions WHERE status='COMPLETED' GROUP BY account_to
    ), outgoing AS (
      SELECT account_from id,SUM(ROUND(amount::numeric*100)) cents
      FROM transactions WHERE status='COMPLETED' GROUP BY account_from
    )
    SELECT a.id,a.currency,COALESCE(i.cents,0)::text incoming,
      COALESCE(o.cents,0)::text outgoing,
      (COALESCE(i.cents,0)-COALESCE(o.cents,0))::text balance
    FROM accounts a LEFT JOIN incoming i ON i.id=a.id
    LEFT JOIN outgoing o ON o.id=a.id WHERE a.id=ANY($1::int[]) ORDER BY a.id`,
    [ids],
  );
}

export async function scenario(
  label,
  ids,
  queries,
  expectedSuccess,
  expectedCode,
) {
  const before = await snapshot(ids);
  const countBefore = BigInt(
    (await sql('SELECT count(*)::text count FROM transactions'))[0].count,
  );
  const responses = await Promise.all(
    queries.map((query, index) => gql(query, index)),
  );
  const after = await snapshot(ids);
  const countAfter = BigInt(
    (await sql('SELECT count(*)::text count FROM transactions'))[0].count,
  );
  const successful = responses.filter((r) => !r.errors && r.data);
  const result = {
    label,
    verified: false,
    expectation:
      expectedSuccess === null
        ? {
            minSuccess: 1,
            maxSuccess: queries.length,
            allowedRejections: expectedCode,
          }
        : {
            success: expectedSuccess,
            rejected: queries.length - expectedSuccess,
            allowedRejections: expectedCode,
          },
    success: successful.length,
    rejected: queries.length - successful.length,
    newRows: String(countAfter - countBefore),
    before,
    after,
    responses,
  };
  saveEvidence(label, result);
  // A contended batch may reject operations at the configured time limits.
  // In all cases the independent row and balance checks remain exact.
  assert.equal(countAfter - countBefore, BigInt(successful.length));
  const movements = [];
  const returnedIds = [];
  for (const response of successful) {
    const returned = Object.values(response.data)[0];
    returnedIds.push(returned.id);
    const rows = await sql(
      'SELECT account_from,account_to,ROUND(amount::numeric*100)::text cents,status FROM transactions WHERE id=$1',
      [returned.id],
    );
    assert.equal(rows.length, 1);
    movements.push(rows[0]);
  }
  assert.equal(new Set(returnedIds).size, returnedIds.length);
  assertLedgerBalances(before, after, movements);
  assertSafeRejections(responses, expectedCode);
  if (expectedSuccess === null) {
    assert.ok(successful.length > 0, 'The contended batch must make progress');
  } else {
    assert.equal(successful.length, expectedSuccess);
  }
  result.verified = true;
  saveEvidence(label, result);
  return result;
}

export function setEvidenceFilename(name) {
  assert.match(name, /^[a-z0-9-]+\.json$/);
  evidenceFilename = name;
}

export function saveEvidence(label, value) {
  const index = evidence.findIndex((entry) => entry.label === label);
  if (index < 0) evidence.push({ label, value });
  else evidence[index] = { label, value };
  const directory = process.env.WALLET_TEST_EVIDENCE_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, evidenceFilename),
      JSON.stringify(
        evidence,
        (_key, v) => (typeof v === 'bigint' ? String(v) : v),
        2,
      ),
    );
  }
}
