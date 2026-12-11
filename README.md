# Wallet

An AI-assisted learning wallet API with users, accounts, transaction history and
monthly statistics. The original assignment prohibits AI; this implementation
must not be presented as independently completed work.

## Stack and startup

Node.js 22, NestJS 12.6.3, Apollo Server 5.5.3, GraphQL 16.15.0, Prisma 7.10.1,
PostgreSQL 19 and Nginx. Local development also uses TypeScript 6 and ESLint 9.
Docker Engine and Compose v2 are required; localhost port 3023 must be free.

```bash
docker compose up --build -d
```

Compose starts a fresh database on first use, applies committed migrations and
seed data, then runs two NestJS replicas behind Nginx. Existing `db-data` is reused.
GraphQL endpoint: **http://localhost:3023/graphql**. Wait for `{ ping }` to return
`pong`. Stop this environment with `docker compose stop`; keep its data volume.

Compose supplies `DATABASE_URL`. A host-run app needs its own reachable PostgreSQL
URL in the environment or ignored `.env`; `.env.example` has local demo credentials.
`PORT` defaults to 3000 inside the app. Do not use the demo password in production.

For local checks: `npm ci`, `npm run build`,
`npx tsc --noEmit --incremental false -p tsconfig.build.json`, `npm run lint`.
The full application and all 105 regression scenarios are saved on `develop`.
There are no test scripts or Jest dependencies on `main`.

## Financial mutations

Use these examples only against disposable data. Seeded accounts 101 and 102 use USD.
Each key identifies one successful operation; repeat the same request to replay it.

```graphql
mutation {
  deposit(accountId: 101, amount: 10.25, idempotencyKey: "example-deposit-001") {
    id amount status createdAt
  }
}
```

```graphql
mutation {
  withdraw(accountId: 101, amount: 1.25, idempotencyKey: "example-withdraw-001") {
    id amount status createdAt
  }
}
```

```graphql
mutation {
  transfer(fromAccountId: 101, toAccountId: 102, amount: 2.50,
           idempotencyKey: "example-transfer-001") {
    id amount status createdAt
  }
}
```

Amounts must be positive, have at most two decimal places and not exceed
1,000,000,000 per operation. Transfers require different accounts with equal
currencies; withdrawals and transfers check available funds. Always inspect
GraphQL `errors` and `extensions.code`, even after HTTP 200.

## Original Query.user and actual results

Names are trimmed and matched exactly, case-sensitively; a missing user returns
`null`. The following is the original selection. Change only the name to Bob or
Charlie to reproduce their responses. These complete JSON responses were read
from the original 10-user / 19-account / 70-transaction dataset on 2026-12-11.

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

### Alice

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": 5723.68,
          "available": 5408.18,
          "transactions": [
            {
              "amount": -9.97,
              "createdAt": "2026-12-01T08:00:00.000Z"
            },
            {
              "amount": 200,
              "createdAt": "2026-04-01T12:00:00.000Z"
            },
            {
              "amount": 500,
              "createdAt": "2026-03-20T12:00:00.000Z"
            },
            {
              "amount": 2500.1,
              "createdAt": "2026-03-12T09:00:00.000Z"
            },
            {
              "amount": 1000,
              "createdAt": "2026-03-10T10:00:00.000Z"
            },
            {
              "amount": -25,
              "createdAt": "2026-03-09T10:00:00.000Z"
            },
            {
              "amount": -25,
              "createdAt": "2026-03-08T10:00:00.000Z"
            },
            {
              "amount": -64.5,
              "createdAt": "2026-03-07T10:00:00.000Z"
            },
            {
              "amount": -80,
              "createdAt": "2026-03-06T10:00:00.000Z"
            },
            {
              "amount": -300,
              "createdAt": "2026-03-05T10:00:00.000Z"
            },
            {
              "amount": 100,
              "createdAt": "2026-02-28T22:00:00.000Z"
            },
            {
              "amount": -1100,
              "createdAt": "2026-02-20T12:00:00.000Z"
            },
            {
              "amount": 75.25,
              "createdAt": "2026-02-15T10:00:00.000Z"
            },
            {
              "amount": -150,
              "createdAt": "2026-02-14T10:00:00.000Z"
            },
            {
              "amount": -33.33,
              "createdAt": "2026-02-12T10:00:00.000Z"
            },
            {
              "amount": -33.33,
              "createdAt": "2026-02-11T10:00:00.000Z"
            },
            {
              "amount": -33.33,
              "createdAt": "2026-02-10T10:00:00.000Z"
            },
            {
              "amount": 49.99,
              "createdAt": "2026-02-03T11:00:00.000Z"
            },
            {
              "amount": -12.34,
              "createdAt": "2026-02-01T04:30:00.000Z"
            },
            {
              "amount": 0.3,
              "createdAt": "2026-02-01T00:00:00.000Z"
            },
            {
              "amount": -20,
              "createdAt": "2026-01-31T23:59:59.999Z"
            },
            {
              "amount": 50,
              "createdAt": "2026-01-25T11:00:00.000Z"
            },
            {
              "amount": -199.99,
              "createdAt": "2026-01-20T14:00:00.000Z"
            },
            {
              "amount": 2500.1,
              "createdAt": "2026-01-15T09:00:00.000Z"
            },
            {
              "amount": -1000,
              "createdAt": "2026-01-10T12:00:00.000Z"
            },
            {
              "amount": -45.67,
              "createdAt": "2026-01-06T03:00:00.000Z"
            },
            {
              "amount": -45.67,
              "createdAt": "2026-01-05T18:00:00.000Z"
            },
            {
              "amount": 0.2,
              "createdAt": "2026-01-02T10:05:00.000Z"
            },
            {
              "amount": 0.1,
              "createdAt": "2026-01-02T10:00:00.000Z"
            },
            {
              "amount": 2500.1,
              "createdAt": "2025-12-15T09:00:00.000Z"
            }
          ]
        },
        {
          "currency": "USD",
          "balance": 501.23,
          "available": 301.23,
          "transactions": [
            {
              "amount": -200,
              "createdAt": "2026-04-01T12:00:00.000Z"
            },
            {
              "amount": -500,
              "createdAt": "2026-03-20T12:00:00.000Z"
            },
            {
              "amount": 1.23,
              "createdAt": "2026-02-01T00:00:01.000Z"
            },
            {
              "amount": 1000,
              "createdAt": "2026-01-10T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": 972.62,
          "available": 972.62,
          "transactions": [
            {
              "amount": -500,
              "createdAt": "2026-04-02T10:00:00.000Z"
            },
            {
              "amount": -0.1,
              "createdAt": "2026-03-26T10:00:00.000Z"
            },
            {
              "amount": 0.7,
              "createdAt": "2026-03-25T10:00:00.000Z"
            },
            {
              "amount": 19.99,
              "createdAt": "2026-03-03T10:00:00.000Z"
            },
            {
              "amount": -19.99,
              "createdAt": "2026-02-24T10:00:00.000Z"
            },
            {
              "amount": -19.99,
              "createdAt": "2026-02-23T10:00:00.000Z"
            },
            {
              "amount": -19.99,
              "createdAt": "2026-02-22T10:00:00.000Z"
            },
            {
              "amount": 1012,
              "createdAt": "2026-02-20T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": 0,
          "available": 0,
          "transactions": []
        }
      ],
      "monthlyStats": [
        {
          "month": "2025-12",
          "income": 2500.1,
          "expense": 0,
          "count": 1
        },
        {
          "month": "2026-01",
          "income": 2550.4,
          "expense": 265.66,
          "count": 7
        },
        {
          "month": "2026-02",
          "income": 1012,
          "expense": 59.97,
          "count": 4
        },
        {
          "month": "2026-02",
          "income": 226.77,
          "expense": 1212.33,
          "count": 10
        },
        {
          "month": "2026-03",
          "income": 20.69,
          "expense": 0.1,
          "count": 3
        },
        {
          "month": "2026-03",
          "income": 2500.1,
          "expense": 64.5,
          "count": 2
        },
        {
          "month": "2026-12",
          "income": 0,
          "expense": 9.97,
          "count": 1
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
          "balance": 620.57,
          "available": 560.57,
          "transactions": [
            {
              "amount": -400,
              "createdAt": "2026-04-20T10:00:00.000Z"
            },
            {
              "amount": 400,
              "createdAt": "2026-04-05T10:00:00.000Z"
            },
            {
              "amount": 10,
              "createdAt": "2026-03-19T10:00:00.000Z"
            },
            {
              "amount": -60,
              "createdAt": "2026-03-18T10:00:00.000Z"
            },
            {
              "amount": -0.1,
              "createdAt": "2026-03-17T10:00:00.000Z"
            },
            {
              "amount": -0.1,
              "createdAt": "2026-03-16T10:00:00.000Z"
            },
            {
              "amount": -0.1,
              "createdAt": "2026-03-15T10:00:00.000Z"
            },
            {
              "amount": -400,
              "createdAt": "2026-03-10T10:00:00.000Z"
            },
            {
              "amount": -88.88,
              "createdAt": "2026-03-01T07:59:59.999Z"
            },
            {
              "amount": -500,
              "createdAt": "2026-02-18T12:00:00.000Z"
            },
            {
              "amount": -75.25,
              "createdAt": "2026-02-15T10:00:00.000Z"
            },
            {
              "amount": 150,
              "createdAt": "2026-02-14T10:00:00.000Z"
            },
            {
              "amount": 125,
              "createdAt": "2026-02-02T10:00:00.000Z"
            },
            {
              "amount": -250,
              "createdAt": "2026-01-20T10:00:00.000Z"
            },
            {
              "amount": 1800,
              "createdAt": "2026-01-15T09:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": 309.4,
          "available": 309.4,
          "transactions": [
            {
              "amount": 0.1,
              "createdAt": "2026-03-26T10:00:00.000Z"
            },
            {
              "amount": -0.7,
              "createdAt": "2026-03-25T10:00:00.000Z"
            },
            {
              "amount": 50,
              "createdAt": "2026-03-01T10:00:00.000Z"
            },
            {
              "amount": -200,
              "createdAt": "2026-02-19T10:00:00.000Z"
            },
            {
              "amount": 460,
              "createdAt": "2026-02-18T12:00:00.000Z"
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": 150,
          "available": 116.67,
          "transactions": [
            {
              "amount": 100,
              "createdAt": "2026-03-04T10:00:00.000Z"
            },
            {
              "amount": -33.33,
              "createdAt": "2026-03-02T10:00:00.000Z"
            },
            {
              "amount": -50,
              "createdAt": "2026-03-01T10:00:00.000Z"
            },
            {
              "amount": 200,
              "createdAt": "2026-02-19T10:00:00.000Z"
            }
          ]
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "income": 1800,
          "expense": 250,
          "count": 2
        },
        {
          "month": "2026-02",
          "income": 460,
          "expense": 0,
          "count": 1
        },
        {
          "month": "2026-02",
          "income": 125,
          "expense": 575.25,
          "count": 3
        },
        {
          "month": "2026-03",
          "income": 0.1,
          "expense": 0.7,
          "count": 2
        },
        {
          "month": "2026-03",
          "income": 10,
          "expense": 489.18,
          "count": 6
        },
        {
          "month": "2026-04",
          "income": 400,
          "expense": 400,
          "count": 2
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
          "balance": 1047.23,
          "available": 1047.23,
          "transactions": [
            {
              "amount": -5000,
              "createdAt": "2026-03-03T10:00:00.000Z"
            },
            {
              "amount": 120,
              "createdAt": "2026-03-02T10:00:00.000Z"
            },
            {
              "amount": -120,
              "createdAt": "2026-02-06T10:00:00.000Z"
            },
            {
              "amount": -120,
              "createdAt": "2026-02-05T10:00:00.000Z"
            },
            {
              "amount": -125,
              "createdAt": "2026-02-02T10:00:00.000Z"
            },
            {
              "amount": -77.77,
              "createdAt": "2026-01-22T10:00:00.000Z"
            },
            {
              "amount": 250,
              "createdAt": "2026-01-20T10:00:00.000Z"
            },
            {
              "amount": 1000,
              "createdAt": "2026-01-01T01:00:00.000Z"
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": 0,
          "available": 0,
          "transactions": [
            {
              "amount": 300,
              "createdAt": "2026-03-05T10:00:00.000Z"
            },
            {
              "amount": 300,
              "createdAt": "2026-03-04T10:00:00.000Z"
            }
          ]
        }
      ],
      "monthlyStats": [
        {
          "month": "2026-01",
          "income": 1250,
          "expense": 77.77,
          "count": 3
        },
        {
          "month": "2026-02",
          "income": 0,
          "expense": 245,
          "count": 2
        },
        {
          "month": "2026-03",
          "income": 120,
          "expense": 0,
          "count": 1
        }
      ]
    }
  }
}
```

## Limits

- GraphQL and PostgreSQL retain Float. Calculations use bigint cents; unsafe
  outputs fail with `MONEY_RANGE_EXCEEDED` instead of losing cents.
- There is no full authentication or account ownership authorization.
- Idempotency keys are case-sensitive, global and retained with ledger rows.
  Reusing a key with different parameters returns `IDEMPOTENCY_CONFLICT`.
  Omitted/null keys have no replay protection. The app never retries writes.
- There is no currency conversion. Monthly statistics group completed external
  flows by UTC month and currency, excluding transfers within one user's accounts.
  Select `monthlyStats { month currency income expense count }` to identify each
  currency; the original selection remains valid but omits that distinction.
- Outgoing root HELD rows reserve funds. Completed children reduce the remainder;
  a FAILED child cancels it. Completed refunds count as incoming money.
- Large histories and contention can hit transaction/lock timeouts. There is no
  pagination, materialized balance, key TTL or high-availability database setup.
- Passing checks is not a production-readiness guarantee. Dependency and operational
  security still require review. Technical behavior is recorded in [DECISIONS.md](DECISIONS.md).
