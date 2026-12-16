import assert from 'node:assert/strict';
import pg from 'pg';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { UserService } from '../dist/user.service.js';

// Count actual SELECTs at the adapter boundary without logging values.
const original = pg.Client.prototype.query;
let selects = 0;
pg.Client.prototype.query = function (config, ...args) {
  if (/^\s*SELECT\b/i.test(typeof config === 'string' ? config : config.text))
    selects++;
  return original.call(this, config, ...args);
};
const db = new PrismaService();
try {
  const users = new UserService(db);
  for (const name of ['alice', 'Bob', 'Alice']) {
    selects = 0;
    const user = await users.getUser(name, 50);
    console.log(name, user.accounts.length, 'accounts', selects, 'SELECTs');
    assert.equal(selects, 4);
  }
  for (const [accounts, transactions, monthlyStats, expected] of [
    [false, false, false, 1],
    [true, false, false, 2],
    [true, false, true, 3],
    [false, false, true, 2],
  ]) {
    selects = 0;
    await users.getUser('Alice', 50, { accounts, transactions, monthlyStats });
    console.log({ accounts, transactions, monthlyStats, selects });
    assert.equal(selects, expected);
  }
} finally {
  pg.Client.prototype.query = original;
  await db.$disconnect();
}
