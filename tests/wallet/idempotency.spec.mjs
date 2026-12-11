import { describe, expect, jest, test } from '@jest/globals';
import { Prisma } from '../../dist/generated/prisma/client.js';
import { UserService } from '../../dist/user/user.service.js';

const original = {
  id: 71,
  accountFromId: 1,
  accountToId: null,
  amount: 10,
  status: 'COMPLETED',
  parentId: null,
  createdAt: new Date('2026-12-11T01:00:00Z'),
};

describe('idempotency boundaries', () => {
  test('replays a successful withdrawal before any balance read or transaction', async () => {
    const prisma = {
      transaction: { findUnique: jest.fn(async () => original) },
      $transaction: jest.fn(),
    };
    const result = await new UserService(prisma).withdraw(
      1,
      10.0,
      'withdraw:one',
    );
    expect(result).toEqual({
      id: 71,
      amount: 10,
      status: 'COMPLETED',
      parentId: null,
      createdAt: original.createdAt,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test.each([
    ['amount', (service) => service.withdraw(1, 10.01, 'same')],
    ['account', (service) => service.withdraw(2, 10, 'same')],
    ['kind', (service) => service.deposit(1, 10, 'same')],
    ['direction', (service) => service.transfer(1, 2, 10, 'same')],
  ])(
    'rejects a different %s before entering a financial transaction',
    async (_label, execute) => {
      const prisma = {
        transaction: { findUnique: jest.fn(async () => original) },
        $transaction: jest.fn(),
      };
      await expect(execute(new UserService(prisma))).rejects.toMatchObject({
        code: 'IDEMPOTENCY_CONFLICT',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  test.each([
    '',
    ' ',
    ' leading',
    'trailing ',
    'ключ',
    '.first',
    'a'.repeat(129),
    'a\nb',
    'a\n',
    'a\r',
  ])('rejects an invalid key %j without touching the database', async (key) => {
    const prisma = {
      transaction: { findUnique: jest.fn() },
      $transaction: jest.fn(),
    };
    await expect(
      new UserService(prisma).deposit(1, 1, key),
    ).rejects.toMatchObject({ code: 'BAD_USER_INPUT' });
    expect(prisma.transaction.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('recovers a unique-key race only via a fresh root read after rollback', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError(
      'duplicate idempotency key',
      { code: 'P2002', clientVersion: 'test' },
    );
    let aborted = false;
    const transaction = {
      $queryRaw: jest.fn(async (_query, id) => (id ? [{ id }] : [])),
      transaction: {
        findUnique: jest.fn(async () => {
          if (aborted) throw new Error('Aborted transaction reused');
          return null;
        }),
        create: jest.fn(async () => {
          aborted = true;
          throw duplicate;
        }),
      },
      account: {
        findUnique: jest.fn(async () => ({
          id: 1,
          currency: 'USD',
          outgoing: [],
          incoming: [
            { ...original, accountFromId: null, accountToId: 1, amount: 100 },
          ],
        })),
      },
    };
    const winner = { ...original, accountFromId: null, accountToId: 1 };
    const prisma = {
      transaction: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(winner),
      },
      $transaction: jest.fn(async (callback) => callback(transaction)),
    };
    const result = await new UserService(prisma).deposit(1, 10, 'race:one');
    expect(result.id).toBe(winner.id);
    expect(aborted).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(transaction.transaction.create).toHaveBeenCalledTimes(1);
    expect(transaction.transaction.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.transaction.findUnique).toHaveBeenCalledTimes(2);
  });

  test('does not swallow an unrelated unique violation when there is no winner', async () => {
    const error = new Prisma.PrismaClientKnownRequestError(
      'another unique constraint',
      { code: 'P2002', clientVersion: 'test' },
    );
    const prisma = {
      transaction: { findUnique: jest.fn(async () => null) },
      $transaction: jest.fn(async () => {
        throw error;
      }),
    };
    await expect(
      new UserService(prisma).deposit(1, 1, 'not-a-winner'),
    ).rejects.toBe(error);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
