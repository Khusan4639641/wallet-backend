import { waitFor } from '../helpers/poll.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import {
  assertTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
  fixture,
  gql,
  newTestClient,
  operation,
  refreshReplicaEndpoint,
  saveEvidence,
  setEvidenceFilename,
  snapshot,
  sql,
  testEndpoints,
  write,
} from '../helpers/wallet-e2e.mjs';
import { keyedBatch } from '../helpers/keyed-batch.mjs';

jest.setTimeout(120000);
setEvidenceFilename('idempotency-concurrency-results.json');
const keyFor = (label) => `${label}:${randomUUID()}`;

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('concurrent idempotency', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);

  test.each(['deposit', 'withdraw', 'transfer'])(
    '20 concurrent %s requests with one key commit exactly once',
    async (kind) => {
      const { ids } = await fixture(
        `concurrent_key_${kind}`,
        kind === 'deposit' ? [0, 0] : [5, 0],
      );
      const key = keyFor(`concurrent-${kind}`);
      const result = await keyedBatch(
        `20 same-key ${kind}`,
        ids,
        Array.from({ length: 20 }, () =>
          operation(kind, ids[0], 5, ids[1], key),
        ),
        20,
        1,
      );
      const values = result.responses.map(
        (response) => Object.values(response.data)[0],
      );
      expect(new Set(values.map((row) => row.id)).size).toBe(1);
      expect(
        values.every(
          (value) => JSON.stringify(value) === JSON.stringify(values[0]),
        ),
      ).toBe(true);
      const balances = (await snapshot(ids)).map((row) => row.balance);
      expect(balances).toEqual(
        kind === 'deposit'
          ? ['500', '0']
          : kind === 'withdraw'
            ? ['0', '0']
            : ['0', '500'],
      );
    },
  );

  test('20 different payloads racing for one key allow exactly one winner', async () => {
    const { ids } = await fixture('concurrent_payloads', [0]);
    const key = keyFor('payload-race');
    await keyedBatch(
      '20 same-key different payloads',
      ids,
      Array.from({ length: 20 }, (_, i) =>
        operation('deposit', ids[0], i + 1, undefined, key),
      ),
      1,
      1,
      ['IDEMPOTENCY_CONFLICT'],
    );
  });

  test('recovers an actual unique-index race between disjoint account locks after rollback', async () => {
    const { ids } = await fixture('disjoint_race', [0, 0]);
    const key = keyFor('disjoint');
    const barrier = newTestClient();
    await barrier.connect();
    await assertTestDatabase(barrier);
    await barrier.query('BEGIN');
    await barrier.query('SELECT pg_advisory_xact_lock(140014)');
    await write(
      "CREATE FUNCTION idempotency_pause() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.idempotency_key LIKE 'disjoint:%' THEN PERFORM pg_advisory_xact_lock(140014); END IF; RETURN NEW; END $$",
    );
    await write(
      'CREATE TRIGGER idempotency_pause BEFORE INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION idempotency_pause()',
    );
    const pending = keyedBatch(
      'unique index race across disjoint accounts',
      ids,
      [
        operation('deposit', ids[0], 1, undefined, key),
        operation('deposit', ids[1], 2, undefined, key),
      ],
      1,
      1,
      ['IDEMPOTENCY_CONFLICT'],
    );
    // Keep a cleanup handler attached while PostgreSQL reaches the barrier.
    pending.catch(() => {});
    let released = false;
    try {
      let entered = 0;
      await waitFor(
        'two INSERTs at the unique-index barrier',
        async () => {
          await barrier.query('SELECT pg_stat_clear_snapshot()');
          const waiting = await barrier.query(
            "SELECT count(*)::int count FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND query LIKE 'INSERT INTO%transactions%'",
          );
          entered = waiting.rows[0].count;
          return entered === 2;
        },
        1500,
      );
      expect(entered).toBe(2);
      await barrier.query('COMMIT');
      released = true;
      await pending;
      const logs = spawnSync(
        'docker',
        ['logs', process.env.WALLET_TEST_DB_CONTAINER],
        { encoding: 'utf8' },
      );
      expect(logs.status).toBe(0);
      const diagnostic = logs.stdout + logs.stderr;
      expect(diagnostic).toContain('transactions_idempotency_key_key');
      expect(diagnostic).toContain(key);
      saveEvidence('unique-index-barrier', {
        key,
        entered,
        completed: true,
        postgresUniqueViolation: true,
      });
    } finally {
      if (!released) await barrier.query('ROLLBACK');
      await barrier.end();
      await pending.catch(() => {});
      await write('DROP TRIGGER idempotency_pause ON transactions');
      await write('DROP FUNCTION idempotency_pause()');
    }
  });

  test('different keys compete for available without double spending', async () => {
    const { ids } = await fixture('distinct_key_debits', [5]);
    await keyedBatch(
      '20 different keys insufficient funds',
      ids,
      Array.from({ length: 20 }, () =>
        operation('withdraw', ids[0], 1, undefined, keyFor('competing')),
      ),
      5,
      5,
      ['INSUFFICIENT_FUNDS', 'LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
    );
    expect((await snapshot(ids))[0].balance).toBe('0');
  });

  test('replays after restarting only an explicitly owned test replica', async () => {
    const { ids } = await fixture('restart_key', [0]);
    const key = keyFor('restart');
    const first = await keyedBatch(
      'before application restart',
      ids,
      [operation('deposit', ids[0], 5, undefined, key)],
      1,
      1,
    );
    const replica = JSON.parse(process.env.WALLET_TEST_REPLICAS)[0];
    const labels = JSON.parse(
      execFileSync('docker', [
        'inspect',
        replica,
        '--format',
        '{{json .Config.Labels}}',
      ]).toString(),
    );
    expect(labels['wallet.test.run']).toBe(process.env.WALLET_TEST_RUN_ID);
    execFileSync('docker', ['restart', replica]);
    refreshReplicaEndpoint(0);
    await waitFor('restarted replica GraphQL', async () => {
      const result = await gql('{__typename}', 0);
      return result.data?.__typename === 'Query';
    });
    const replay = await keyedBatch(
      'after application restart',
      ids,
      [
        operation('deposit', ids[0], 5, undefined, key),
        operation('deposit', ids[0], 5, undefined, key),
      ],
      2,
      0,
    );
    expect(
      replay.responses.every(
        (response) =>
          JSON.stringify(response.data) ===
          JSON.stringify(first.responses[0].data),
      ),
    ).toBe(true);
  });

  test('replays a committed operation when a proxy drops the entire client response', async () => {
    const { ids } = await fixture('lost_response', [0]);
    const key = keyFor('lost-response');
    let committed;
    let forwarded = 0;
    const proxy = createServer(async (incoming, outgoing) => {
      try {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        forwarded += 1;
        const upstream = await fetch(testEndpoints()[1], {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: Buffer.concat(chunks),
        });
        committed = await upstream.json();
        // The backend has committed, but no headers/body reach the client.
        outgoing.destroy();
      } catch (error) {
        outgoing.destroy(error);
      }
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const address = proxy.address();
      await expect(
        fetch(`http://127.0.0.1:${address.port}/graphql`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query: operation('deposit', ids[0], 7, undefined, key),
          }),
        }),
      ).rejects.toThrow();
      expect(forwarded).toBe(1);
      expect(committed.errors).toBeUndefined();
      const stored = await sql(
        'SELECT id,ROUND(amount::numeric*100)::text cents FROM transactions WHERE idempotency_key=$1',
        [key],
      );
      expect(stored).toEqual([{ id: committed.data.deposit.id, cents: '700' }]);
      const replay = await keyedBatch(
        'replay after lost committed response',
        ids,
        [operation('deposit', ids[0], 7, undefined, key)],
        1,
        0,
      );
      expect(replay.responses[0].data).toEqual(committed.data);
      expect((await snapshot(ids))[0].balance).toBe('700');
      saveEvidence('lost-response-proxy', {
        upstreamReplica: 1,
        replayReplica: 0,
        forwarded,
        committed,
        stored,
        replay: replay.responses[0],
      });
    } finally {
      await new Promise((resolve) => proxy.close(resolve));
    }
  });
});
