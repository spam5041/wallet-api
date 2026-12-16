import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
if (!process.env.DATABASE_URL || process.env.WALLET_TEST_DB !== 'yes')
  throw Error(
    'Use an isolated seeded test database and set WALLET_TEST_DB=yes',
  );
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
after(() => db.end());
const url = process.env.API_URL ?? 'http://127.0.0.1:3917/graphql';
const replicas = new Set();
async function request(query) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  assert.equal(res.status, 200);
  const instance = res.headers.get('x-wallet-instance');
  if (instance) replicas.add(instance);
  const result = await res.json();
  assert.doesNotMatch(
    JSON.stringify(result),
    /stacktrace|PrismaClient|SELECT .* FROM|node_modules/i,
  );
  if (result.errors) {
    assert.equal(result.errors.length, 1);
    assert.deepEqual(Object.keys(result.errors[0].extensions), ['code']);
    return result.errors[0].extensions.code;
  }
  return Object.values(result.data)[0];
}
async function race(work) {
  replicas.clear();
  const results = await Promise.all(work);
  if (process.env.EXPECT_REPLICAS === '2')
    assert.deepEqual(replicas, new Set(['app-1', 'app-2']));
  if (process.env.EXPECT_REPLICAS === '1')
    assert.deepEqual(replicas, new Set(['app-1']));
  return results;
}
function post(from, to, value, key = randomUUID(), currency = 'USD') {
  const action =
    from !== null && to !== null
      ? 'transfer'
      : from !== null
        ? 'withdraw'
        : 'deposit';
  const ids =
    from !== null && to !== null
      ? 'from:' + from + ',to:' + to
      : 'accountId:' + (from ?? to);
  return request(
    `mutation{${action}(${ids},amount:"${value}",currency:"${currency}",idempotencyKey:"${key}")}`,
  );
}
async function account(initial = '0') {
  const {
    rows: [{ id }],
  } = await db.query(
    "WITH u AS (INSERT INTO users(name) VALUES($1) RETURNING id) INSERT INTO accounts(user_id,currency) SELECT id,'USD' FROM u RETURNING id",
    [randomUUID()],
  );
  if (initial !== '0')
    assert.equal(typeof (await post(null, id, initial)), 'number');
  return id;
}
async function check(id, balance, count) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT a.balance::text, a.balance>=a.reserved AS valid,
  count(m.id)::int AS count, a.balance=coalesce(sum(m.amount),0) AS reconciled
  FROM accounts a LEFT JOIN movements m ON a.id=m.account_id WHERE a.id=$1 GROUP BY a.id`,
    [id],
  );
  assert.deepEqual(row, { balance, count, valid: true, reconciled: true });
}
test('seed, UTC boundary, holds, missing user and query validation', async () => {
  const alice = await request(
    '{user(name:"Alice",historyLimit:1){accounts{id available transactions{amount} monthlyStats{month count income expense}}}}',
  );
  const a = alice.accounts[0];
  assert.equal(a.id, 101);
  assert.equal(a.available, '5423.68');
  assert.deepEqual(a.transactions, [{ amount: '-9.97' }]);
  assert.deepEqual(
    a.monthlyStats.find((x) => x.month === '2026-02'),
    { month: '2026-02', count: 9, income: '225.54', expense: '1212.33' },
  );
  assert.equal(await request('{user(name:"missing"){name}}'), 'USER_NOT_FOUND');
  assert.equal(
    await request('{user(name:"Alice",historyLimit:101){name}}'),
    'INVALID_LIMIT',
  );
  assert.equal(await post(101, null, '5423.69'), 'INSUFFICIENT_FUNDS');
  assert.equal(await post(101, 102, '5423.69'), 'INSUFFICIENT_FUNDS');
});
test('mutations, precision, rejection and immutable journal', async () => {
  const a = await account(),
    b = await account();
  const key = randomUUID();
  const op = await post(null, a, '9007199254740993.12', key);
  assert.equal(typeof op, 'number');
  assert.equal(await post(null, a, '9007199254740993.12', key), op);
  assert.equal(await post(null, b, '1', key), 'KEY_CONFLICT');
  const {
    rows: [{ name }],
  } = await db.query(
    'SELECT name FROM users JOIN accounts a ON users.id=a.user_id WHERE a.id=$1',
    [a],
  );
  const user = await request(
    `{user(name:"${name}"){accounts{balance transactions{amount}}}}`,
  );
  assert.equal(user.accounts[0].balance, '9007199254740993.12');
  assert.equal(user.accounts[0].transactions[0].amount, '9007199254740993.12');
  assert.equal(typeof (await post(a, null, '0.02')), 'number');
  const transfer = await post(a, b, '2.10');
  assert.equal(typeof transfer, 'number');
  assert.equal(
    (await db.query('SELECT count(*) FROM movements WHERE id=$1', [transfer]))
      .rows[0].count,
    '2',
  );
  assert.equal(await post(a, 103, '1'), 'CURRENCY_MISMATCH');
  assert.equal(await post(a, a, '1'), 'INVALID_ENDPOINTS');
  assert.equal(await post(a, 2147483647, '1'), 'ACCOUNT_NOT_FOUND');
  assert.equal(await post(null, a, '1.001'), 'INVALID_AMOUNT');
  assert.equal(
    await post(null, a, '1', randomUUID(), 'JPY'),
    'INVALID_CURRENCY',
  );
  await assert.rejects(
    db.query('UPDATE transactions SET amount=amount WHERE id=$1', [op]),
    /Immutable journal/,
  );
  await check(a, '9007199254740991.00', 3);
  await check(b, '2.10', 1);
});
test('recipient overflow rolls back debit and insertion inside PostgreSQL', async () => {
  const a = await account('100'),
    b = await account('999999999999999999.99');
  assert.equal(await post(a, b, '1'), 'BALANCE_LIMIT');
  const key = randomUUID();
  await assert.rejects(
    db.query(
      "INSERT INTO transactions(account_from,account_to,amount,status,request_key) VALUES($1,$2,1,'COMPLETED',$3)",
      [a, b, key],
    ),
    { code: '22003' },
  );
  assert.equal(
    (await db.query('SELECT id FROM transactions WHERE request_key=$1', [key]))
      .rowCount,
    0,
  );
  await check(a, '100.00', 1);
  await check(b, '999999999999999999.99', 1);
});
test('70 vs 60 from 100', async () => {
  const a = await account('100');
  const results = await race(['70', '60'].map((v) => post(a, null, v)));
  assert.equal(results.filter((x) => x === 'INSUFFICIENT_FUNDS').length, 1);
  assert.equal(results.filter((x) => typeof x === 'number').length, 1);
  await check(a, typeof results[0] === 'number' ? '30.00' : '40.00', 2);
});
test('oversubscribed withdrawals', async () => {
  const a = await account('100');
  const results = await race(
    Array.from({ length: 12 }, () => post(a, null, '20')),
  );
  assert.equal(results.filter((x) => x === 'INSUFFICIENT_FUNDS').length, 7);
  await check(a, '0.00', 6);
});
test('opposite transfers', async () => {
  const a = await account('100'),
    b = await account('100');
  const results = await race([post(a, b, '25'), post(b, a, '30')]);
  assert.ok(results.every(Number.isInteger));
  await check(a, '105.00', 3);
  await check(b, '95.00', 3);
});
test('parallel credit and debit', async () => {
  const a = await account('100');
  const results = await race([post(null, a, '3.33'), post(a, null, '1.11')]);
  assert.ok(results.every(Number.isInteger));
  await check(a, '102.22', 3);
});
test('simultaneous retries return one operation', async () => {
  const a = await account(),
    key = randomUUID();
  const results = await race(
    Array.from({ length: 12 }, () => post(null, a, '1.20', key)),
  );
  assert.equal(new Set(results).size, 1);
  assert.equal(typeof results[0], 'number');
  await check(a, '1.20', 1);
});

test('partial queries, aliases, fragments, empty accounts and case sensitivity', async () => {
  assert.deepEqual(await request('{user(name:"Alice"){name}}'), {
    name: 'Alice',
  });
  assert.deepEqual(
    await request('{user(name:"Dave"){name accounts{id} monthlyStats{month}}}'),
    { name: 'Dave', accounts: [], monthlyStats: [] },
  );
  assert.deepEqual(await request('{user(name:"alice"){accounts{id}}}'), {
    accounts: [{ id: 401 }],
  });
  const stats = await request(
    '{user(name:"Alice"){monthlyStats{accountId month income expense count}}}',
  );
  const user =
    await request(`{user(name:"Alice",historyLimit:0){ac:accounts{...A ... on Account {tx:transactions{amount}}} monthlyStats @skip(if:true){month}}}
 fragment A on Account {id monthlyStats{accountId month income expense count}}`);
  assert.deepEqual(
    user.ac.map((a) => a.id),
    [101, 102, 103, 104],
  );
  assert.ok(user.ac.every((a) => a.tx.length === 0));
  assert.deepEqual(
    user.ac.flatMap((a) => a.monthlyStats),
    stats.monthlyStats,
  );
  assert.equal(await request('{user(name:" "){name}}'), 'INVALID_NAME');
  assert.equal(
    await request('{user(name:"Alice",historyLimit:-1){name}}'),
    'INVALID_LIMIT',
  );
});

test('direct account edits, invalid keys and overdrafts cannot corrupt the ledger', async () => {
  const a = await account('10');
  for (const field of ['balance', 'reserved']) {
    await assert.rejects(
      db.query(`UPDATE accounts SET ${field}=1 WHERE id=$1`, [a]),
      /protected/,
    );
  }
  await assert.rejects(
    db.query(
      "INSERT INTO accounts(user_id,currency,balance) VALUES(1,'USD',1)",
    ),
    /start empty/,
  );
  await assert.rejects(
    db.query(
      "INSERT INTO transactions(account_from,amount,status,request_key) VALUES($1,1,'COMPLETED','bad key')",
      [a],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    db.query(
      "INSERT INTO transactions(account_from,amount,status,request_key) VALUES($1,11,'COMPLETED',$2)",
      [a, randomUUID()],
    ),
    { code: '23514' },
  );
  await assert.rejects(
    db.query(
      "INSERT INTO transactions(account_from,account_to,amount,status,request_key) VALUES($1,103,1,'COMPLETED',$2)",
      [a, randomUUID()],
    ),
    /Currency mismatch/,
  );
  await check(a, '10.00', 1);
});

test('concurrent reuse with disjoint payloads commits exactly one credit', async () => {
  const a = await account(),
    b = await account(),
    key = randomUUID();
  const results = await race([
    post(null, a, '1.01', key),
    post(null, b, '2.02', key),
  ]);
  assert.equal(results.filter(Number.isInteger).length, 1);
  assert.equal(results.filter((x) => x === 'KEY_CONFLICT').length, 1);
  const first = Number.isInteger(results[0]);
  await check(a, first ? '1.01' : '0.00', first ? 1 : 0);
  await check(b, first ? '0.00' : '2.02', first ? 0 : 1);
});

test('transfer and withdrawal retries survive changes to available balance', async () => {
  const a = await account('100'),
    b = await account(),
    key = randomUUID(),
    debit = randomUUID();
  const transfers = await race(
    Array.from({ length: 6 }, () => post(a, b, '100', key)),
  );
  assert.ok(Number.isInteger(transfers[0]));
  assert.equal(new Set(transfers).size, 1);
  assert.equal(await post(a, b, '100.00', key), transfers[0]);
  assert.equal(await post(a, b, '99', key), 'KEY_CONFLICT');
  assert.equal(await post(b, a, '100', key), 'KEY_CONFLICT');
  assert.equal(await post(a, b, '100', key, 'EUR'), 'KEY_CONFLICT');
  const withdrawals = await race(
    Array.from({ length: 6 }, () => post(b, null, '100', debit)),
  );
  assert.ok(Number.isInteger(withdrawals[0]));
  assert.equal(new Set(withdrawals).size, 1);
  await check(a, '0.00', 2);
  await check(b, '0.00', 2);
});

test('invalid inputs do not consume a key and available can be spent exactly', async () => {
  const a = await account(),
    key = randomUUID();
  for (const amount of [
    '0',
    '0.00',
    '-1',
    '1e2',
    '1.001',
    '1000000000000000000',
  ]) {
    assert.equal(await post(null, a, amount, key), 'INVALID_AMOUNT');
  }
  assert.equal(await post(null, 0, '1', key), 'INVALID_ACCOUNT');
  assert.equal(await post(null, a, '1', ''), 'INVALID_KEY');
  assert.equal(await post(a, null, '1', key), 'INSUFFICIENT_FUNDS');
  assert.equal(typeof (await post(null, a, '1.00')), 'number');
  assert.equal(typeof (await post(a, null, '1', key)), 'number');
  await check(a, '0.00', 2);
});

test('monthly totals exceed single-operation precision without rounding', async () => {
  const a = await account(),
    max = '999999999999999999.99';
  const {
    rows: [{ name }],
  } = await db.query(
    'SELECT name FROM users JOIN accounts a ON users.id=a.user_id WHERE a.id=$1',
    [a],
  );
  // All three postings share the same timestamp and run through the posting trigger.
  await db.query(
    `INSERT INTO transactions(account_from,account_to,amount,status,request_key,created_at)
 VALUES(NULL,$1,$2,'COMPLETED',$3,'2026-03-01 01:00+03'),
 ($1,NULL,$2,'COMPLETED',$4,'2026-03-01 01:00+03'),
 (NULL,$1,$2,'COMPLETED',$5,'2026-03-01 01:00+03')`,
    [a, max, randomUUID(), randomUUID(), randomUUID()],
  );
  const {
    accounts: [accountData],
  } = await request(
    `{user(name:"${name}",historyLimit:2){accounts{transactions{id amount} monthlyStats{month income expense count}}}}`,
  );
  assert.deepEqual(accountData.monthlyStats, [
    {
      month: '2026-02',
      income: '1999999999999999999.98',
      expense: max,
      count: 3,
    },
  ]);
  assert.deepEqual(
    accountData.transactions.map((t) => t.amount),
    [max, '-' + max],
  );
  assert.ok(accountData.transactions[0].id > accountData.transactions[1].id);
  await check(a, max, 3);
});
