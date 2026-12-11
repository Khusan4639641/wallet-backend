# Automated tests

Use Node.js 22+, installed dependencies and Linux Docker for system tests. Jest
runs ESM specs against the compiled application; no separate testing framework is
required. Every command checks test JavaScript syntax and builds the application.

| Command | Scope | Cases |
| --- | --- | ---: |
| `npm test` | Unit tests; no Docker | 53 |
| `npm run test:unit` | Same unit tests | 53 |
| `npm run test:integration` | Real PostgreSQL transactions, migrations and faults | 13 |
| `npm run test:e2e` | GraphQL behavior and complete user aggregates | 24 |
| `npm run test:concurrency` | Two replicas sharing PostgreSQL | 15 |
| `npm run test:all` | Every scenario once | 105 |

Groups use file suffixes: `.integration.spec.mjs`, `.e2e.spec.mjs` and
`.concurrency.spec.mjs`; other specs are unit tests. A full run must pass all names
in `fixtures/scenarios.json`, without missing, unexpected or skipped cases.
The inventory describes current behavior, independently of development stages.
Build, readiness, test, cleanup and empty-selection failures exit nonzero.
Jest filters can follow `--`; `test:all` still requires the complete inventory.

## Images and resources

System tests require cached `wallet-learning-app:latest` and `postgres:19` images.
They never pull or build images automatically. The app image must contain runtime
dependencies compatible with `package-lock.json`; the runner mounts a read-only
copy of freshly compiled `dist`. After dependency changes, rebuild your own image:

```bash
docker build --target runtime -t wallet-test-app:local .
WALLET_TEST_APP_IMAGE=wallet-test-app:local npm run test:all
```

| Optional variable | Purpose |
| --- | --- |
| `WALLET_TEST_APP_IMAGE` | Existing compatible runtime image |
| `WALLET_TEST_POSTGRES_IMAGE` | Existing PostgreSQL 19 image |
| `WALLET_TEST_ARTIFACTS` | Artifact parent; defaults to ignored `.test-artifacts` |

Images are inspected and started with `--pull=never`. PostgreSQL must declare
`/var/lib/postgresql` as its data root; the runner mounts a bounded 512 MiB tmpfs
there, creating no volumes. It checks at least 1 GiB free RAM and 512 MiB free
system/artifact disk. These checks assume a local Docker daemon.

## Isolation and cleanup

Each system run creates a unique network, PostgreSQL cluster and two NestJS
containers labelled with its run ID. Ports are allocated on `127.0.0.1`; the new
cluster contains `wallet_regression_test`. No existing database or inherited URL
is used. Before migrations write seed data, both replicas' `DATABASE_URL`,
`current_database()` and PostgreSQL system identifier must match that cluster.
Fixture writes also check database identity and helpers verify container ownership.

Existing migrations seed the fresh database. Each case prepares its own additional
fixtures, normally dated UTC January 2000; assertions for mutation timestamps use
persisted dates rather than assuming today's month. Readiness polls real database
and GraphQL responses with deadlines. After an owned replica restart, helpers
rediscover its published port; they never retry financial requests automatically.

`finally` retains the SQL dump, container logs and JSON evidence, then removes only
containers/network with the exact run label. SIGINT/SIGTERM enter cleanup; SIGKILL,
daemon failure or power loss cannot guarantee it. Inspect `cleanup.json` and the
run label for leftovers. Never use global Docker cleanup or `make down` for tests:
the template Makefile removes the Compose project's volume.

## Assertions and evidence

- Unit specs cover money, ledger/service rules, idempotency and error boundaries.
- System suites cover financial API, transactions, users and idempotency; file
  suffixes select integration, E2E or concurrency behavior.
- `fixtures/user-oracle.sql` independently compares complete user JSON using SQL
  `numeric`; it does not reuse production calculations. Incoming/outgoing sums
  are aggregated separately. `wallet-schema.graphql` checks public SDL stability.
- Batch checks compare successful/rejected responses, persisted rows and exact
  balances. Twenty same-key responses require one financial row. Funded contended
  batches permit only documented timeout codes and must make progress; five units
  must permit exactly five one-unit debits under insufficient-funds contention.
- Controlled transaction interleaving and a PostgreSQL barrier make snapshot and
  unique-index races deterministic. `pg_sleep(12)` injects a transaction timeout;
  a local proxy drops a committed response to test explicit replay.

Artifacts include `jest.json`, category counts, `scenario-coverage.json` for full
runs, timing/exit summaries, database identities, SQL dump, cleanup results, logs
and per-suite evidence. A finite regression suite is not a soak/security audit or
production-readiness proof. Existing Float, authorization and key-scope limitations
remain documented in the project [README](../README.md).
