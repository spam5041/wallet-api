import assert from 'node:assert/strict';
const url = process.env.API_URL ?? 'http://127.0.0.1:3917/graphql';
const query = `query Wallet($name: String!) {
  user(name: $name) {
    name
    accounts {
      currency
      balance
      available
      transactions { amount createdAt }
    }
    monthlyStats { month income expense count }
  }
}`;
console.log(
  '## Seed responses\n\nCaptured from the running GraphQL endpoint with this query and each indicated name.\n\n```graphql\n' +
    query +
    '\n```',
);
for (const name of ['Alice', 'Bob', 'Charlie']) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { name } }),
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.errors, undefined);
  assert.equal(result.data.user.name, name);
  console.error(
    name,
    res.headers.get('x-wallet-instance'),
    result.data.user.accounts.length,
  );
  console.log(
    '\n### ' +
      name +
      '\n\n```json\n' +
      JSON.stringify(result, null, 2) +
      '\n```',
  );
}
