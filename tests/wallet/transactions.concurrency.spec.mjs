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
  saveEvidence,
  scenario,
  snapshot,
  userQuery,
  setEvidenceFilename,
} from '../helpers/wallet-e2e.mjs';

jest.setTimeout(180000);
setEvidenceFilename('transactions-concurrency-results.json');

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('concurrent ledger operations', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);

  test.each(['deposit', 'withdraw', 'transfer'])(
    'serializes 20 concurrent %s',
    async (kind) => {
      const { ids } = await fixture(`parallel_${kind}`);
      await scenario(
        `20 ${kind}`,
        ids,
        Array.from({ length: 20 }, () => operation(kind, ids[0], 1, ids[1])),
        null,
        ['LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
      );
    },
  );

  test('preserves funds on opposite and mixed transfers and independent accounts', async () => {
    const opposite = await fixture('opposite');
    await scenario(
      '20 opposite transfers',
      opposite.ids,
      Array.from({ length: 20 }, (_, i) =>
        operation(
          'transfer',
          opposite.ids[i % 2],
          1,
          opposite.ids[1 - (i % 2)],
        ),
      ),
      null,
      ['LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
    );
    expect(
      (await snapshot(opposite.ids)).reduce(
        (total, row) => total + BigInt(row.balance),
        0n,
      ),
    ).toBe(20000n);
    const mixed = await fixture('mixed');
    await scenario(
      '60 mixed',
      mixed.ids,
      ['deposit', 'withdraw', 'transfer'].flatMap((kind) =>
        Array.from({ length: 20 }, () =>
          operation(kind, mixed.ids[0], 1, mixed.ids[1]),
        ),
      ),
      null,
      ['LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
    );
    const independent = await fixture('independent', Array(20).fill(10));
    await scenario(
      '20 independent withdraw',
      independent.ids,
      independent.ids.map((id) => operation('withdraw', id, 1)),
      20,
    );
  });

  test.each(['withdraw', 'transfer'])(
    'prevents double spending with 20 competing %s',
    async (kind) => {
      const { ids } = await fixture(`double_spend_${kind}`, [5, 0]);
      await scenario(
        `20 insufficient ${kind}`,
        ids,
        Array.from({ length: 20 }, () => operation(kind, ids[0], 1, ids[1])),
        5,
        ['INSUFFICIENT_FUNDS', 'LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
      );
      expect((await snapshot(ids))[0].balance).toBe('0');
    },
  );

  test('returns coherent HTTP snapshots on both replicas while transfers are running', async () => {
    const { name, ids } = await fixture('http_snapshot');
    const writes = scenario(
      'concurrent snapshot transfers',
      ids,
      Array.from({ length: 20 }, (_, i) =>
        operation('transfer', ids[i % 2], 1, ids[1 - (i % 2)]),
      ),
      null,
      ['LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT'],
    );
    const readers = Array.from({ length: 4 }, async (_, reader) => {
      const responses = [];
      for (let i = 0; i < 10; i += 1) {
        const response = await gql(userQuery(name), reader);
        if (response.errors) {
          expect(response.data.user).toBeNull();
          for (const error of response.errors) {
            expect(['LOCK_TIMEOUT', 'TRANSACTION_TIMEOUT']).toContain(
              error.extensions.code,
            );
            expect(Object.keys(error.extensions)).toEqual(['code']);
          }
          responses.push(response);
          continue;
        }
        const user = response.data.user;
        expect(
          user.accounts.reduce(
            (total, account) => total + Math.round(account.balance * 100),
            0,
          ),
        ).toBe(20000);
        for (const account of user.accounts) {
          expect(account.available).toBe(account.balance);
          expect(
            account.transactions.reduce(
              (total, row) => total + Math.round(row.amount * 100),
              0,
            ),
          ).toBe(Math.round(account.balance * 100));
        }
        expect(user.monthlyStats[0]).toMatchObject({
          income: 200,
          expense: 0,
          count: 2,
        });
        responses.push(response);
      }
      expect(
        responses.some((response) => !response.errors && response.data.user),
      ).toBe(true);
      return responses;
    });
    const [mutations, snapshots] = await Promise.all([
      writes,
      Promise.all(readers),
    ]);
    expect(
      (await snapshot(ids)).reduce(
        (total, row) => total + BigInt(row.balance),
        0n,
      ),
    ).toBe(20000n);
    saveEvidence('concurrent-http-snapshots', { mutations, snapshots });
  });
});
