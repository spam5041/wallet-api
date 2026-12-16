import assert from 'node:assert/strict';
// Called only by scripts/local.sh --verify while the private cluster is stopped.
for (const port of [13917, 13918]) {
  const base = 'http://127.0.0.1:' + port;
  const options = { signal: AbortSignal.timeout(6000) };
  const ready = await fetch(base + '/ready', options);
  assert.equal(ready.status, 503);
  const response = await fetch(base + '/graphql', {
    ...options,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{user(name:"Alice"){name}}' }),
  });
  assert.deepEqual(await response.json(), {
    data: null,
    errors: [
      {
        message: 'Internal error',
        extensions: { code: 'INTERNAL_SERVER_ERROR' },
      },
    ],
  });
  console.log(
    'Database unavailable on',
    port,
    'readiness 503 and masked GraphQL error',
  );
}
