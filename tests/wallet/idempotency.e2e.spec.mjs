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
  gql,
  operation,
  scenario,
  setEvidenceFilename,
  snapshot,
  sql,
  userQuery,
} from '../helpers/wallet-e2e.mjs';
import { keyedBatch } from '../helpers/keyed-batch.mjs';

jest.setTimeout(120000);
setEvidenceFilename('idempotency-e2e-results.json');
const keyFor = (label) => `${label}:${randomUUID()}`;

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('idempotency API', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);

  test.each(['deposit', 'withdraw', 'transfer'])(
    'replays %s with normalized cents and the original timestamp',
    async (kind) => {
      const { ids } = await fixture(`idempotent_${kind}`);
      const key = keyFor(kind);
      const first = await keyedBatch(
        `first ${kind}`,
        ids,
        [operation(kind, ids[0], '1.00', ids[1], key)],
        1,
        1,
      );
      const repeat = await keyedBatch(
        `replay ${kind}`,
        ids,
        [operation(kind, ids[0], '1e0', ids[1], key)],
        1,
        0,
      );
      expect(repeat.responses[0].data).toEqual(first.responses[0].data);
    },
  );

  test.each(['amount', 'account', 'direction', 'mutation kind'])(
    'rejects reusing a global key with a different %s',
    async (difference) => {
      const { ids } = await fixture('key_conflict', [100, 100, 100]);
      const key = keyFor('conflict');
      await keyedBatch(
        `conflict original ${difference}`,
        ids,
        [operation('transfer', ids[0], 1, ids[1], key)],
        1,
        1,
      );
      const changed = {
        amount: operation('transfer', ids[0], 2, ids[1], key),
        account: operation('transfer', ids[0], 1, ids[2], key),
        direction: operation('transfer', ids[1], 1, ids[0], key),
        'mutation kind': operation('deposit', ids[1], 1, undefined, key),
      }[difference];
      await keyedBatch(`conflict ${difference}`, ids, [changed], 0, 0, [
        'IDEMPOTENCY_CONFLICT',
      ]);
    },
  );

  test('creates distinct operations for distinct keys, including case-sensitive keys', async () => {
    const { ids } = await fixture('distinct_keys', [0]);
    const stem = keyFor('case');
    await keyedBatch(
      'distinct keys same payload',
      ids,
      [
        operation('deposit', ids[0], 1, undefined, stem + 'a'),
        operation('deposit', ids[0], 1, undefined, stem + 'A'),
      ],
      2,
      2,
    );
    expect((await snapshot(ids))[0].balance).toBe('200');
  });

  test('preserves repeated unkeyed and null-key behavior', async () => {
    const { ids } = await fixture('unkeyed', [0]);
    await scenario(
      'unkeyed requests remain distinct',
      ids,
      [
        operation('deposit', ids[0], 1),
        operation('deposit', ids[0], 1),
        operation('deposit', ids[0], 1, undefined, null),
      ],
      3,
    );
    expect(
      (
        await sql(
          'SELECT count(*)::text count FROM transactions WHERE account_to=$1 AND idempotency_key IS NULL',
          [ids[0]],
        )
      )[0].count,
    ).toBe('3');
  });

  test('validates key syntax and length and accepts exactly 128 ASCII characters', async () => {
    const { ids } = await fixture('key_validation', [0]);
    const invalid = [
      '',
      ' ',
      'a'.repeat(129),
      'ключ',
      'a\nb',
      'a\n',
      'a\r',
      '.first',
      ' leading',
    ];
    await keyedBatch(
      'invalid key format',
      ids,
      invalid.map((key) => operation('deposit', ids[0], 1, undefined, key)),
      0,
      0,
      ['BAD_USER_INPUT'],
    );
    const valid = (keyFor('max-length') + 'x'.repeat(128)).slice(0, 128);
    await keyedBatch(
      '128 character key',
      ids,
      [operation('deposit', ids[0], 1, undefined, valid)],
      1,
      1,
    );
  });

  test('does not reserve a key on insufficient funds and can succeed later', async () => {
    const { ids } = await fixture('failed_key', [0]);
    const key = keyFor('retry-after-failure');
    await keyedBatch(
      'insufficient funds does not reserve key',
      ids,
      [operation('withdraw', ids[0], 5, undefined, key)],
      0,
      0,
      ['INSUFFICIENT_FUNDS'],
    );
    expect(
      (
        await sql(
          'SELECT count(*)::text count FROM transactions WHERE idempotency_key=$1',
          [key],
        )
      )[0].count,
    ).toBe('0');
    await keyedBatch(
      'fund failed account',
      ids,
      [operation('deposit', ids[0], 5, undefined, keyFor('fund'))],
      1,
      1,
    );
    await keyedBatch(
      'successful request after failure',
      ids,
      [operation('withdraw', ids[0], 5, undefined, key)],
      1,
      1,
    );
    await keyedBatch(
      'replay with zero available',
      ids,
      [operation('withdraw', ids[0], 5, undefined, key)],
      1,
      0,
    );
  });

  test('replays a withdrawal after a different operation consumes the remaining available', async () => {
    const { name, ids } = await fixture('changed_available', [10]);
    const key = keyFor('withdraw-original');
    const first = await keyedBatch(
      'withdraw before available changes',
      ids,
      [operation('withdraw', ids[0], 5, undefined, key)],
      1,
      1,
    );
    await keyedBatch(
      'consume remaining available',
      ids,
      [operation('withdraw', ids[0], 5, undefined, keyFor('other-withdraw'))],
      1,
      1,
    );
    const replay = await keyedBatch(
      'withdraw replay after available changes',
      ids,
      [operation('withdraw', ids[0], 5, undefined, key)],
      1,
      0,
    );
    expect(replay.responses[0].data).toEqual(first.responses[0].data);
    expect((await gql(userQuery(name))).data.user.accounts[0]).toMatchObject({
      balance: 0,
      available: 0,
    });
  });
});
