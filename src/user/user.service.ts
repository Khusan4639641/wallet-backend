import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { TransactionStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TransactionType } from './types/transaction.type.js';

import {
  amountToCents,
  centsToAmount,
  MAX_OPERATION_AMOUNT,
  parseAmountCents,
} from './money.js';
import { WalletError } from './wallet.error.js';
import {
  MonthlyTransaction,
  calculateAccountAmounts,
  calculateMonthlyStats,
  checkAccountRange,
} from './ledger.js';

const transactionSelect = {
  id: true,
  amount: true,
  status: true,
  parentId: true,
  createdAt: true,
} satisfies Prisma.TransactionSelect;

const movementSelect = {
  ...transactionSelect,
  accountFromId: true,
  accountToId: true,
} satisfies Prisma.TransactionSelect;

const accountSelect = {
  id: true,
  currency: true,
  incoming: { select: movementSelect },
  outgoing: {
    select: {
      ...movementSelect,
      children: {
        select: { accountFromId: true, amount: true, status: true },
      },
    },
  },
} satisfies Prisma.AccountSelect;

type MutationPayload = {
  accountFromId: number | null;
  accountToId: number | null;
  amountCents: bigint;
};

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  async deposit(
    accountId: number,
    amount: number,
    idempotencyKey?: string | null,
  ) {
    this.validateAccountId(accountId);
    const amountCents = this.validateAmount(amount);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const payload = {
      accountFromId: null,
      accountToId: accountId,
      amountCents,
    };

    return this.withIdempotency(key, payload, async (transaction) => {
      await this.lockAccounts(transaction, [accountId]);
      const replay = await this.findReplay(transaction, key, payload);
      if (replay) return replay;
      const account = await this.loadAccountSnapshot(transaction, accountId);
      if (!account) {
        throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found');
      }
      const { balanceCents, reservedCents } = calculateAccountAmounts(account);
      checkAccountRange(balanceCents + amountCents, reservedCents);

      return transaction.transaction.create({
        data: {
          idempotencyKey: key,
          accountToId: accountId,
          amount: centsToAmount(amountCents),
          status: TransactionStatus.COMPLETED,
          createdAt: new Date(),
        },
        select: transactionSelect,
      });
    });
  }

  async withdraw(
    accountId: number,
    amount: number,
    idempotencyKey?: string | null,
  ) {
    this.validateAccountId(accountId);
    const amountCents = this.validateAmount(amount);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const payload = {
      accountFromId: accountId,
      accountToId: null,
      amountCents,
    };

    return this.withIdempotency(key, payload, async (transaction) => {
      await this.lockAccounts(transaction, [accountId]);
      const replay = await this.findReplay(transaction, key, payload);
      if (replay) return replay;

      // Read after locking so Read Committed sees the prior writer's commit.
      const account = await this.loadAccountSnapshot(transaction, accountId);

      if (!account) {
        throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found');
      }

      const { balanceCents, reservedCents, availableCents } =
        calculateAccountAmounts(account);

      if (amountCents > availableCents) {
        throw new WalletError(
          'INSUFFICIENT_FUNDS',
          'Insufficient available funds',
        );
      }

      checkAccountRange(balanceCents - amountCents, reservedCents);

      return transaction.transaction.create({
        data: {
          idempotencyKey: key,
          accountFromId: account.id,
          amount: centsToAmount(amountCents),
          status: TransactionStatus.COMPLETED,
          createdAt: new Date(),
        },
        select: transactionSelect,
      });
    });
  }

  async transfer(
    fromAccountId: number,
    toAccountId: number,
    amount: number,
    idempotencyKey?: string | null,
  ) {
    this.validateAccountId(fromAccountId);
    this.validateAccountId(toAccountId);
    const amountCents = this.validateAmount(amount);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const payload = {
      accountFromId: fromAccountId,
      accountToId: toAccountId,
      amountCents,
    };

    if (fromAccountId === toAccountId) {
      throw new WalletError(
        'BAD_USER_INPUT',
        'Source and destination accounts must differ',
      );
    }

    return this.withIdempotency(key, payload, async (transaction) => {
      await this.lockAccounts(transaction, [fromAccountId, toAccountId]);
      const replay = await this.findReplay(transaction, key, payload);
      if (replay) return replay;

      const source = await this.loadAccountSnapshot(transaction, fromAccountId);
      const destination = await this.loadAccountSnapshot(
        transaction,
        toAccountId,
      );

      if (!source || !destination) {
        throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found');
      }

      if (source.currency !== destination.currency) {
        throw new WalletError(
          'BAD_USER_INPUT',
          'Transfers require accounts with the same currency',
        );
      }

      const { balanceCents, reservedCents, availableCents } =
        calculateAccountAmounts(source);
      const destinationAmounts = calculateAccountAmounts(destination);

      if (amountCents > availableCents) {
        throw new WalletError(
          'INSUFFICIENT_FUNDS',
          'Insufficient available funds',
        );
      }

      checkAccountRange(balanceCents - amountCents, reservedCents);
      checkAccountRange(
        destinationAmounts.balanceCents + amountCents,
        destinationAmounts.reservedCents,
      );

      return transaction.transaction.create({
        data: {
          idempotencyKey: key,
          accountFromId: source.id,
          accountToId: destination.id,
          amount: centsToAmount(amountCents),
          status: TransactionStatus.COMPLETED,
          createdAt: new Date(),
        },
        select: transactionSelect,
      });
    });
  }

  async findByName(name: string) {
    // Trim whitespace while preserving case-sensitive exact matching.
    const normalizedName = name.trim();

    if (!normalizedName) {
      throw new WalletError('BAD_USER_INPUT', 'Name must not be empty');
    }

    const user = await this.prisma.$transaction(
      async (transaction) => {
        // All relation queries must share one snapshot, not one per statement.
        await transaction.$executeRaw`SET TRANSACTION READ ONLY`;
        return transaction.user.findFirst({
          where: { name: normalizedName },
          // Names are not unique, so make duplicate selection deterministic.
          orderBy: { id: 'asc' },
          select: {
            name: true,
            accounts: { orderBy: { id: 'asc' }, select: accountSelect },
          },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 2_000,
        timeout: 10_000,
      },
    );

    if (!user) {
      return null;
    }

    const userTransactions = new Map<number, MonthlyTransaction>();

    // A transfer can appear in both account relations; count its ID only once.
    for (const account of user.accounts) {
      for (const transaction of account.incoming) {
        userTransactions.set(transaction.id, transaction);
      }

      for (const transaction of account.outgoing) {
        userTransactions.set(transaction.id, transaction);
      }
    }

    return {
      name: user.name,
      monthlyStats: calculateMonthlyStats(
        userTransactions.values(),
        user.accounts,
      ),
      accounts: user.accounts.map((account) => {
        const {
          balanceCents,
          availableCents,
          transactions: orderedTransactions,
        } = calculateAccountAmounts(account);

        return {
          currency: account.currency,
          balance: centsToAmount(balanceCents),
          available: centsToAmount(availableCents),
          transactions: orderedTransactions.sort(
            (left, right) =>
              right.createdAt.getTime() - left.createdAt.getTime() ||
              right.id - left.id,
          ),
        };
      }),
    };
  }

  private validateIdempotencyKey(key?: string | null): string | undefined {
    if (key === undefined || key === null) return undefined;
    if (
      typeof key !== 'string' ||
      key.length > 128 ||
      !/^[A-Za-z0-9]/.test(key) ||
      /[^A-Za-z0-9._:-]/.test(key)
    ) {
      throw new WalletError(
        'BAD_USER_INPUT',
        'Idempotency key must be 1 to 128 ASCII letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit',
      );
    }
    return key;
  }

  private async findReplay(
    client: Pick<Prisma.TransactionClient, 'transaction'>,
    key: string | undefined,
    payload: MutationPayload,
  ): Promise<TransactionType | null> {
    if (key === undefined) return null;
    const existing = await client.transaction.findUnique({
      where: { idempotencyKey: key },
      select: movementSelect,
    });
    if (!existing) return null;
    if (
      existing.accountFromId !== payload.accountFromId ||
      existing.accountToId !== payload.accountToId ||
      amountToCents(existing.amount) !== payload.amountCents
    ) {
      throw new WalletError(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency key was already used with different parameters',
      );
    }
    if (existing.status !== TransactionStatus.COMPLETED) {
      throw new Error('Idempotency key references a non-completed operation');
    }
    return {
      id: existing.id,
      amount: existing.amount,
      status: existing.status,
      parentId: existing.parentId,
      createdAt: existing.createdAt,
    };
  }

  private async withIdempotency(
    key: string | undefined,
    payload: MutationPayload,
    execute: (
      transaction: Prisma.TransactionClient,
    ) => Promise<TransactionType>,
  ): Promise<TransactionType> {
    // Successful replays do not depend on today's balance or available funds.
    const replay = await this.findReplay(this.prisma, key, payload);
    if (replay) return replay;
    try {
      return await this.prisma.$transaction(execute, {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 2_000,
        timeout: 10_000,
      });
    } catch (error) {
      if (
        key !== undefined &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // A unique violation aborts PostgreSQL's transaction. Read the winner
        // only through the root client after rollback, never through that tx.
        const committed = await this.findReplay(this.prisma, key, payload);
        if (committed) return committed;
      }
      throw error;
    }
  }

  private validateAccountId(accountId: number): void {
    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
      throw new WalletError(
        'BAD_USER_INPUT',
        'Account ID must be a positive integer',
      );
    }
  }

  private validateAmount(amount: number): bigint {
    const cents = parseAmountCents(amount);
    if (cents === null || cents <= 0n || amount > MAX_OPERATION_AMOUNT) {
      throw new WalletError(
        'BAD_USER_INPUT',
        'Amount must be positive, have at most two decimal places and not exceed 1000000000.00',
      );
    }
    return cents;
  }

  private async lockAccounts(
    transaction: Prisma.TransactionClient,
    accountIds: number[],
  ): Promise<void> {
    // Bound row-lock waits locally to this transaction; do not retry mutations.
    const lockTimeout = '2000ms';
    await transaction.$queryRaw<Array<{ set_config: string }>>`
      SELECT set_config('lock_timeout', ${lockTimeout}, true)
    `;

    // Lock in ascending order so future multi-account mutations share one protocol.
    for (const accountId of [...new Set(accountIds)].sort(
      (left, right) => left - right,
    )) {
      const rows = await transaction.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE
      `;

      if (rows.length === 0) {
        throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found');
      }
    }
  }

  private loadAccountSnapshot(
    transaction: Prisma.TransactionClient,
    accountId: number,
  ) {
    return transaction.account.findUnique({
      where: { id: accountId },
      select: accountSelect,
    });
  }
}
