import { Injectable } from '@nestjs/common';
import { Prisma } from './generated/prisma/client.js';
import { PrismaService } from './prisma/prisma.service.js';
import { available, fail, parseAmount, validateEndpoints } from './money.js';

type LockedAccount = {
  id: number;
  currency: string;
  balance: Prisma.Decimal;
  reserved: Prisma.Decimal;
};
@Injectable()
export class WalletService {
  constructor(private readonly db: PrismaService) {}
  async post(
    from: number | null,
    to: number | null,
    currency: string,
    value: string,
    key: string,
  ) {
    validateEndpoints(from, to);
    const amount = parseAmount(value);
    if (!['USD', 'EUR', 'GBP'].includes(currency)) fail('INVALID_CURRENCY');
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key)) fail('INVALID_KEY');
    const ids = [from, to].filter((id): id is number => id !== null);
    return this.db.$transaction(
      async (tx) => {
        // Serialize even conflicting payloads that touch disjoint accounts.
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key},0))`;
        const previous = await tx.transaction.findUnique({
          where: { requestKey: key },
        });
        const accounts = await tx.$queryRaw<LockedAccount[]>`
     SELECT id,currency,balance,reserved FROM accounts
     WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
        if (previous) {
          if (
            previous.accountFromId !== from ||
            previous.accountToId !== to ||
            !previous.amount.eq(amount) ||
            accounts.some((a) => a.currency !== currency)
          )
            fail('KEY_CONFLICT');
          return previous.id;
        }
        if (accounts.length !== ids.length) fail('ACCOUNT_NOT_FOUND');
        if (accounts.some((a) => a.currency !== currency))
          fail('CURRENCY_MISMATCH');
        const source = accounts.find((a) => a.id === from);
        if (source && available(source).lt(amount)) fail('INSUFFICIENT_FUNDS');
        const target = accounts.find((a) => a.id === to);
        if (
          target &&
          amount.gt(
            new Prisma.Decimal('999999999999999999.99').minus(target.balance),
          )
        )
          fail('BALANCE_LIMIT');
        // The AFTER INSERT trigger applies both legs or rolls back this insert.
        const operation = await tx.transaction.create({
          data: {
            accountFromId: from,
            accountToId: to,
            amount,
            status: 'COMPLETED',
            requestKey: key,
          },
        });
        return operation.id;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}
