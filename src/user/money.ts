import { WalletError } from './wallet.error.js';

export const MAX_OPERATION_AMOUNT = 1_000_000_000;
export const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

// Interpret the decimal value that JSON/GraphQL actually carries, without
// multiplying a binary float by 100 or rounding away fractional cents.
export function parseAmountCents(amount: number): bigint | null {
  if (!Number.isFinite(amount)) {
    return null;
  }

  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!match) {
    return null;
  }

  const [, sign, units, fraction = ''] = match;
  const cents = BigInt(units) * 100n + BigInt(fraction.padEnd(2, '0'));
  return sign === '-' ? -cents : cents;
}

export function amountToCents(amount: number): bigint {
  const cents = parseAmountCents(amount);
  if (cents === null) {
    throw moneyRangeError();
  }
  return cents;
}

export function centsToAmount(cents: bigint): number {
  if (cents < -MAX_SAFE_CENTS || cents > MAX_SAFE_CENTS) {
    throw moneyRangeError();
  }

  const amount = Number(cents) / 100;
  // Safe integer cents alone are insufficient: Float/JSON must also preserve
  // the exact decimal cent value (including near the upper end of the range).
  if (parseAmountCents(amount) !== cents) {
    throw moneyRangeError();
  }
  return amount;
}

function moneyRangeError(): WalletError {
  return new WalletError(
    'MONEY_RANGE_EXCEEDED',
    'Monetary value cannot be represented safely',
  );
}
