import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import {
  closeTestDatabase,
  connectTestDatabase,
  fixture,
  operation,
  setEvidenceFilename,
  sql,
  write,
} from '../helpers/wallet-e2e.mjs';
import { keyedBatch } from '../helpers/keyed-batch.mjs';

jest.setTimeout(120000);
setEvidenceFilename('idempotency-integration-results.json');
const keyFor = (label) => `${label}:${randomUUID()}`;

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('idempotency transactions', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);

  test('a PostgreSQL error after INSERT rolls back both the money and the key', async () => {
    const { ids } = await fixture('rollback_key', [0]);
    const key = keyFor('rollback');
    await write(
      "CREATE FUNCTION idempotency_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.idempotency_key LIKE 'rollback:%' THEN RAISE EXCEPTION 'stage14 simulated SQL failure'; END IF; RETURN NEW; END $$",
    );
    await write(
      'CREATE TRIGGER idempotency_failure AFTER INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION idempotency_failure()',
    );
    try {
      await keyedBatch(
        'key and money rollback after insert',
        ids,
        [operation('deposit', ids[0], 5, undefined, key)],
        0,
        0,
        ['INTERNAL_SERVER_ERROR'],
      );
      expect(
        (
          await sql(
            'SELECT count(*)::text count FROM transactions WHERE idempotency_key=$1',
            [key],
          )
        )[0].count,
      ).toBe('0');
    } finally {
      await write('DROP TRIGGER idempotency_failure ON transactions');
      await write('DROP FUNCTION idempotency_failure()');
    }
    await keyedBatch(
      'same key succeeds after SQL rollback',
      ids,
      [operation('deposit', ids[0], 5, undefined, key)],
      1,
      1,
    );
    await keyedBatch(
      'successful rollback retry is replayed',
      ids,
      [operation('deposit', ids[0], 5, undefined, key)],
      1,
      0,
    );
  });
});
