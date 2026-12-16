import { GraphQLError } from 'graphql';
import { Prisma } from './generated/prisma/client.js';

export function fail(code: string): never {
  throw new GraphQLError(code.replaceAll('_', ' '), { extensions: { code } });
}
export function parseAmount(value: string) {
  if (!/^(0|[1-9]\d{0,17})(\.\d{1,2})?$/.test(value)) fail('INVALID_AMOUNT');
  const amount = new Prisma.Decimal(value);
  if (!amount.gt(0)) fail('INVALID_AMOUNT');
  return amount;
}
export function money(value: Prisma.Decimal) {
  return value.toFixed(2);
}
export function available(a: {
  balance: Prisma.Decimal;
  reserved: Prisma.Decimal;
}) {
  return a.balance.minus(a.reserved);
}
export function validateEndpoints(from: number | null, to: number | null) {
  if (from === to) fail('INVALID_ENDPOINTS');
  if ((from !== null && from <= 0) || (to !== null && to <= 0))
    fail('INVALID_ACCOUNT');
}
