import { unwrapResolverError } from '@apollo/server/errors';
import { Logger } from '@nestjs/common';
import { GraphQLFormattedError } from 'graphql';
import { Prisma } from './generated/prisma/client.js';
import { WalletError } from './user/wallet.error.js';

const logger = new Logger('GraphQL');
const requestErrorCodes = new Set([
  'GRAPHQL_PARSE_FAILED',
  'GRAPHQL_VALIDATION_FAILED',
  'BAD_USER_INPUT',
  'BAD_REQUEST',
  'OPERATION_RESOLUTION_FAILURE',
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function formatGraphQLError(
  formatted: GraphQLFormattedError,
  error: unknown,
): GraphQLFormattedError {
  const original = unwrapResolverError(error);
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'Internal server error';

  if (original instanceof WalletError) {
    code = original.code;
    message = original.message;
  } else if (
    !formatted.path &&
    typeof formatted.extensions?.code === 'string' &&
    requestErrorCodes.has(formatted.extensions.code)
  ) {
    code = formatted.extensions.code;
    message = formatted.message;
  } else {
    // Keep unexpected failures visible to operators, including their original
    // stack and database diagnostics. Never copy these into the API response.
    logger.error(original);

    if (original instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = original.meta;
      const cause = record(record(meta?.driverAdapterError)?.cause);
      const postgresCode = meta?.code ?? cause?.originalCode ?? cause?.code;
      if (postgresCode === '55P03') {
        code = 'LOCK_TIMEOUT';
        message = 'Account is busy; operation was not completed';
      } else if (
        original.code === 'P2028' &&
        (typeof meta?.timeout === 'number' ||
          /timeout|timed out|expired|given time/i.test(original.message))
      ) {
        code = 'TRANSACTION_TIMEOUT';
        message = 'Operation exceeded its time limit';
      }
    }
  }

  return {
    message,
    locations: formatted.locations,
    path: formatted.path,
    extensions: { code },
  };
}
