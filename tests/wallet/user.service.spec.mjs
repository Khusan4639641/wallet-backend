import { describe, expect, jest, test } from '@jest/globals';
import { UserService } from '../../dist/user/user.service.js';

function movement(id, accountFromId, accountToId, amount, extra = {}) {
  return {
    id,
    accountFromId,
    accountToId,
    amount,
    status: 'COMPLETED',
    parentId: null,
    createdAt: new Date('2026-12-11T00:00:00Z'),
    children: [],
    ...extra,
  };
}

function serviceFor(accounts) {
  const transaction = {
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async (_sql, id) => (id ? [{ id }] : [])),
    user: { findFirst: jest.fn(async () => ({ name: 'Test', accounts })) },
    account: {
      findUnique: jest.fn(async ({ where }) =>
        accounts.find((account) => account.id === where.id),
      ),
    },
    transaction: {
      create: jest.fn(async ({ data }) => ({ id: 999, ...data })),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (callback) => callback(transaction)),
  };
  return { service: new UserService(prisma), prisma, transaction };
}

function account(id, incoming = [], outgoing = []) {
  return { id, currency: 'USD', incoming, outgoing };
}

describe('financial service boundaries', () => {
  test('keeps holds and linked completed/failed rows consistent with history', async () => {
    const deposit = movement(1, null, 1, 100);
    const hold = movement(2, 1, null, 80, {
      status: 'HELD',
      children: [{ accountFromId: 1, amount: 30, status: 'COMPLETED' }],
    });
    const spent = movement(3, 1, null, 30, { parentId: 2 });
    const failed = movement(4, 1, null, 999, { status: 'FAILED' });
    const { service } = serviceFor([
      account(1, [deposit], [hold, spent, failed]),
    ]);
    const user = await service.findByName('Test');
    expect(user.accounts[0]).toMatchObject({ balance: 70, available: 20 });
    expect(user.monthlyStats[0]).toMatchObject({
      income: 100,
      expense: 30,
      count: 2,
    });
    expect(user.accounts[0].transactions.map((row) => row.id)).toEqual([
      4, 3, 2, 1,
    ]);
    await expect(service.withdraw(1, 20.01)).rejects.toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
    });
    await expect(service.withdraw(1, 20)).resolves.toMatchObject({
      amount: 20,
    });
  });

  test('uses a read-only RepeatableRead transaction for all nested relations', async () => {
    const { service, prisma, transaction } = serviceFor([]);
    await service.findByName(' Test ');
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'RepeatableRead',
      maxWait: 2000,
      timeout: 10000,
    });
    expect(transaction.$executeRaw.mock.calls[0][0][0]).toBe(
      'SET TRANSACTION READ ONLY',
    );
    expect(transaction.user.findFirst.mock.calls[0][0].where).toEqual({
      name: 'Test',
    });
  });

  test('rejects unsafe projected balances in every mutation before writing', async () => {
    const rich = account(1, [movement(1, null, 1, 90071992547409.9)]);
    const other = account(2, [movement(2, null, 2, 10)]);
    const { service, transaction } = serviceFor([rich, other]);
    await expect(service.deposit(1, 0.02)).rejects.toMatchObject({
      code: 'MONEY_RANGE_EXCEEDED',
    });
    await expect(service.withdraw(1, 0.03)).rejects.toMatchObject({
      code: 'MONEY_RANGE_EXCEEDED',
    });
    await expect(service.transfer(2, 1, 0.02)).rejects.toMatchObject({
      code: 'MONEY_RANGE_EXCEEDED',
    });
    expect(transaction.transaction.create).not.toHaveBeenCalled();
  });

  test('rejects unsafe available even when balance and reserved are representable', async () => {
    const { service } = serviceFor([
      account(
        1,
        [movement(1, null, 1, 90071992547409.9)],
        [movement(2, 1, null, 0.03, { status: 'HELD' })],
      ),
    ]);
    await expect(service.findByName('Test')).rejects.toMatchObject({
      code: 'MONEY_RANGE_EXCEEDED',
    });
  });

  test('does not hide an unsafe reserve behind available=0', async () => {
    const { service } = serviceFor([
      account(
        1,
        [],
        [
          movement(1, 1, null, 90071992547409.9, { status: 'HELD' }),
          movement(2, 1, null, 0.02, { status: 'HELD' }),
        ],
      ),
    ]);
    await expect(service.findByName('Test')).rejects.toMatchObject({
      code: 'MONEY_RANGE_EXCEEDED',
    });
  });

  test.each(['income', 'expense'])(
    'rejects unsafe monthly %s even with a small net balance',
    async (direction) => {
      const large = movement(1, null, 1, 90071992547409.9);
      const incoming = [large];
      const outgoing = [movement(2, 1, null, 90071992547409.9)];
      (direction === 'income' ? incoming : outgoing).push(
        movement(
          3,
          direction === 'income' ? null : 1,
          direction === 'income' ? 1 : null,
          0.02,
        ),
      );
      const { service } = serviceFor([account(1, incoming, outgoing)]);
      await expect(service.findByName('Test')).rejects.toMatchObject({
        code: 'MONEY_RANGE_EXCEEDED',
      });
    },
  );

  test('accepts the maximum operation amount and rejects invalid amounts', async () => {
    const { service } = serviceFor([account(1)]);
    await expect(service.deposit(1, 1_000_000_000)).resolves.toMatchObject({
      amount: 1_000_000_000,
    });
    for (const amount of [0, -1, 1.005, NaN, Infinity, 1_000_000_000.01]) {
      await expect(service.deposit(1, amount)).rejects.toMatchObject({
        code: 'BAD_USER_INPUT',
      });
    }
  });
  test('an active outgoing hold reduces available but not balance', async () => {
    const { service } = serviceFor([
      account(
        1,
        [movement(1, null, 1, 100)],
        [movement(2, 1, null, 80, { status: 'HELD' })],
      ),
    ]);
    expect((await service.findByName('Test')).accounts[0]).toMatchObject({
      balance: 100,
      available: 20,
    });
  });

  test('a fully completed reservation is not subtracted twice', async () => {
    const held = movement(2, 1, null, 80, {
      status: 'HELD',
      children: [{ accountFromId: 1, amount: 80, status: 'COMPLETED' }],
    });
    const completed = movement(3, 1, null, 80, { parentId: 2 });
    const { service } = serviceFor([
      account(1, [movement(1, null, 1, 100)], [held, completed]),
    ]);
    expect((await service.findByName('Test')).accounts[0]).toMatchObject({
      balance: 20,
      available: 20,
    });
  });

  test('a failed reservation child releases the hold and incoming HELD is not money', async () => {
    const held = movement(2, 1, null, 80, {
      status: 'HELD',
      children: [{ accountFromId: 1, amount: 80, status: 'FAILED' }],
    });
    const failed = movement(3, 1, null, 80, { parentId: 2, status: 'FAILED' });
    const { service } = serviceFor([
      account(
        1,
        [
          movement(1, null, 1, 100),
          movement(4, null, 1, 999, { status: 'HELD' }),
        ],
        [held, failed],
      ),
    ]);
    expect((await service.findByName('Test')).accounts[0]).toMatchObject({
      balance: 100,
      available: 100,
    });
  });

  test('a linked completed refund increases balance and external income', async () => {
    const { service } = serviceFor([
      account(
        1,
        [movement(1, null, 1, 100), movement(3, null, 1, 20, { parentId: 2 })],
        [movement(2, 1, null, 80)],
      ),
    ]);
    const result = await service.findByName('Test');
    expect(result.accounts[0]).toMatchObject({ balance: 40, available: 40 });
    expect(result.monthlyStats).toEqual([
      { month: '2026-12', currency: 'USD', income: 120, expense: 80, count: 3 },
    ]);
  });

  test('monthly statistics use UTC boundaries and keep currencies separate', async () => {
    const december = movement(1, null, 1, 10, {
      createdAt: new Date('2025-12-31T23:59:59.999Z'),
    });
    const january = movement(2, null, 1, 20, {
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const february = movement(3, 1, null, 5, {
      createdAt: new Date('2026-01-31T23:30:00-05:00'),
    });
    const euro = account(2, [
      movement(4, null, 2, 7, { createdAt: new Date('2026-02-01T00:00:00Z') }),
    ]);
    euro.currency = 'EUR';
    const { service } = serviceFor([
      account(1, [december, january], [february]),
      euro,
    ]);
    expect((await service.findByName('Test')).monthlyStats).toEqual([
      { month: '2025-12', currency: 'USD', income: 10, expense: 0, count: 1 },
      { month: '2026-01', currency: 'USD', income: 20, expense: 0, count: 1 },
      { month: '2026-02', currency: 'EUR', income: 7, expense: 0, count: 1 },
      { month: '2026-02', currency: 'USD', income: 0, expense: 5, count: 1 },
    ]);
  });

  test('internal and historical self-transfers create no external income or expense', async () => {
    const transfer = movement(2, 1, 2, 20);
    const self = movement(3, 1, 1, 5);
    const { service } = serviceFor([
      account(1, [movement(1, null, 1, 100), self], [transfer, self]),
      account(2, [transfer]),
    ]);
    const result = await service.findByName('Test');
    expect(result.accounts.map((a) => a.balance)).toEqual([80, 20]);
    expect(result.monthlyStats).toEqual([
      { month: '2026-12', currency: 'USD', income: 100, expense: 0, count: 1 },
    ]);
    expect(
      result.accounts[0].transactions.filter((t) => t.id === 3),
    ).toHaveLength(1);
    expect(result.accounts[0].transactions.find((t) => t.id === 3).amount).toBe(
      0,
    );
  });
});
