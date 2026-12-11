import { TransactionStatus } from '../generated/prisma/enums.js';
import { MonthlyStatType } from './types/monthly-stat.type.js';
import { TransactionType } from './types/transaction.type.js';
import { amountToCents, centsToAmount } from './money.js';

export type MonthlyTransaction = Pick<
  TransactionType,
  'id' | 'amount' | 'status' | 'parentId' | 'createdAt'
> & {
  accountFromId: number | null;
  accountToId: number | null;
};

type MonthlyAccumulator = {
  month: string;
  currency: string;
  incomeCents: bigint;
  expenseCents: bigint;
  count: number;
};

type ReservationChild = {
  accountFromId: number | null;
  amount: number;
  status: TransactionStatus;
};

type OutgoingTransaction = {
  amount: number;
  parentId: number | null;
  status: TransactionStatus;
  children: ReservationChild[];
};

export type AccountSnapshot = {
  id: number;
  currency: string;
  incoming: MonthlyTransaction[];
  outgoing: Array<OutgoingTransaction & MonthlyTransaction>;
};

export function calculateAccountAmounts(account: AccountSnapshot): {
  balanceCents: bigint;
  reservedCents: bigint;
  availableCents: bigint;
  transactions: TransactionType[];
} {
  const transactions = new Map<number, TransactionType>();

  // Merge incoming and outgoing rows by ID; self-transfers net to zero.
  for (const incoming of account.incoming) {
    transactions.set(incoming.id, {
      ...incoming,
      amount: centsToAmount(amountToCents(incoming.amount)),
    });
  }

  for (const outgoing of account.outgoing) {
    const existing = transactions.get(outgoing.id);
    transactions.set(outgoing.id, {
      ...outgoing,
      amount: centsToAmount(
        amountToCents(existing?.amount ?? 0) - amountToCents(outgoing.amount),
      ),
    });
  }

  const accountTransactions = [...transactions.values()];
  const balanceCents = calculateBalanceCents(accountTransactions);
  const reservedCents = calculateReservedCents(account.id, account.outgoing);

  return {
    balanceCents,
    reservedCents,
    availableCents: checkAccountRange(balanceCents, reservedCents),
    transactions: accountTransactions,
  };
}

export function checkAccountRange(
  balanceCents: bigint,
  reservedCents: bigint,
): bigint {
  const unreservedCents = balanceCents - reservedCents;
  const availableCents = unreservedCents > 0n ? unreservedCents : 0n;
  centsToAmount(balanceCents);
  centsToAmount(reservedCents);
  centsToAmount(availableCents);
  return availableCents;
}

function calculateBalanceCents(transactions: TransactionType[]): bigint {
  // Linked completed rows may be refunds, so status—not parentId—controls inclusion.
  const balanceInCents = transactions.reduce((total, transaction) => {
    if (transaction.status !== TransactionStatus.COMPLETED) {
      return total;
    }

    return total + amountToCents(transaction.amount);
  }, 0n);

  return balanceInCents;
}

function calculateReservedCents(
  accountId: number,
  outgoing: OutgoingTransaction[],
): bigint {
  return outgoing.reduce((total, hold) => {
    if (hold.status !== TransactionStatus.HELD || hold.parentId !== null) {
      return total;
    }

    const children = hold.children.filter(
      (child) => child.accountFromId === accountId,
    );

    // A failed child cancels the hold and releases its remaining amount.
    if (children.some((child) => child.status === TransactionStatus.FAILED)) {
      return total;
    }

    const completedCents = children.reduce(
      (sum, child) =>
        child.status === TransactionStatus.COMPLETED
          ? sum + amountToCents(child.amount)
          : sum,
      0n,
    );

    const remainingCents = amountToCents(hold.amount) - completedCents;
    return total + (remainingCents > 0n ? remainingCents : 0n);
  }, 0n);
}

export function calculateMonthlyStats(
  transactions: Iterable<MonthlyTransaction>,
  accounts: Array<{ id: number; currency: string }>,
): MonthlyStatType[] {
  const accountCurrencies = new Map(
    accounts.map((account) => [account.id, account.currency]),
  );
  const userAccountIds = new Set(accountCurrencies.keys());
  const monthlyStats = new Map<string, MonthlyAccumulator>();

  for (const transaction of transactions) {
    if (transaction.status !== TransactionStatus.COMPLETED) {
      continue;
    }

    const sourceIsOurs =
      transaction.accountFromId !== null &&
      userAccountIds.has(transaction.accountFromId);
    const destinationIsOurs =
      transaction.accountToId !== null &&
      userAccountIds.has(transaction.accountToId);

    // Transfers between the user's own accounts are not income or expense.
    if (sourceIsOurs === destinationIsOurs) {
      continue;
    }

    const incoming = destinationIsOurs;
    const accountId = incoming
      ? transaction.accountToId!
      : transaction.accountFromId!;
    const currency = accountCurrencies.get(accountId);

    if (!currency) {
      continue;
    }

    // Use UTC calendar boundaries, independent of the app server timezone.
    const year = transaction.createdAt.getUTCFullYear();
    const month = String(transaction.createdAt.getUTCMonth() + 1).padStart(
      2,
      '0',
    );
    const monthKey = `${year}-${month}`;
    const key = `${monthKey}:${currency}`;
    const stat = monthlyStats.get(key) ?? {
      month: monthKey,
      currency,
      incomeCents: 0n,
      expenseCents: 0n,
      count: 0,
    };
    const amountCents = amountToCents(transaction.amount);

    if (incoming) {
      stat.incomeCents += amountCents;
    } else {
      stat.expenseCents += amountCents;
    }

    stat.count += 1;
    monthlyStats.set(key, stat);
  }

  return [...monthlyStats.values()]
    .sort(
      (left, right) =>
        left.month.localeCompare(right.month) ||
        left.currency.localeCompare(right.currency),
    )
    .map((stat) => ({
      month: stat.month,
      currency: stat.currency,
      income: centsToAmount(stat.incomeCents),
      expense: centsToAmount(stat.expenseCents),
      count: stat.count,
    }));
}
