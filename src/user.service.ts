import { Injectable } from '@nestjs/common';
import { Prisma } from './generated/prisma/client.js';
import { PrismaService } from './prisma/prisma.service.js';
import { available, fail, money } from './money.js';

type Movement = {
  accountId: number;
  id: number;
  amount: Prisma.Decimal;
  createdAt: Date;
};
type Totals = {
  accountId: number;
  month: string;
  income: Prisma.Decimal;
  expense: Prisma.Decimal;
  count: number;
};

export function monthlyStats(row: Totals) {
  return {
    ...row,
    income: money(row.income),
    expense: money(row.expense.abs()),
  };
}
@Injectable()
export class UserService {
  constructor(private readonly db: PrismaService) {}
  getUser(
    name: string,
    historyLimit: number,
    fields = { accounts: true, transactions: true, monthlyStats: true },
  ) {
    if (!name.trim() || name.length > 128 || name.includes('\0'))
      fail('INVALID_NAME');
    if (historyLimit < 0 || historyLimit > 100) fail('INVALID_LIMIT');
    if (!fields.accounts && !fields.monthlyStats) {
      return this.db.user
        .findUnique({ where: { name }, select: { name: true } })
        .then((user) => user ?? fail('USER_NOT_FOUND'));
    }
    return this.db.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { name },
          include: {
            accounts: fields.accounts ? { orderBy: { id: 'asc' } } : false,
          },
        });
        if (!user) fail('USER_NOT_FOUND');
        const history =
          !fields.transactions || historyLimit === 0
            ? []
            : await tx.$queryRaw<Movement[]>`
 SELECT a.id AS "accountId",m.id,m.amount,m.created_at AS "createdAt"
 FROM accounts a CROSS JOIN LATERAL (
   SELECT id,amount,created_at FROM movements WHERE account_id=a.id
   ORDER BY created_at DESC,id DESC LIMIT ${historyLimit}
 ) m WHERE a.user_id=${user.id}
 ORDER BY a.id,m.created_at DESC,m.id DESC`;
        const rows = !fields.monthlyStats
          ? []
          : await tx.$queryRaw<Totals[]>`
 SELECT account_id AS "accountId",to_char(created_at AT TIME ZONE 'UTC','YYYY-MM') AS month,
 sum(greatest(amount,0)) AS income,sum(least(amount,0)) AS expense,count(*)::int AS count
 FROM movements JOIN accounts a ON a.id=account_id WHERE a.user_id=${user.id}
 GROUP BY account_id,month ORDER BY account_id,month DESC`;
        const stats = rows.map(monthlyStats);
        const byAccount = Map.groupBy(history, (t) => t.accountId);
        const statsByAccount = Map.groupBy(stats, (t) => t.accountId);
        return {
          name: user.name,
          monthlyStats: stats,
          accounts: (user.accounts ?? []).map((a) => ({
            id: a.id,
            currency: a.currency,
            balance: money(a.balance),
            available: money(available(a)),
            transactions: (byAccount.get(a.id) ?? []).map((t) => ({
              ...t,
              amount: money(t.amount),
            })),
            monthlyStats: statsByAccount.get(a.id) ?? [],
          })),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
