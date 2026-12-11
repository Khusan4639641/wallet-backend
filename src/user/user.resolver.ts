import { Args, Float, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UserService } from './user.service.js';
import { TransactionType } from './types/transaction.type.js';
import { UserType } from './types/user.type.js';

@Resolver(() => UserType)
export class UserResolver {
  constructor(private readonly userService: UserService) {}

  @Query(() => UserType, { nullable: true })
  user(@Args('name') name: string) {
    return this.userService.findByName(name);
  }

  @Mutation(() => TransactionType)
  deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => Float }) amount: number,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    idempotencyKey?: string | null,
  ) {
    return this.userService.deposit(accountId, amount, idempotencyKey);
  }

  @Mutation(() => TransactionType)
  withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => Float }) amount: number,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    idempotencyKey?: string | null,
  ) {
    return this.userService.withdraw(accountId, amount, idempotencyKey);
  }

  @Mutation(() => TransactionType)
  transfer(
    @Args('fromAccountId', { type: () => Int }) fromAccountId: number,
    @Args('toAccountId', { type: () => Int }) toAccountId: number,
    @Args('amount', { type: () => Float }) amount: number,
    @Args('idempotencyKey', { type: () => String, nullable: true })
    idempotencyKey?: string | null,
  ) {
    return this.userService.transfer(
      fromAccountId,
      toAccountId,
      amount,
      idempotencyKey,
    );
  }
}
