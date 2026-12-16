# Wallet API

A GraphQL wallet built with TypeScript, NestJS, Apollo, Prisma and PostgreSQL.
Two stateless application instances share a transaction journal behind Nginx.

[Query](#query) · [Mutations](#mutations) · [Tests](#tests) · [Design decisions](DECISIONS.md) · [Alice](#alice) · [Bob](#bob) · [Charlie](#charlie)

## Quick start

From the repository root, use Docker with Compose v2. Make is optional.

```bash
make up
```

Alternatively, run `docker compose up`. Use `docker compose up --build` after
editing the application. The init service applies migrations and seed data
before the two application instances start. Nginx waits for both readiness checks.

| Service | Default URL |
| --- | --- |
| GraphQL | [http://127.0.0.1:3917/graphql](http://127.0.0.1:3917/graphql) |
| Readiness | [http://127.0.0.1:3917/ready](http://127.0.0.1:3917/ready) |

Use `make up background=yes` to run in the background. Stop with `make down`
or `docker compose down`. The named PostgreSQL volume retains balances and history.

The defaults are for local development. See [.env.example](.env.example) for
`WALLET_PORT` and `POSTGRES_PASSWORD`. Set a URL-safe password before initializing
the volume. Compose supplies `DATABASE_URL` to the services. The API has no
authentication or TLS. Keep it on a trusted host.

**Verification scope.** The application, database and two replicas were tested
locally behind Nginx. Docker was unavailable during verification. The image
build, Compose startup, Docker DNS and volume lifecycle remain unverified.

## Query

```graphql
query {
  user(name: "Alice") {
    name
    accounts {
      currency
      balance
      available
      transactions {
        amount
        createdAt
      }
    }
    monthlyStats {
      month
      income
      expense
      count
    }
  }
}
```

The [complete responses](#seed-responses) below use the same fields for each
name. These are the accounts returned before any mutations, in account ID order.

| User | Currency | Balance | Available | Movements returned |
| --- | --- | ---: | ---: | ---: |
| [Alice](#alice) | USD | 5723.68 | 5423.68 | 22 |
| Alice | USD | 501.23 | 301.23 | 3 |
| Alice | EUR | 972.62 | 972.62 | 7 |
| Alice | GBP | 0.00 | 0.00 | 0 |
| [Bob](#bob) | USD | 620.57 | 560.57 | 13 |
| Bob | EUR | 309.40 | 309.40 | 5 |
| Bob | EUR | 150.00 | 116.67 | 2 |
| [Charlie](#charlie) | USD | 1047.23 | 1047.23 | 6 |
| Charlie | GBP | 0.00 | 0.00 | 0 |

- Names are case-sensitive. Request `accounts { id currency }` to distinguish
  accounts in the same currency and obtain IDs for mutations.
- `balance` includes completed movements. `available` subtracts open outgoing
  holds. Amounts are decimal strings with two fractional digits.
- History lists the latest 50 completed movements per account by default.
  `user(name: "Alice", historyLimit: 5)` changes the per-account limit from
  0 to 100. Debits have negative amounts.
- Statistics cover all populated UTC months independently of the history
  limit. Each row represents one account in one month. `count` counts movements.
  Request `monthlyStats { accountId month income expense count }` to identify
  each series, or select `monthlyStats` inside `accounts`.

## Mutations

Run each operation separately. These examples change seed balances. To reproduce
the snapshots, query the original seed before submitting mutations.

```graphql
mutation Credit {
  deposit(accountId: 101, amount: "20.10", currency: "USD", idempotencyKey: "demo-in-1")
}
```

```graphql
mutation Debit {
  withdraw(accountId: 101, amount: "3.25", currency: "USD", idempotencyKey: "demo-out-1")
}
```

```graphql
mutation Send {
  transfer(from: 101, to: 201, amount: "10.00", currency: "USD", idempotencyKey: "demo-send-1")
}
```

Each operation returns its integer transaction ID. Send a positive decimal
string with up to 18 digits before the decimal point and at most two after it.
Transfers require distinct accounts in the same currency. USD, EUR and GBP
are supported. There is no currency conversion.

Use a unique `idempotencyKey` for each new command. Valid keys contain 1–128
ASCII letters, digits or characters from `._:-`. After a network failure,
retry the original arguments with the same key to obtain the committed ID.
A changed valid command with an already committed key returns `KEY_CONFLICT`.
Other errors include `USER_NOT_FOUND`, `INVALID_AMOUNT`, `CURRENCY_MISMATCH`
and `INSUFFICIENT_FUNDS`. Read the code from `errors[].extensions.code`.

## Tests

### Check the replicas

With Compose running, inspect both services and repeat the readiness request.

```bash
docker compose ps
for i in 1 2 3 4; do curl -fsS http://127.0.0.1:3917/ready; echo; done
```

Look for both `app-1` and `app-2` in the responses. GraphQL responses also
include `X-Wallet-Instance`. Run `docker compose stop app-1`, repeat the check
against the remaining instance, then run `docker compose start app-1`.

### Local verification without Docker

Use Node.js 24.15+ with npm, Bash, curl, PostgreSQL tools including `initdb`
and `pg_ctl`, and Nginx 1.28 on PATH. Run as an unprivileged user.

```bash
npm ci
bash scripts/local.sh --verify
```

The verification script builds the app, runs lint and tests, applies migrations
twice and checks the [seed responses](#seed-responses). It stops one replica,
then tests a database outage and recovery. Each run retains an isolated test
database under `.local/db` for inspection. Run `npm test` for unit tests alone.

For interactive use, run `bash scripts/local.sh` without `--verify`.
The [local endpoint](http://127.0.0.1:13919/graphql) proxies to ports 13917
and 13918. The project database uses loopback port 55319 with local trust
authentication. Ctrl+C stops the processes. Stop this launcher before running
verification. Use a trusted development host.

### Observed results

- 8 unit tests passed. All 14 integration scenarios passed directly and
  again through Nginx. Coverage includes simultaneous withdrawals, opposing
  transfers, duplicate commands and rollback on recipient overflow.
- PostgreSQL 14.13 applied four migrations with 70 seed transactions.
  A second deployment found no pending migrations. Reconciliation with
  `SELECT * FROM account_discrepancies;` returned zero rows.
- The full query used four SELECTs for users with one, three and four accounts.
  A name-only query used one SELECT.
- With one replica down, four GraphQL requests succeeded through Nginx.
  During a database outage both readiness endpoints returned HTTP 503.
  After recovery the following responses matched the original captures.

## Seed responses

Captured from the running GraphQL endpoint with this query and each indicated name.

```graphql
query Wallet($name: String!) {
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
}
```

### Alice

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": "5723.68",
          "available": "5423.68",
          "transactions": [
            {
              "amount": "-9.97",
              "createdAt": "2026-12-01T11:00:00.000Z"
            },
            {
              "amount": "500.00",
              "createdAt": "2026-03-20T15:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2026-03-12T12:00:00.000Z"
            },
            {
              "amount": "-64.50",
              "createdAt": "2026-03-07T13:00:00.000Z"
            },
            {
              "amount": "100.00",
              "createdAt": "2026-03-01T01:00:00.000Z"
            },
            {
              "amount": "-1100.00",
              "createdAt": "2026-02-20T15:00:00.000Z"
            },
            {
              "amount": "75.25",
              "createdAt": "2026-02-15T13:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-12T13:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-11T13:00:00.000Z"
            },
            {
              "amount": "-33.33",
              "createdAt": "2026-02-10T13:00:00.000Z"
            },
            {
              "amount": "49.99",
              "createdAt": "2026-02-03T14:00:00.000Z"
            },
            {
              "amount": "-12.34",
              "createdAt": "2026-02-01T07:30:00.000Z"
            },
            {
              "amount": "0.30",
              "createdAt": "2026-02-01T03:00:00.000Z"
            },
            {
              "amount": "-20.00",
              "createdAt": "2026-02-01T02:59:59.999Z"
            },
            {
              "amount": "50.00",
              "createdAt": "2026-01-25T14:00:00.000Z"
            },
            {
              "amount": "-199.99",
              "createdAt": "2026-01-20T17:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2026-01-15T12:00:00.000Z"
            },
            {
              "amount": "-1000.00",
              "createdAt": "2026-01-10T15:00:00.000Z"
            },
            {
              "amount": "-45.67",
              "createdAt": "2026-01-06T06:00:00.000Z"
            },
            {
              "amount": "0.20",
              "createdAt": "2026-01-02T13:05:00.000Z"
            },
            {
              "amount": "0.10",
              "createdAt": "2026-01-02T13:00:00.000Z"
            },
            {
              "amount": "2500.10",
              "createdAt": "2025-12-15T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23",
          "transactions": [
            {
              "amount": "-500.00",
              "createdAt": "2026-03-20T15:00:00.000Z"
            },
            {
              "amount": "1.23",
              "createdAt": "2026-02-01T03:00:01.000Z"
            },
            {
              "amount": "1000.00",
              "createdAt": "2026-01-10T15:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62",
          "transactions": [
            {
              "amount": "-0.10",
              "createdAt": "2026-03-26T13:00:00.000Z"
            },
            {
              "amount": "0.70",
              "createdAt": "2026-03-25T13:00:00.000Z"
            },
            {
              "amount": "19.99",
              "createdAt": "2026-03-03T13:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-24T13:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-23T13:00:00.000Z"
            },
            {
              "amount": "-19.99",
              "createdAt": "2026-02-22T13:00:00.000Z"
            },
            {
              "amount": "1012.00",
              "createdAt": "2026-02-20T15:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": []
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-12",
          "income": "0.00",
          "expense": "9.97",
          "count": 1
        },
        {
          "month": "2026-03",
          "income": "3000.10",
          "expense": "64.50",
          "count": 3
        },
        {
          "month": "2026-02",
          "income": "225.54",
          "expense": "1212.33",
          "count": 9
        },
        {
          "month": "2026-01",
          "income": "2550.40",
          "expense": "1265.66",
          "count": 8
        },
        {
          "month": "2025-12",
          "income": "2500.10",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-03",
          "income": "0.00",
          "expense": "500.00",
          "count": 1
        },
        {
          "month": "2026-02",
          "income": "1.23",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-01",
          "income": "1000.00",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-03",
          "income": "20.69",
          "expense": "0.10",
          "count": 3
        },
        {
          "month": "2026-02",
          "income": "1012.00",
          "expense": "59.97",
          "count": 4
        }
      ]
    }
  }
}
```

### Bob

```json
{
  "data": {
    "user": {
      "name": "Bob",
      "accounts": [
        {
          "currency": "USD",
          "balance": "620.57",
          "available": "560.57",
          "transactions": [
            {
              "amount": "-400.00",
              "createdAt": "2026-04-20T13:00:00.000Z"
            },
            {
              "amount": "400.00",
              "createdAt": "2026-04-05T13:00:00.000Z"
            },
            {
              "amount": "10.00",
              "createdAt": "2026-03-19T13:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-17T13:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-16T13:00:00.000Z"
            },
            {
              "amount": "-0.10",
              "createdAt": "2026-03-15T13:00:00.000Z"
            },
            {
              "amount": "-400.00",
              "createdAt": "2026-03-10T13:00:00.000Z"
            },
            {
              "amount": "-88.88",
              "createdAt": "2026-03-01T10:59:59.999Z"
            },
            {
              "amount": "-500.00",
              "createdAt": "2026-02-18T15:00:00.000Z"
            },
            {
              "amount": "-75.25",
              "createdAt": "2026-02-15T13:00:00.000Z"
            },
            {
              "amount": "125.00",
              "createdAt": "2026-02-02T13:00:00.000Z"
            },
            {
              "amount": "-250.00",
              "createdAt": "2026-01-20T13:00:00.000Z"
            },
            {
              "amount": "1800.00",
              "createdAt": "2026-01-15T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40",
          "transactions": [
            {
              "amount": "0.10",
              "createdAt": "2026-03-26T13:00:00.000Z"
            },
            {
              "amount": "-0.70",
              "createdAt": "2026-03-25T13:00:00.000Z"
            },
            {
              "amount": "50.00",
              "createdAt": "2026-03-01T13:00:00.000Z"
            },
            {
              "amount": "-200.00",
              "createdAt": "2026-02-19T13:00:00.000Z"
            },
            {
              "amount": "460.00",
              "createdAt": "2026-02-18T15:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67",
          "transactions": [
            {
              "amount": "-50.00",
              "createdAt": "2026-03-01T13:00:00.000Z"
            },
            {
              "amount": "200.00",
              "createdAt": "2026-02-19T13:00:00.000Z"
            }
          ]
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-04",
          "income": "400.00",
          "expense": "400.00",
          "count": 2
        },
        {
          "month": "2026-03",
          "income": "10.00",
          "expense": "489.18",
          "count": 6
        },
        {
          "month": "2026-02",
          "income": "125.00",
          "expense": "575.25",
          "count": 3
        },
        {
          "month": "2026-01",
          "income": "1800.00",
          "expense": "250.00",
          "count": 2
        },
        {
          "month": "2026-03",
          "income": "50.10",
          "expense": "0.70",
          "count": 3
        },
        {
          "month": "2026-02",
          "income": "460.00",
          "expense": "200.00",
          "count": 2
        },
        {
          "month": "2026-03",
          "income": "0.00",
          "expense": "50.00",
          "count": 1
        },
        {
          "month": "2026-02",
          "income": "200.00",
          "expense": "0.00",
          "count": 1
        }
      ]
    }
  }
}
```

### Charlie

```json
{
  "data": {
    "user": {
      "name": "Charlie",
      "accounts": [
        {
          "currency": "USD",
          "balance": "1047.23",
          "available": "1047.23",
          "transactions": [
            {
              "amount": "120.00",
              "createdAt": "2026-03-02T13:00:00.000Z"
            },
            {
              "amount": "-120.00",
              "createdAt": "2026-02-06T13:00:00.000Z"
            },
            {
              "amount": "-125.00",
              "createdAt": "2026-02-02T13:00:00.000Z"
            },
            {
              "amount": "-77.77",
              "createdAt": "2026-01-22T13:00:00.000Z"
            },
            {
              "amount": "250.00",
              "createdAt": "2026-01-20T13:00:00.000Z"
            },
            {
              "amount": "1000.00",
              "createdAt": "2026-01-01T04:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": []
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-03",
          "income": "120.00",
          "expense": "0.00",
          "count": 1
        },
        {
          "month": "2026-02",
          "income": "0.00",
          "expense": "245.00",
          "count": 2
        },
        {
          "month": "2026-01",
          "income": "1250.00",
          "expense": "77.77",
          "count": 3
        }
      ]
    }
  }
}
```
