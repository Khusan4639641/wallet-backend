# Decisions

Why this project is built the way it is, in the owner's own words. Each
`<!-- OWNER: ... -->` block is for you to replace with your answer.


## Money type

Chosen: Keep Prisma `Float` / PostgreSQL `DOUBLE PRECISION` and the existing GraphQL `Float` fields. Parse decimal amounts into `bigint` cents, accumulate exactly, and reject output beyond `Number.MAX_SAFE_INTEGER` cents or failing the decimal Float/JSON round trip (`src/user/money.ts`). The per-operation limit remains 1000000000.00.

<!-- OWNER: which type you store and return amounts as, and why; what the
README output would look like with the other option -->


## Primary keys and seed data

Chosen: `SERIAL` ids; the migration synchronizes sequences after explicit seed IDs (prisma/migrations/20261211120000_sync_serial_sequences/migration.sql).

<!-- OWNER: what happens on the first insert after the seed, and how you
handled it -->


## Balance and available

Chosen: Balance and available are calculated from current transaction rows without replica-local caching; balance sums signed COMPLETED movements in `bigint` cents, while available subtracts active outgoing holds with checked Float conversion (src/user/ledger.ts, src/user/user.service.ts). A failed child releases a hold; completed children reduce its remaining amount.

<!-- OWNER: which transactions count towards balance and towards available
(statuses, holds, parent_id), with an example from the data -->


## Monthly stats

Chosen: Count only COMPLETED external cash flows, group by UTC calendar month and the user's account currency, count unique transaction IDs, exclude transfers between the user's own accounts, and treat refunds as incoming cash flow. Income and expense accumulate independently in `bigint` cents and reject unrepresentable Float results; sort month/currency ascending (src/user/ledger.ts, src/user/types/monthly-stat.type.ts).

<!-- OWNER: how months are cut (time zone), what counts as income and
expense (own-account transfers, refunds, chargebacks), and what you do about
accounts in different currencies -->

<!-- OWNER: whether currency must be selected by clients; monthlyStats includes currency because amounts across currencies are not combined -->


## Mutations and concurrency

Chosen: Deposit, withdraw and transfer use Read Committed interactive transactions, locking account rows in ascending ID order before a fresh balance/available read and insert (src/user/user.service.ts). Row-lock wait is bounded to 2 seconds and transaction timeout to 10 seconds. Amounts are positive, cent-precision and capped at 1000000000.00; outgoing operations check available in `bigint` cents. All three mutations check the current and projected account balance, reserved amount and available for safe Float output before inserting. Transfer is limited to matching account currencies and creates one COMPLETED row. An optional global idempotency key binds a successful operation to its account endpoints and normalized bigint cents; requests without a key retain independent execution.

<!-- OWNER: whether same-currency-only transfers, the lock timeout and one-row double-entry history are the right API rules -->

<!-- OWNER: what stops two concurrent withdrawals or transfers from
overdrawing an account when the app runs in two replicas -->


## Nested data in GraphQL

Chosen: `UserService` loads the exact-name user and all account relations inside one read-only RepeatableRead interactive transaction, then derives balance, available, transactions and monthly stats from that snapshot. The nested Prisma call executes batched SQL statements, not one SQL statement (src/user/user.service.ts).

<!-- OWNER: how user -> accounts -> transactions / monthlyStats are loaded,
and what queries hit the database for the README query (without
transactions) -->

## Account transaction history

Chosen: Include incoming/outgoing rows of all statuses, including parent/child rows when their endpoints reference the account; incoming amounts are positive, outgoing amounts negative, duplicate ids merge to one row (self-transfer nets to zero), and history sorts by createdAt/id descending. Dates use GraphQL ISO DateTime (src/user/ledger.ts, src/user/user.service.ts, src/user/types/transaction.type.ts).

<!-- OWNER: why these transaction-history semantics fit the learning API and what would make you change them -->

## User lookup

Chosen: Trim input, use case-sensitive exact matching, order duplicate names by id, return null when missing, and reject blank input (src/user/user.service.ts).

<!-- OWNER: why these name matching and missing-user semantics fit the API, and what would make you change them -->


## Database initialization

Chosen: One-shot `migrate` service runs `prisma migrate deploy` after PostgreSQL is healthy; the backend waits for success (docker-compose.yml).

<!-- OWNER: how and where migrations run, what happens when two replicas
start at the same time, and how you would make them run exactly once -->


## Dockerfile

Chosen: Multi-stage build keeps Prisma CLI in the build/migration stage and excludes it from runtime (Dockerfile).

<!-- OWNER: what ends up in the final image and why; its size and start
time -->


## HTTP replicas and routing

Chosen: Compose runs two app replicas behind a DNS-resolved Nginx upstream on localhost port 3023, with a 1-second upstream connection timeout during replica loss; non-idempotent retry is not enabled (docker-compose.yml, nginx.conf).

<!-- OWNER: why this replica and routing setup fits the learning project, and what would make you change it -->

## Template conventions

Chosen: The current implementation differs from template skills: a single Nest application, explicit GraphQL Float/Int fields, database row locks, bigint-cent arithmetic, multi-stage Docker build and a one-shot migration service. Skills remain unchanged (`src/app.module.ts`, `src/user/user.resolver.ts`, `src/user/money.ts`, `src/user/user.service.ts`, `Dockerfile`, `docker-compose.yml`).

<!-- OWNER: which conventions from .claude/skills you kept, changed or
removed, and why -->


## What I delegated

Chosen: AI assistance was used for implementation, financial auditing, hardening, idempotency, automated tests and documentation in this working session. The owner must independently describe personal contributions and validation; tool use is not evidence of owner understanding.

<!-- OWNER: what you wrote or decided yourself, what you delegated to a
tool, and how you checked the result -->


## GraphQL error boundary

Chosen: Preserve only safe domain messages and stable codes (`BAD_USER_INPUT`, `ACCOUNT_NOT_FOUND`, `INSUFFICIENT_FUNDS`, `MONEY_RANGE_EXCEEDED`, `IDEMPOTENCY_CONFLICT`); map database lock and transaction timeouts to `LOCK_TIMEOUT` and `TRANSACTION_TIMEOUT`. Unexpected failures are logged with original diagnostics and returned as `INTERNAL_SERVER_ERROR`. Strip internal extensions and stack traces in every environment; never retry financial mutations automatically (`src/graphql-error.ts`, `src/app.module.ts`).

<!-- OWNER: why this public error contract and logging boundary fit the API,
and how clients should handle failed operations -->


## Financial regression checks

Chosen: Keep the existing Jest ESM assertion suite and TypeScript strict settings, without new dependencies. Node orchestrates automatic fresh PostgreSQL tmpfs and two cached-image replicas, checks identities before migrations, preserves per-run SQL/log artifacts and cleans only exact labelled resources. Scoped same-major dependency overrides address GraphQL Tools, Effect and minimatch 11 advisories; older Jest/glob/minimatch tooling findings remain (package.json, package-lock.json). Unit/integration/E2E/concurrency scopes use file suffixes; test:all executes every case once and enforces the current 105-scenario inventory (tests/fixtures/scenarios.json) (tests/run.mjs, tests/README.md, package.json).

<!-- OWNER: why these checks and their environment safeguards provide the
confidence you need, and what additional tests would change your decision -->


## Financial mutation idempotency

Chosen: Store an optional, case-sensitive global key in `Transaction.idempotencyKey` with a PostgreSQL unique index and a 128-character VARCHAR limit. API keys contain 1–128 ASCII letters, digits, dots, underscores, colons or hyphens and start with a letter or digit. Compare account endpoints (which distinguish mutation kinds) and normalized bigint cents. Successful replays return the persisted transaction before current-balance checks. Recheck after the existing account locks; recover P2002 only with a root-client read after rollback, without rerunning the mutation. NULL/omitted keys remain unprotected; failed operations do not reserve keys. Keys have the lifetime of the successful ledger row (`prisma/schema.prisma`, `prisma/migrations/20261211140000_transaction_idempotency/migration.sql`, `src/user/user.service.ts`, `src/user/user.resolver.ts`).

<!-- OWNER: why a global namespace and a nullable unique transaction field fit
this unauthenticated API, and what retention and client retry rules you want -->
