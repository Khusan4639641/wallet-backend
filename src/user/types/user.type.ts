import { Field, ObjectType } from '@nestjs/graphql';
import { AccountType } from './account.type.js';
import { MonthlyStatType } from './monthly-stat.type.js';

@ObjectType()
export class UserType {
  @Field()
  name!: string;

  @Field(() => [AccountType])
  accounts!: AccountType[];

  @Field(() => [MonthlyStatType])
  monthlyStats!: MonthlyStatType[];
}
