# Decisions

Implemented technical choices. Each `<!-- OWNER: ... -->` block is reserved
for the owner's explanation in their own words.


## Money type

Chosen: Prisma/PostgreSQL and GraphQL keep Float. money.ts parses and accumulates bigint cents; output must pass safe-integer and decimal round-trip checks. Each operation is capped at 1,000,000,000.

<!-- OWNER: which type you store and return amounts as, and why; what the
README output would look like with the other option -->


## Primary keys and seed data

Chosen: SERIAL IDs; the committed sequence migration advances sequences after explicit seed IDs without rewinding them (prisma/migrations/20261211120000_sync_serial_sequences).

<!-- OWNER: what happens on the first insert after the seed, and how you
handled it -->


## Balance and available

Chosen: ledger.ts sums signed COMPLETED movements. Available is max(balance - active outgoing reserves, 0); completed children reduce a hold, and a FAILED child releases it. No local balance cache.

<!-- OWNER: which transactions count towards balance and towards available
(statuses, holds, parent_id), with an example from the data -->


## Monthly stats

Chosen: ledger.ts groups completed external flows by UTC month and currency, counts unique transaction IDs, excludes own-account transfers and counts refunds as income. Select currency to distinguish rows.

<!-- OWNER: how months are cut (time zone), what counts as income and
expense (own-account transfers, refunds, chargebacks), and what you do about
accounts in different currencies -->

<!-- OWNER: whether currency must be selected by clients; monthlyStats includes currency because amounts across currencies are not combined -->


## Mutations and concurrency

Chosen: user.service.ts locks account rows in ascending ID order with FOR UPDATE, then reads available funds and inserts one COMPLETED row in a Read Committed interactive transaction. Transfers require matching currencies. Lock wait is 2 seconds; transaction timeout is 10 seconds. Failures roll back.

<!-- OWNER: whether same-currency-only transfers, the lock timeout and one-row double-entry history are the right API rules -->

<!-- OWNER: what stops two concurrent withdrawals or transfers from
overdrawing an account when the app runs in two replicas -->


## Nested data in GraphQL

Chosen: Query.user loads its aggregate through batched Prisma statements inside one read-only RepeatableRead transaction. All fields of that user response share the same snapshot (src/user/user.service.ts).

<!-- OWNER: how user -> accounts -> transactions / monthlyStats are loaded,
and what queries hit the database for the README query (without
transactions) -->

## Account transaction history

Chosen: ledger.ts includes every status with signed amounts; duplicate IDs merge and historical self-transfers net to zero. Query.user sorts by createdAt/id descending; dates use GraphQL ISO DateTime.

<!-- OWNER: why these transaction-history semantics fit the learning API and what would make you change them -->

## User lookup

Chosen: Trim the name, match case-sensitively, select the lowest ID for duplicates, reject blank input and return null when missing (src/user/user.service.ts).

<!-- OWNER: why these name matching and missing-user semantics fit the API, and what would make you change them -->


## Database initialization

Chosen: Compose runs one migrate service after PostgreSQL becomes healthy; both app replicas wait for successful prisma migrate deploy. Applied migration state is tracked by Prisma (docker-compose.yml).

<!-- OWNER: how and where migrations run, what happens when two replicas
start at the same time, and how you would make them run exactly once -->


## Dockerfile

Chosen: A build stage contains Prisma CLI and compiles the app. Runtime contains production dependencies and dist, runs as node, and excludes build-time npm cache. Migrations use the build stage (Dockerfile).

<!-- OWNER: what ends up in the final image and why; its size and start
time -->


## HTTP replicas and routing

Chosen: Two replicas share PostgreSQL behind the Nginx DNS-resolved upstream on localhost:3023. There is no client affinity. A 1-second upstream connection timeout bounds replica-loss waits; non-idempotent retry is not enabled.

<!-- OWNER: why this replica and routing setup fits the learning project, and what would make you change it -->

## Template conventions

Chosen: The implementation uses one NestJS application, explicit money/ID scalars, bigint cents, PostgreSQL locks, a multi-stage image and a migration job. Full template/agent conventions remain on develop.

<!-- OWNER: which conventions from .claude/skills you kept, changed or
removed, and why -->


## What I delegated

Chosen: AI assistance was used for implementation, auditing, tests, refactoring and documentation. This is a learning project; the owner must describe personal contributions independently. The original assignment prohibits AI.

<!-- OWNER: what you wrote or decided yourself, what you delegated to a
tool, and how you checked the result -->


## GraphQL error boundary

Chosen: graphql-error.ts returns safe domain codes, maps lock/transaction timeouts and masks unexpected failures as INTERNAL_SERVER_ERROR. Original diagnostics stay in server logs; SQL and stack traces are excluded from GraphQL responses.

<!-- OWNER: why this public error contract and logging boundary fit the API,
and how clients should handle failed operations -->


## Financial regression checks

Chosen: The full application and 105-scenario Jest/PostgreSQL/two-replica suite are preserved on develop. main contains runtime, build and lint tooling only; package-lock fixes installed versions.

<!-- OWNER: why these checks and their environment safeguards provide the
confidence you need, and what additional tests would change your decision -->


## Financial mutation idempotency

Chosen: A nullable global unique Transaction.idempotencyKey stores successful requests atomically with the ledger row. Replay compares endpoints and bigint cents before balance checks. P2002 recovery reads the winner after rollback, without re-executing the write. Failed/unkeyed operations do not reserve keys (src/user/user.service.ts, prisma/schema.prisma).

<!-- OWNER: why a global namespace and a nullable unique transaction field fit
this unauthenticated API, and what retention and client retry rules you want -->
