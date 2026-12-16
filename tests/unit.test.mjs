import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  available,
  parseAmount,
  money,
  validateEndpoints,
} from '../dist/money.js';
test('reject non-positive, exponent, overflow and sub-cent input', () => {
  for (const s of [
    '0',
    '0.00',
    '-1',
    '1.000',
    '1e2',
    ' 1',
    'NaN',
    '1000000000000000000',
    '',
  ])
    assert.throws(() => parseAmount(s));
});
test('exact fixed point strings', () => {
  assert.equal(money(parseAmount('0.1').plus(parseAmount('0.2'))), '0.30');
  assert.equal(
    money(parseAmount('999999999999999999.99')),
    '999999999999999999.99',
  );
});
test('holds reduce available', () =>
  assert.equal(
    money(
      available({
        balance: parseAmount('100'),
        reserved: parseAmount('10.01'),
      }),
    ),
    '89.99',
  ));
test('distinct positive endpoints', () => {
  for (const pair of [
    [1, 1],
    [null, null],
    [0, 2],
  ])
    assert.throws(() => validateEndpoints(...pair));
  validateEndpoints(1, 2);
});
import { monthlyStats } from '../dist/user.service.js';
test('monthly expense is a positive magnitude', () => {
  const row = monthlyStats({
    accountId: 1,
    month: '2026-03',
    income: parseAmount('0.30'),
    expense: parseAmount('1.01').neg(),
    count: 3,
  });
  assert.deepEqual(row, {
    accountId: 1,
    month: '2026-03',
    income: '0.30',
    expense: '1.01',
    count: 3,
  });
});

import { WalletService } from '../dist/wallet.service.js';
import { userSelection } from '../dist/selection.js';
import { parse } from 'graphql';

test('currency, endpoints and keys fail before opening a transaction', async () => {
  const wallet = new WalletService({
    $transaction() {
      assert.fail('unexpected database call');
    },
  });
  for (const [args, code] of [
    [[1, 1, 'USD', '1', 'transfer'], 'INVALID_ENDPOINTS'],
    [[1, 2, 'usd', '1', 'transfer'], 'INVALID_CURRENCY'],
    [[1, 2, 'EUR', '1.001', 'transfer'], 'INVALID_AMOUNT'],
    [[1, 2, 'GBP', '1', ''], 'INVALID_KEY'],
    [[1, 2, 'GBP', '1', 'k'.repeat(129)], 'INVALID_KEY'],
  ]) {
    await assert.rejects(wallet.post(...args), { extensions: { code } });
  }
});
test('available remains exact at maximum scale', () => {
  assert.equal(
    money(
      available({
        balance: parseAmount('999999999999999999.99'),
        reserved: parseAmount('999999999999999999.98'),
      }),
    ),
    '0.01',
  );
});
test('aliases, repeated fragment spreads and conditional relations', () => {
  const [operation, fields] =
    parse(`query($skip:Boolean!){user(name:"Alice"){...F ...F monthlyStats @skip(if:$skip){month}}}
 fragment F on User{wallets: accounts{ history:transactions @include(if:true){amount} }}`).definitions;
  assert.deepEqual(
    userSelection({
      fieldNodes: operation.selectionSet.selections,
      variableValues: { skip: true },
      fragments: { F: fields },
    }),
    { accounts: true, transactions: true, monthlyStats: false },
  );
});
