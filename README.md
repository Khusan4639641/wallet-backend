# Wallet

An educational wallet API with users, multi-currency accounts, transaction history,
reservations and monthly cash-flow statistics. Two instances of one NestJS application
share a PostgreSQL ledger; this is not a microservices deployment or a production-readiness claim.
This is an AI-assisted learning implementation. It does not satisfy the original
assignment's prohibition on AI use and must not be presented as independently completed work.

## Stack and requirements

Locked dependency versions: NestJS core **12.6.3**, NestJS GraphQL **14.2.2**,
Apollo Server **5.5.3**, GraphQL **16.15.0**, Prisma client/CLI **7.10.1**,
pg **8.23.1**, TypeScript **6.0.3**, Jest **30.5.2** (`package-lock.json`).
Docker uses Node **22 Alpine** (digest pinned in `Dockerfile`), PostgreSQL **19**
and the moving `nginx:alpine` tag. Verified containers: Node 22.23.1, PostgreSQL
19.0 and Nginx 1.31.3. Verified host tools: Node 22.23.5, npm 10.9.9 and Docker
Compose 2.40.3. Tags alone do not pin patch versions.

Requirements: Node.js 22+, npm, Docker Engine with Compose v2 and permission to
use its daemon, plus curl for the HTTP probe. Linux Docker is required by the managed system-test runner.
Port 3023 must be free for Compose. System tests check at least 1 GiB free RAM
and 512 MiB free disk and use a bounded 512 MiB PostgreSQL tmpfs.

## Quick start and Docker Compose

From the repository root, for a new local development environment:

```bash
npm ci
npm run build
docker compose up --build -d
```

Open **http://localhost:3023/graphql** (Apollo landing page / GraphQL POST endpoint).
Wait for this read-only probe to return `data.ping = "pong"` before using the API:

```bash
curl --fail-with-body http://localhost:3023/graphql \
  -H 'Content-Type: application/json' \
  --data '{"query":"{ ping }"}'
```

Compose starts `db`, the one-shot `migrate` service, two `app` replicas and `nginx`.
An existing named `db-data` volume is reused. Pending migrations can write seed/schema
data: select the intended environment before startup. Do not point development
commands at a database you need to preserve. Inspect services and configuration:

```bash
docker compose config --quiet
docker compose ps
```

To stop this Compose project while retaining its data:

```bash
docker compose stop
```

The existing `make up`/`make down` targets invoke a teardown with `-v` and can delete
this project's data volume. Use the explicit Compose commands above for normal work.

## Environment and migrations

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Required PostgreSQL connection URL for Prisma and migrations |
| `PORT` | API listen port; defaults to 3000 |
| `NODE_ENV` | Runtime mode; runtime image sets `production` |

`.env.example` contains local development credentials, not production secrets.
Compose supplies its own `DATABASE_URL` pointing at `db:5432/postgres`; the database
port is not published to the host. A host-run application needs its own reachable
PostgreSQL URL. For local commands export the URL or put it in the ignored `.env`.
Do not commit real credentials. Test-specific image/artifact overrides are described
in [tests/README.md](tests/README.md).

```bash
npx prisma migrate deploy
```

Run that command only against a verified intended database. Existing migrations create
the schema, seed 10 users / 19 accounts / 70 transactions, synchronize sequences after
explicit IDs, and add the nullable unique idempotency key. Applied migrations are
tracked by Prisma; rerunning `deploy` applies only pending migrations. Compose runs
this through a build-stage image after PostgreSQL becomes healthy, before either
replica starts. Runtime containers run `node dist/main.js` and do not contain Prisma CLI.
Use `migrate deploy`, not `migrate dev` or `db push`, to reproduce the committed schema.

## Architecture

```mermaid
flowchart LR
    Client[GraphQL Client] --> Nginx
    Nginx --> R1[NestJS Replica 1]
    Nginx --> R2[NestJS Replica 2]
    R1 --> P1[Prisma client 1]
    R2 --> P2[Prisma client 2]
    P1 --> DB[(PostgreSQL)]
    P2 --> DB
```

Nginx resolves Docker's `app` service into a shared upstream pool and balances
requests across replicas; there is no client affinity. Each replica has its own
Prisma client and uses the same database. No replica-local balance cache is used.
Financial writes lock account rows in ascending ID order inside Read Committed
interactive transactions, then reread available funds before inserting one completed
ledger row. Transfers lock both accounts. PostgreSQL locks and a unique key index
coordinate replicas; an in-process mutex would not be sufficient.

`Query.user` loads its related rows using batched SQL inside one read-only
RepeatableRead transaction. All balances, history and statistics in that one user
aggregate share a snapshot. This guarantee is per `user` resolution, not across
separate HTTP requests or multiple aliased `user` fields. Lock waits are bounded to
2 seconds and interactive transactions to 10 seconds. Nginx bounds upstream connection
attempts to 1 second during replica loss; this does not guarantee zero downtime.
There is no application-level automatic financial retry; Nginx does not enable
retries of non-idempotent requests after they have been sent upstream.

## Query.user and actual seed responses

User names are trimmed and matched exactly, case-sensitively. Duplicate names select
the smallest ID. A missing user returns `null`; Dave has empty accounts/statistics;
a blank name returns `BAD_USER_INPUT`.

The following is the original task selection, without extra fields. Replace only
the name with Bob or Charlie to reproduce their responses:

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

The following are actual GraphQL JSON responses captured on 2026-12-11 from the
original database (10 users, 19 accounts, 70 transactions), using the original query
with only its name argument changed. No mutation was run against that database. All result fields and
rows are included; values are snapshots, not live examples.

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

### Monthly statistics and currency

```graphql
query {
  user(name: "Alice") {
    monthlyStats { month currency income expense count }
  }
}
```

Statistics group by **UTC calendar month and currency**; a month can have several
rows. Select `currency` to distinguish USD, EUR, etc. The old selection remains
valid, but without currency it cannot identify otherwise identical month labels.
Only completed flows crossing the user's account boundary count. Transfers between
the user's own accounts do not create income/expense. Refunds count as income;
counts use unique transaction IDs. There is no currency conversion or mixed-currency total.

## Deposit, withdraw and transfer

Run these examples **only in a disposable test environment**. IDs 101 and 102 are
Alice's seeded USD accounts. Each separate request below creates a completed row;
repeating the identical request with its key returns that row instead.

```graphql
mutation {
  deposit(accountId: 101, amount: 10.25, idempotencyKey: "docs-deposit-001") {
    id amount status parentId createdAt
  }
}
```

```graphql
mutation {
  withdraw(accountId: 101, amount: 1.25, idempotencyKey: "docs-withdraw-001") {
    id amount status parentId createdAt
  }
}
```

```graphql
mutation {
  transfer(fromAccountId: 101, toAccountId: 102, amount: 2.50,
           idempotencyKey: "docs-transfer-001") {
    id amount status parentId createdAt
  }
}
```

Amounts must be positive, have at most two decimal places and not exceed
1,000,000,000.00 per operation. Account IDs must be positive GraphQL Int values.
Withdrawals/transfers cannot spend active reservations. Transfer endpoints must
differ and have matching currencies. A transfer creates one ledger row, with
signed outgoing/incoming appearances in account history. Mutation row amounts
are positive, including withdrawals; history signs depend on the account viewpoint.

### Idempotency

All three mutations accept optional `idempotencyKey: String`. Omission or explicit
`null` keeps independent execution with **no replay protection**. Keys are case-sensitive,
global across accounts and mutation types, and retained for the ledger row's lifetime.
Use globally unique keys (for example UUIDs). Valid keys contain 1–128 ASCII letters,
digits, dots, underscores, colons or hyphens and start with a letter or digit.

A committed key with identical endpoints and normalized cent amount returns the
original ID, timestamp and transaction, even after available funds change.
Different parameters return `IDEMPOTENCY_CONFLICT`. Only successful operations bind
a key; rollback/rejection does not consume it. After losing a response, a client
can explicitly repeat the same request/key. No automatic retry is performed.
Deletion or editing of committed ledger rows is outside this guarantee. A key is
not authentication, authorization or a secret user namespace.

### Errors

Always inspect GraphQL `errors` and `extensions.code`; HTTP 200 is not proof of
financial success. Domain codes are `BAD_USER_INPUT`, `ACCOUNT_NOT_FOUND`,
`INSUFFICIENT_FUNDS`, `MONEY_RANGE_EXCEEDED`, `IDEMPOTENCY_CONFLICT`, `LOCK_TIMEOUT`
and `TRANSACTION_TIMEOUT`. Unexpected failures return `INTERNAL_SERVER_ERROR`.
GraphQL parsing/validation have their standard request codes. API responses exclude
SQL/Prisma diagnostics and stack traces; original unexpected/timeout diagnostics
are logged server-side. Logs require appropriate access controls.

## Automated testing

```bash
npm test
npm run test:unit
npm run test:integration
npm run test:e2e
npm run test:concurrency
npm run test:all
```

There are **53 unit + 13 integration + 24 E2E + 15 concurrency = 105 tests**.
`npm test` and `test:unit` are aliases. System commands manage a fresh PostgreSQL
cluster and two replicas; existing databases are not used. They require compatible
cached Docker images. See [tests/README.md](tests/README.md) for image preparation,
isolation, cleanup, group selection and evidence.

Quality checks:

```bash
npm run build
npx tsc --noEmit --incremental false -p tsconfig.build.json
npm run lint
```

`lint` includes `--fix` and may edit files. Review changes before submission.

## Known limitations and ledger semantics

- Storage and the public API still use Float. Decimal inputs are interpreted as
  bigint cents and accumulated exactly, but JSON numbers cannot express every
  decimal amount. Values exceeding `Number.MAX_SAFE_INTEGER` cents **or** failing
  an exact decimal Float round trip are rejected with `MONEY_RANGE_EXCEEDED`.
  The safe output set is not a simple continuous maximum; the per-operation limit
  is separate. Invalid mutation amounts return `BAD_USER_INPUT`.
- There is no full authentication or account ownership authorization. Any API
  caller can address accounts. The global key namespace is not tenant isolation.
- Without a key there is no idempotency; keys have no TTL or dedicated retention API.
- There is no FX conversion. Currency grouping is mandatory in calculations, while
  GraphQL selection of `monthlyStats.currency` remains optional for compatibility.
- Queries and writes load account history; no pagination or materialized balances
  are provided. Large histories or contention may exceed transaction/lock limits.
- Only COMPLETED movements affect balance, including linked refunds. FAILED rows
  have no balance effect. Only root outgoing HELD rows reserve funds. Completed
  children from that account reduce the remaining hold; any FAILED child from
  that account cancels it. Remaining reserve is clamped at zero; available is
  `max(balance - reserved, 0)`. Incoming HELD rows do not reserve recipient funds.
  These are the chosen learning-data semantics, not a universal payment lifecycle.
- History includes all statuses and linked rows, ordered by timestamp/ID descending;
  a self-transfer in seed data nets to zero. New self-transfers are rejected.
- The 2026-12-11 dependency audit reports 18 moderate development-tool findings
  through Jest/glob/minimatch; the production dependency audit reports zero findings.
  Scoped same-major overrides patch GraphQL Tools, Effect and minimatch 11.
  Remaining older glob/minimatch branches need compatible upstream releases or a
  separately reviewed major migration. Audit results are a snapshot, not a security guarantee.
- The finite suite is not load/soak testing or proof of production security/availability.

## Ownership and AI assistance

[DECISIONS.md](DECISIONS.md) records implemented choices and code references.
Its OWNER blocks must be answered by the owner in their own words; tools must not
invent the owner's rationale. The original assignment prohibits AI use. This implementation used AI assistance
for implementation, regression testing and documentation, so it must be presented
only as an AI-assisted learning project, not as an independently completed assignment. The owner remains responsible for explaining, reviewing
and validating the submitted project, including differences from template skills.
