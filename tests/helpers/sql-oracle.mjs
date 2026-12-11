import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sql } from './wallet-e2e.mjs';

const query = readFileSync(
  new URL('../fixtures/user-oracle.sql', import.meta.url),
  'utf8',
);

export async function assertUserMatchesSql(name, user) {
  // PostgreSQL parses the actual JSON as NUMERIC; expected money never passes
  // through another JavaScript floating-point accumulator.
  const [result] = await sql(query, [name, JSON.stringify(user)]);
  assert.equal(
    result.matches,
    true,
    `Independent SQL mismatch for ${name}: ${result.expected}`,
  );
}
