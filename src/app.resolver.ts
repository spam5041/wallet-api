import type { GraphQLResolveInfo } from 'graphql';
import { userSelection } from './selection.js';
import { UseFilters } from '@nestjs/common';
import { WalletFilter } from './wallet.filter.js';
import {
  Args,
  ArgsType,
  Field,
  Int,
  Info,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from '@nestjs/graphql';
import { WalletService } from './wallet.service.js';
import { UserService } from './user.service.js';

@ObjectType()
class Transaction {
  @Field(() => Int) id!: number;
  @Field() amount!: string;
  @Field() createdAt!: Date;
}
@ObjectType()
class MonthlyStats {
  @Field(() => Int) accountId!: number;
  @Field() month!: string;
  @Field() income!: string;
  @Field() expense!: string;
  @Field(() => Int) count!: number;
}
@ObjectType()
class Account {
  @Field(() => Int) id!: number;
  @Field() currency!: string;
  @Field() balance!: string;
  @Field() available!: string;
  @Field(() => [Transaction]) transactions!: Transaction[];
  @Field(() => [MonthlyStats]) monthlyStats!: MonthlyStats[];
}
@ObjectType()
class User {
  @Field() name!: string;
  @Field(() => [Account]) accounts!: Account[];
  @Field(() => [MonthlyStats]) monthlyStats!: MonthlyStats[];
}
@ArgsType()
class Payment {
  @Field() currency!: string;
  @Field() amount!: string;
  @Field() idempotencyKey!: string;
}
@Resolver()
@UseFilters(WalletFilter)
export class AppResolver {
  constructor(
    private readonly wallet: WalletService,
    private readonly users: UserService,
  ) {}
  @Query(() => String)
  ping() {
    return 'pong';
  }
  @Query(() => User)
  user(
    @Info() info: GraphQLResolveInfo,
    @Args('name') name: string,
    @Args('historyLimit', { type: () => Int, defaultValue: 50 }) limit: number,
  ) {
    return this.users.getUser(name, limit, userSelection(info));
  }
  @Mutation(() => Int)
  deposit(
    @Args('accountId', { type: () => Int }) id: number,
    @Args() p: Payment,
  ) {
    return this.wallet.post(null, id, p.currency, p.amount, p.idempotencyKey);
  }
  @Mutation(() => Int)
  withdraw(
    @Args('accountId', { type: () => Int }) id: number,
    @Args() p: Payment,
  ) {
    return this.wallet.post(id, null, p.currency, p.amount, p.idempotencyKey);
  }
  @Mutation(() => Int)
  transfer(
    @Args('from', { type: () => Int }) from: number,
    @Args('to', { type: () => Int }) to: number,
    @Args() p: Payment,
  ) {
    return this.wallet.post(from, to, p.currency, p.amount, p.idempotencyKey);
  }
}
