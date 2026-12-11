import { describe, expect, test } from '@jest/globals';
import {
  amountToCents,
  centsToAmount,
  MAX_SAFE_CENTS,
  parseAmountCents,
} from '../../dist/user/money.js';

describe('exact cents with the existing Float contract', () => {
  test('adds 0.1 and 0.2 without binary-float arithmetic', () => {
    expect(centsToAmount(amountToCents(0.1) + amountToCents(0.2))).toBe(0.3);
    expect(amountToCents(0.29)).toBe(29n);
    expect(amountToCents(-0.01)).toBe(-1n);
  });

  test.each([NaN, Infinity, -Infinity, 0.001, 1.005, 1e-7])(
    'does not round an invalid monetary input %s',
    (amount) => expect(parseAmountCents(amount)).toBeNull(),
  );

  test('keeps both audit cents during accumulation and rejects unsafe output', () => {
    let cents = 0n;
    for (let i = 0; i < 90072; i += 1) {
      cents += amountToCents(1_000_000_000);
    }
    cents += amountToCents(0.01) + amountToCents(0.01);
    expect(cents).toBe(9007200000000002n);
    expect(cents > MAX_SAFE_CENTS).toBe(true);
    expect(() => centsToAmount(cents)).toThrow(
      'Monetary value cannot be represented safely',
    );
    // Large intermediate totals can cancel exactly without order dependence.
    expect(centsToAmount(cents - 9007200000000000n)).toBe(0.02);
  });

  test('checks the JSON decimal round trip as well as MAX_SAFE_INTEGER', () => {
    expect(MAX_SAFE_CENTS).toBe(9007199254740991n);
    expect(() => centsToAmount(MAX_SAFE_CENTS)).toThrow();
    expect(() => centsToAmount(MAX_SAFE_CENTS + 1n)).toThrow();
    expect(() => centsToAmount(-MAX_SAFE_CENTS - 1n)).toThrow();
    expect(() => centsToAmount(9007199254740987n)).toThrow();
    expect(centsToAmount(9007199254740990n)).toBe(90071992547409.9);
  });

  test('does not reintroduce multiply-by-100 rounding below MAX_SAFE_INTEGER', () => {
    const amount = 35184372088832.02;
    expect(Math.round(amount * 100)).toBe(3518437208883203);
    expect(amountToCents(amount)).toBe(3518437208883202n);
    expect(centsToAmount(3518437208883202n)).toBe(amount);
  });
});
