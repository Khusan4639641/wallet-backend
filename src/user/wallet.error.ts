import { HttpException, HttpStatus } from '@nestjs/common';

export type WalletErrorCode =
  | 'BAD_USER_INPUT'
  | 'ACCOUNT_NOT_FOUND'
  | 'INSUFFICIENT_FUNDS'
  | 'IDEMPOTENCY_CONFLICT'
  | 'MONEY_RANGE_EXCEEDED';

export class WalletError extends HttpException {
  constructor(
    readonly code: WalletErrorCode,
    message: string,
  ) {
    super(
      { message, code },
      code === 'ACCOUNT_NOT_FOUND'
        ? HttpStatus.NOT_FOUND
        : code === 'IDEMPOTENCY_CONFLICT'
          ? HttpStatus.CONFLICT
          : HttpStatus.BAD_REQUEST,
    );
  }
}
