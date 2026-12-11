import { Field, Float, ObjectType } from '@nestjs/graphql';
import { TransactionType } from './transaction.type.js';

@ObjectType()
export class AccountType {
  @Field()
  currency!: string;

  @Field(() => Float)
  balance!: number;

  @Field(() => Float)
  available!: number;

  @Field(() => [TransactionType])
  transactions!: TransactionType[];
}
