# Design decisions

Two NestJS processes serve the same GraphQL API behind Nginx. PostgreSQL
owns the balances, journal and locks. A request can reach either process,
including a retry after the first process has stopped.

## 1. Money type

[Amounts](prisma/schema.prisma) use PostgreSQL `NUMERIC(20,2)` and Prisma
Decimal. USD, EUR and GBP all have two fractional digits. The
[input validator](src/money.ts) checks the string before conversion so an
amount such as `1.005` fails instead of being rounded on insertion.

A binary floating-point value can lose cents before it reaches the database.
For example, converting `9007199254740993.12` to a JavaScript number yields
`9007199254740994`. GraphQL returns decimal strings, so the exact value and
trailing zeros such as `"5723.60"` survive a JSON round trip. Integer minor
units would also work, at the cost of a scale conversion at the API boundary.
Monthly sums stay in SQL numeric arithmetic and can exceed the limit for one
individual posting.

## 2. Primary keys and seed data

The [seed](prisma/migrations/20261201132417_data/migration.sql) inserts
explicit IDs. PostgreSQL does not advance a SERIAL sequence for an explicit
ID, so a first automatic insert could reuse ID 1. The
[wallet migration](prisma/migrations/20261217000000_wallet/migration.sql)
sets each sequence to the greater of its current value and the table's
highest ID. This retains all existing references and avoids moving a sequence
backward on an existing database.

On a fresh seed the first generated IDs are 11 for users, 1002 for accounts
and 71 for transactions. Rollbacks can leave gaps. An ID identifies a row
and does not count successful operations.

## 3. Balance and available funds

The [journal](prisma/migrations/20261217000000_wallet/migration.sql) stores
one row per operation. A missing source represents a deposit and a missing
destination represents a withdrawal. The `movements` view projects a transfer
as a negative and a positive amount with the same ID and timestamp.

Account balances are stored so a withdrawal need not sum the entire history
while holding a lock. A posting trigger updates both accounts in the same
transaction as the journal insert. Database checks enforce
`balance >= reserved >= 0`. The [integrity migration](prisma/migrations/20261217010000_account_integrity/migration.sql)
rejects direct balance and reserve edits. The guard assumes the posting
trigger is the only nested balance writer. The `account_discrepancies` view
recomputes balances and reserves independently for reconciliation.

Only completed entries affect the balance. Available funds equal
`balance - reserved`. An unresolved outgoing hold reserves the full amount.
An incoming hold adds nothing. A completed or failed child linked through
`parent_id` closes the entire hold. For example, entry 24 captures 64.50
of the 80.00 held by entry 23 and releases the rest. Hold 22 remains open,
so account 101 has 5723.68 in balance and 5423.68 available. New API calls
only create completed operations. The imported holds have no release API.

## 4. Monthly statistics

[UserService](src/user.service.ts) groups completed movements by account
and UTC calendar month. UTC makes the result independent of server settings.
For example, 1 March at 01:00 UTC+03 falls in February UTC.

Each credit increases income and each debit increases expense by its absolute
amount. Refunds and chargebacks follow the direction of funds. A transfer
between two accounts of one owner counts once on each account. This measures
account activity, so it should not be interpreted as the owner's net earnings.

The requested `User.monthlyStats` field lists the account series in ID order,
newest month first within each series. Select `accountId` to distinguish rows
or use `Account.monthlyStats`. Combining currencies would require exchange
rates outside the transfer contract. The history limit never truncates the
monthly totals.

## 5. Mutations and concurrency

A process-local lock cannot coordinate the two replicas. A
[posting](src/wallet.service.ts) runs at PostgreSQL `READ COMMITTED` and
holds its locks until commit or rollback.

1. Acquire a transaction-scoped advisory lock on the request key hash.
   Look up the full key, which has a unique index. A hash collision only
   makes unrelated requests wait.
2. Lock the affected accounts in ascending ID order with `FOR UPDATE`.
   Opposite transfers acquire the same locks in the same order.
3. For an existing request compare the endpoints, currency and decimal amount.
   Return the original ID on a match, even if the balance has since changed.
   Reject a changed payload with `KEY_CONFLICT`.
4. Check currency, available funds and recipient capacity on locked rows.
   Insert the operation and let the database apply both balance changes.

A waiting debit reads the balance left by the preceding writer. With 100
available and concurrent debits of 70 and 60, only one can succeed.
A failed credit rolls back the debit and key as well. If the client loses
the response, it can retry with the same key. This avoids issuing a second
payment after an uncertain network outcome.

## 6. Nested data in GraphQL

The [selection parser](src/selection.ts) follows aliases, fragments and
conditional directives. [Related reads](src/user.service.ts) share a
`REPEATABLE READ` snapshot so a concurrent transfer cannot appear in the
history alongside a balance from before that transfer.

| Requested fields | Measured SELECTs |
| --- | ---: |
| Name | 1 |
| Name and accounts | 2 |
| Name, accounts and monthly statistics | 3 |
| Full query including transaction history | 4 |

The first two queries fetch the user and ordered accounts. One SQL aggregate
covers all selected monthly series. One lateral query fetches bounded history
for all accounts, ordered by descending timestamp and ID. This avoids a
round trip per account. The [query counter](tests/query-count.mjs) measured
four SELECTs for the full query with one, three and four accounts. History
defaults to 50 entries per account, allows up to 100 and skips the query
when the limit is zero.

## 7. Database initialization

[Compose](docker-compose.yml) starts a single initialization service after
the PostgreSQL health check succeeds. It runs `prisma migrate deploy`.
Both applications wait for successful completion. The proxy waits for both
readiness checks. This keeps competing migrations out of application startup.

The initialization service can run again. Prisma records applied migrations,
including the original seed, so subsequent deployments skip them. Local
verification applied four migrations to an empty database, repeated deployment
and counted 70 seed transactions. Real deployments would need to separate
the demonstration data from schema initialization.

## 8. Docker image

The [Dockerfile](Dockerfile) separates initialization, compilation and runtime.
The initialization stage installs the locked dependencies and generates
the Prisma client. The build stage compiles TypeScript and prunes development
packages. The final application image uses Node.js 24 on Debian slim with
OpenSSL and copies the package manifest, compiled application and production
dependencies. It runs as the unprivileged `node` user.

The migration service keeps the CLI it needs without requiring the application
processes to run the build toolchain. Docker was unavailable during local
verification. Image size, cold startup time, Compose DNS refresh and volume
persistence remain unmeasured.

## 9. Template conventions

The application retains NestJS, code-first GraphQL, strict TypeScript, Prisma
migrations and shutdown hooks. A single service can post both sides of a
transfer within one database transaction. Splitting the gateway, ledger and
statistics into separate services would introduce network failures and
coordination costs for operations that share the same data.

The [proxy](nginx.conf) distributes requests without session affinity.
A process-local balance cache would risk stale reads after writes on another
replica. Database reads and row locks keep the two processes consistent.
The existing Node.js test runner covers the application without a separate
test framework. The local configuration assumes a trusted host. Public
deployment requires authentication, TLS and restricted database privileges.

## 10. Division of responsibilities and verification

The application validates commands, checks funds and defines the GraphQL
contract. PostgreSQL enforces journal integrity, applies postings and
serializes competing writes. Prisma handles client generation and migration
tracking. Nginx routes requests and temporarily avoids unreachable peers.

The [integration suite](tests/integration.test.mjs) checks the committed
database state after each race. It also forces recipient overflow inside the
posting trigger to verify rollback independently of the API's capacity check.
The [verification script](scripts/local.sh) runs the suite directly and
through Nginx, checks both instance IDs, stops one replica and then tests
a database outage. Finally it compares the recovered responses with the
[seed results](README.md#seed-responses). These checks exercise local
processes with loopback addresses. Container startup still needs a Docker run.
