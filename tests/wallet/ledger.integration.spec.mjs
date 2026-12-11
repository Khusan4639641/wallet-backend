import { setEvidenceFilename } from '../helpers/wallet-e2e.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../dist/generated/prisma/client.js';
import { UserService } from '../../dist/user/user.service.js';
import {
  assertTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
  fixture,
  snapshot,
  sql,
  testConnectionString,
  write,
} from '../helpers/wallet-e2e.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
setEvidenceFilename('integration-results.json');

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('real PostgreSQL migrations and ledger transactions', () => {
  let prisma;
  beforeAll(async () => {
    await connectTestDatabase();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: testConnectionString() }),
    });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await closeTestDatabase();
  });

  test('all existing migration checksums and additive schema are correct', async () => {
    const rows = await sql(
      'SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name',
    );
    const directories = readdirSync(
      new URL('../../prisma/migrations/', import.meta.url),
      { withFileTypes: true },
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(rows.map((row) => row.migration_name)).toEqual(directories);
    for (const row of rows) {
      const source = readFileSync(
        new URL(
          `../../prisma/migrations/${row.migration_name}/migration.sql`,
          import.meta.url,
        ),
      );
      expect(row.checksum).toBe(
        createHash('sha256').update(source).digest('hex'),
      );
      expect(row.finished_at).not.toBeNull();
      expect(row.rolled_back_at).toBeNull();
    }
    expect(
      (
        await sql(
          'SELECT count(*)::int count FROM transactions WHERE id<=70 AND idempotency_key IS NULL',
        )
      )[0].count,
    ).toBe(70);
    const index = await sql(
      "SELECT indexdef FROM pg_indexes WHERE indexname='transactions_idempotency_key_key'",
    );
    expect(index[0].indexdef).toContain('UNIQUE INDEX');
  });

  test('migrate deploy can run again without changing ledger rows', async () => {
    await assertTestDatabase();
    const before = await sql(
      'SELECT count(*)::text count,COALESCE(sum(amount::numeric),0)::text amount FROM transactions',
    );
    execFileSync(
      process.execPath,
      ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
      {
        cwd: root,
        env: { ...process.env, DATABASE_URL: testConnectionString() },
        stdio: 'pipe',
      },
    );
    expect(
      await sql(
        'SELECT count(*)::text count,COALESCE(sum(amount::numeric),0)::text amount FROM transactions',
      ),
    ).toEqual(before);
  });

  test.each(['users', 'accounts', 'transactions'])(
    '%s default sequence stays beyond existing IDs',
    async (table) => {
      const target = await fixture(`sequence_${table}`, [0]);
      // Identifiers come only from this fixed test.each list, never external input.
      const previous = Number(
        (await sql(`SELECT max(id) max FROM ${table}`))[0].max,
      );
      let row;
      if (table === 'users')
        row = (
          await write('INSERT INTO users(name) VALUES($1) RETURNING id', [
            `sequence_${randomUUID()}`,
          ])
        )[0];
      if (table === 'accounts')
        row = (
          await write(
            "INSERT INTO accounts(user_id,currency) SELECT user_id,'USD' FROM accounts WHERE id=$1 RETURNING id",
            [target.ids[0]],
          )
        )[0];
      if (table === 'transactions')
        row = (
          await write(
            "INSERT INTO transactions(account_to,amount,status,created_at) VALUES($1,1,'COMPLETED','2000-01-01T00:00:00Z') RETURNING id",
            [target.ids[0]],
          )
        )[0];
      expect(row.id).toBeGreaterThan(previous);
    },
  );

  test('deposit withdraw and transfer use real Prisma interactive transactions', async () => {
    await assertTestDatabase();
    const { ids } = await fixture('direct_service', [0, 0]);
    const service = new UserService(prisma);
    await service.deposit(ids[0], 2);
    await service.withdraw(ids[0], 0.3);
    await service.transfer(ids[0], ids[1], 1);
    expect((await snapshot(ids)).map((row) => row.balance)).toEqual([
      '70',
      '100',
    ]);
    expect(
      await sql(
        'SELECT status,count(*)::int count FROM transactions WHERE account_to=ANY($1::int[]) OR account_from=ANY($1::int[]) GROUP BY status',
        [ids],
      ),
    ).toEqual([{ status: 'COMPLETED', count: 3 }]);
  });

  test('an exception after multiple inserts rolls back all rows and keys', async () => {
    await assertTestDatabase();
    const { ids } = await fixture('atomic_rollback', [0]);
    const key = `integration:${randomUUID()}`;
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.transaction.create({
          data: {
            accountToId: ids[0],
            amount: 5,
            status: 'COMPLETED',
            createdAt: new Date('2000-01-01'),
            idempotencyKey: key,
          },
        });
        await tx.transaction.create({
          data: {
            accountToId: ids[0],
            amount: 3,
            status: 'COMPLETED',
            createdAt: new Date('2000-01-01'),
          },
        });
        await tx.$executeRaw`SELECT 1/0`;
      }),
    ).rejects.toMatchObject({ code: 'P2010' });
    expect((await snapshot(ids))[0].balance).toBe('0');
    expect(
      await sql(
        'SELECT id FROM transactions WHERE account_to=$1 OR idempotency_key=$2',
        [ids[0], key],
      ),
    ).toEqual([]);
  });

  test('PostgreSQL rejects a duplicate key independently of service prechecks', async () => {
    await assertTestDatabase();
    const { ids } = await fixture('unique_constraint', [0]);
    const key = `unique:${randomUUID()}`;
    const data = {
      accountToId: ids[0],
      amount: 1,
      status: 'COMPLETED',
      createdAt: new Date('2000-01-01'),
      idempotencyKey: key,
    };
    const first = await prisma.transaction.create({ data });
    await expect(
      prisma.$transaction((tx) => tx.transaction.create({ data })),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(
      (
        await sql('SELECT id FROM transactions WHERE idempotency_key=$1', [key])
      ).map((row) => row.id),
    ).toEqual([first.id]);
    expect((await snapshot(ids))[0].balance).toBe('100');
  });
});
