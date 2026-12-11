import {
  Field,
  Float,
  GraphQLISODateTime,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../../generated/prisma/enums.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class TransactionType {
  @Field(() => Int)
  id!: number;

  @Field(() => Float)
  amount!: number;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}
