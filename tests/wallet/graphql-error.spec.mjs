import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { formatGraphQLError } from '../../dist/graphql-error.js';
import { Prisma } from '../../dist/generated/prisma/client.js';
import { WalletError } from '../../dist/user/wallet.error.js';

afterEach(() => jest.restoreAllMocks());

function format(error) {
  const wrapped = new GraphQLError(error.message, {
    originalError: error,
    path: ['deposit'],
  });
  return formatGraphQLError(
    {
      ...wrapped.toJSON(),
      extensions: { stacktrace: ['secret'], originalError: { sql: 'secret' } },
    },
    wrapped,
  );
}

describe('GraphQL error boundary', () => {
  test.each([
    ['BAD_USER_INPUT', 'Invalid amount'],
    ['ACCOUNT_NOT_FOUND', 'Account not found'],
    ['INSUFFICIENT_FUNDS', 'Insufficient available funds'],
    [
      'IDEMPOTENCY_CONFLICT',
      'Idempotency key was already used with different parameters',
    ],
    ['MONEY_RANGE_EXCEEDED', 'Monetary value cannot be represented safely'],
  ])('preserves a safe domain error %s', (code, message) => {
    expect(format(new WalletError(code, message))).toEqual({
      message,
      path: ['deposit'],
      locations: undefined,
      extensions: { code },
    });
  });

  test.each([
    [
      'P2010',
      { driverAdapterError: { cause: { originalCode: '55P03' } } },
      'LOCK_TIMEOUT',
    ],
    ['P2010', { code: '55P03' }, 'LOCK_TIMEOUT'],
    ['P2028', { timeout: 10000 }, 'TRANSACTION_TIMEOUT'],
    ['P2010', { code: 'P0001' }, 'INTERNAL_SERVER_ERROR'],
    ['P2028', {}, 'INTERNAL_SERVER_ERROR'],
  ])('logs and sanitizes %s (%s)', (code, meta, expected) => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const error = new Prisma.PrismaClientKnownRequestError(
      'Prisma SQL SELECT secret, password, PostgreSQL diagnostics',
      { code, meta, clientVersion: 'test' },
    );
    const result = format(error);
    expect(result.extensions).toEqual({ code: expected });
    expect(JSON.stringify(result)).not.toMatch(
      /secret|Prisma|SQL|PostgreSQL|stacktrace|originalError|10000/,
    );
    expect(log).toHaveBeenCalledWith(error);
  });

  test('keeps an unexpected failure visible in logs and masks it in development', () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const error = new Error('Unexpected SELECT SQL with a secret stack');
    expect(format(error)).toMatchObject({
      message: 'Internal server error',
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
    expect(log).toHaveBeenCalledWith(error);
  });

  test('retains GraphQL request validation messages without internal extensions', () => {
    const error = new GraphQLError('Unknown field', {
      extensions: { code: 'GRAPHQL_VALIDATION_FAILED', stacktrace: ['secret'] },
    });
    expect(formatGraphQLError(error.toJSON(), error)).toMatchObject({
      message: 'Unknown field',
      extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
    });
  });
});
