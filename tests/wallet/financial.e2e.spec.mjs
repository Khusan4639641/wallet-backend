import { assertUserMatchesSql } from '../helpers/sql-oracle.mjs';
import { readFileSync } from 'node:fs';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import {
  buildClientSchema,
  getIntrospectionQuery,
  lexicographicSortSchema,
  printSchema,
} from 'graphql';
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
  write,
  setEvidenceFilename,
} from '../helpers/wallet-e2e.mjs';

jest.setTimeout(180000);
setEvidenceFilename('financial-e2e-results.json');

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('financial API', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);

  test('preserves the complete original GraphQL schema and query', async () => {
    for (const replica of [0, 1]) {
      const response = await gql(getIntrospectionQuery(), replica);
      expect(response.errors).toBeUndefined();
      const schema = printSchema(
        lexicographicSortSchema(buildClientSchema(response.data)),
      );
      expect(schema).toBe(
        readFileSync(
          new URL('../fixtures/wallet-schema.graphql', import.meta.url),
          'utf8',
        ),
      );
      const original = await gql(
        '{user(name:"Alice"){name accounts{currency balance available} monthlyStats{month currency income expense count}}}',
        replica,
      );
      expect(original.errors).toBeUndefined();
      expect(
        original.data.user.accounts.map((a) => [a.balance, a.available]),
      ).toEqual([
        [5723.68, 5408.18],
        [501.23, 301.23],
        [972.62, 972.62],
        [0, 0],
      ]);
    }
  });

  test('fails explicitly on the original lost-two-cents history and leaves it unchanged', async () => {
    const { name, ids } = await fixture('precision_original', [0]);
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) SELECT $1,1000000000,'COMPLETED','2000-01-01T00:00:00Z' FROM generate_series(1,90072)",
      [ids[0]],
    );
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,0.01,'COMPLETED','2000-01-01T00:00:00Z'),($1,0.01,'COMPLETED','2000-01-01T00:00:00Z')",
      [ids[0]],
    );
    const before = await snapshot(ids);
    expect(before[0].balance).toBe('9007200000000002');
    const other = await fixture('precision_other', [10]);
    for (const replica of [0, 1]) {
      const response = await gql(userQuery(name), replica);
      expect(response.data.user).toBeNull();
      expect(response.errors[0].extensions).toEqual({
        code: 'MONEY_RANGE_EXCEEDED',
      });
      expect(response.errors[0].message).toBe(
        'Monetary value cannot be represented safely',
      );
      saveEvidence(`precision-query-after-${replica}`, response);
    }
    await scenario(
      'precision mutations reject without writing',
      [...ids, ...other.ids],
      [
        operation('deposit', ids[0], 0.01),
        operation('withdraw', ids[0], 0.01),
        operation('transfer', ids[0], 0.01, other.ids[0]),
        operation('transfer', other.ids[0], 0.01, ids[0]),
      ],
      0,
      'MONEY_RANGE_EXCEEDED',
    );
    expect(await snapshot(ids)).toEqual(before);
  });

  test('keeps accumulated cents exact on a large supported history', async () => {
    const { name, ids } = await fixture('large_exact', [0, 0]);
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) SELECT $1,1000000000,'COMPLETED','2000-01-01T00:00:00Z' FROM generate_series(1,50000)",
      [ids[0]],
    );
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,0.01,'COMPLETED','2000-01-01T00:00:00Z'),($1,0.01,'COMPLETED','2000-01-01T00:00:00Z')",
      [ids[0]],
    );
    const view = await gql(userQuery(name));
    expect(view.errors).toBeUndefined();
    expect(view.data.user.accounts[0]).toMatchObject({
      balance: 50000000000000.02,
      available: 50000000000000.02,
    });
    expect(view.data.user.monthlyStats[0]).toMatchObject({
      income: 50000000000000.02,
      expense: 0,
      count: 50002,
    });
    expect((await snapshot(ids))[0].balance).toBe('5000000000000002');
    await scenario(
      'large exact deposit',
      ids,
      [operation('deposit', ids[0], 0.01)],
      1,
    );
    await scenario(
      'large exact withdraw',
      ids,
      [operation('withdraw', ids[0], 0.01)],
      1,
    );
    await scenario(
      'large exact transfer',
      ids,
      [operation('transfer', ids[0], 0.01, ids[1])],
      1,
    );
    const after = await gql(userQuery(name), 1);
    expect(after.errors).toBeUndefined();
    expect(
      after.data.user.accounts.map((a) => [a.balance, a.available]),
    ).toEqual([
      [50000000000000.01, 50000000000000.01],
      [0.01, 0.01],
    ]);
    await assertUserMatchesSql(name, after.data.user);
    saveEvidence('large-exact-read', { before: view, after });
  });

  test('rejects unrepresentable projected balances in all three mutations', async () => {
    const rich = await fixture('float_boundary', [0]);
    const other = await fixture('float_boundary_other', [10]);
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) SELECT $1,1000000000,'COMPLETED','2000-01-01T00:00:00Z' FROM generate_series(1,90071)",
      [rich.ids[0]],
    );
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,992547409.90,'COMPLETED','2000-01-01T00:00:00Z')",
      [rich.ids[0]],
    );
    expect((await snapshot(rich.ids))[0].balance).toBe('9007199254740990');
    const view = await gql(userQuery(rich.name));
    expect(view.errors).toBeUndefined();
    expect(view.data.user.accounts[0].balance).toBe(90071992547409.9);
    await scenario(
      'projected money range',
      [...rich.ids, ...other.ids],
      [
        operation('deposit', rich.ids[0], 0.02),
        operation('withdraw', rich.ids[0], 0.03),
        operation('transfer', other.ids[0], 0.02, rich.ids[0]),
      ],
      0,
      'MONEY_RANGE_EXCEEDED',
    );
  });

  test('handles cents and the maximum operation amount for every mutation', async () => {
    const { name, ids } = await fixture('amount_limits', [0, 0]);
    await scenario(
      '0.1 and 0.2',
      ids,
      [operation('deposit', ids[0], 0.1), operation('deposit', ids[0], 0.2)],
      2,
    );
    expect((await gql(userQuery(name))).data.user.accounts[0].balance).toBe(
      0.3,
    );
    await scenario(
      'withdraw 0.3',
      ids,
      [operation('withdraw', ids[0], 0.3)],
      1,
    );
    await scenario(
      'max deposit',
      ids,
      [operation('deposit', ids[0], 1000000000)],
      1,
    );
    await scenario(
      'max transfer',
      ids,
      [operation('transfer', ids[0], 1000000000, ids[1])],
      1,
    );
    await scenario(
      'max withdraw',
      ids,
      [operation('withdraw', ids[1], 1000000000)],
      1,
    );
    expect((await snapshot(ids)).map((row) => row.balance)).toEqual(['0', '0']);
  });

  test('protects HELD funds and releases failed holds without adding FAILED money', async () => {
    const { name, ids } = await fixture('holds', [100, 0]);
    const hold = (
      await write(
        "INSERT INTO transactions(account_from,amount,status,created_at) VALUES($1,80,'HELD','2000-01-01T00:00:00Z') RETURNING id",
        [ids[0]],
      )
    )[0];
    await write(
      "INSERT INTO transactions(account_from,amount,status,created_at) VALUES($1,999,'FAILED','2000-01-01T00:00:00Z')",
      [ids[0]],
    );
    await write(
      "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,999,'HELD','2000-01-01T00:00:00Z')",
      [ids[0]],
    );
    const held = await gql(userQuery(name));
    expect(held.data.user.accounts[0]).toMatchObject({
      balance: 100,
      available: 20,
    });
    await scenario(
      'held spend denied',
      ids,
      [
        operation('withdraw', ids[0], 20.01),
        operation('transfer', ids[0], 20.01, ids[1]),
      ],
      0,
      'INSUFFICIENT_FUNDS',
    );
    await scenario(
      'held exact available',
      ids,
      [operation('withdraw', ids[0], 20)],
      1,
    );
    expect((await gql(userQuery(name))).data.user.accounts[0]).toMatchObject({
      balance: 80,
      available: 0,
    });
    await write(
      "INSERT INTO transactions(account_from,amount,status,parent_id,created_at) VALUES($1,80,'FAILED',$2,'2000-01-01T00:00:00Z')",
      [ids[0], hold.id],
    );
    expect((await gql(userQuery(name))).data.user.accounts[0]).toMatchObject({
      balance: 80,
      available: 80,
    });
  });

  test('returns stable validation and missing-account errors without internal details', async () => {
    const { ids } = await fixture(
      'validation',
      [100, 0, 0],
      ['USD', 'USD', 'EUR'],
    );
    await scenario(
      'invalid arguments',
      ids,
      [
        ...[0, -1, 0.001, 1000000000.01].map((amount) =>
          operation('deposit', ids[0], amount),
        ),
        operation('transfer', ids[0], 1, ids[0]),
        operation('transfer', ids[0], 1, ids[2]),
        operation('deposit', 0, 1),
      ],
      0,
      'BAD_USER_INPUT',
    );
    await scenario(
      'missing accounts',
      ids,
      [
        operation('deposit', 2147483647, 1),
        operation('withdraw', 2147483647, 1),
        operation('transfer', ids[0], 1, 2147483647),
      ],
      0,
      'ACCOUNT_NOT_FOUND',
    );
    const blank = await gql(userQuery(' '));
    expect(blank.errors[0].extensions).toEqual({ code: 'BAD_USER_INPUT' });
    expect((await gql(userQuery('does_not_exist'))).data.user).toBeNull();
  });
});
