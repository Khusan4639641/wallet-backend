import assert from 'node:assert/strict';
import { expect } from '@jest/globals';
import {
  assertLedgerBalances,
  assertSafeRejections,
} from './ledger-assertions.mjs';
import { snapshot, sql, gql, saveEvidence } from './wallet-e2e.mjs';

export async function keyedBatch(
  label,
  ids,
  queries,
  expectedSuccess,
  expectedRows,
  allowedErrors = [],
) {
  const before = await snapshot(ids);
  const initial = (
    await sql(
      'SELECT count(*)::text count,COALESCE(max(id),0) max FROM transactions',
    )
  )[0];
  const responses = await Promise.all(
    queries.map((query, replica) => gql(query, replica)),
  );
  const successful = responses.filter(
    (response) => !response.errors && response.data,
  );
  const after = await snapshot(ids);
  const final = (await sql('SELECT count(*)::text count FROM transactions'))[0];
  const created = await sql(
    'SELECT id,account_from,account_to,ROUND(amount::numeric*100)::text cents,status,idempotency_key FROM transactions WHERE id>$1 ORDER BY id',
    [initial.max],
  );
  const result = {
    label,
    verified: false,
    success: successful.length,
    rejected: queries.length - successful.length,
    newRows: created.length,
    before,
    after,
    responses,
  };
  saveEvidence(label, result);
  assert.equal(successful.length, expectedSuccess);
  assert.equal(created.length, expectedRows);
  assert.equal(
    BigInt(final.count) - BigInt(initial.count),
    BigInt(expectedRows),
  );
  const returnedIds = new Set();
  for (const response of successful) {
    const value = Object.values(response.data)[0];
    returnedIds.add(value.id);
    const stored = (
      await sql(
        'SELECT id,amount,status,parent_id,created_at,idempotency_key FROM transactions WHERE id=$1',
        [value.id],
      )
    )[0];
    assert.ok(stored.idempotency_key);
    expect(value).toEqual({
      id: stored.id,
      amount: stored.amount,
      status: stored.status,
      parentId: stored.parent_id,
      createdAt: stored.created_at.toISOString(),
    });
    assert.equal(stored.status, 'COMPLETED');
  }
  assert.ok(created.every((row) => returnedIds.has(row.id)));
  for (const row of created) {
    assert.ok(row.idempotency_key);
    const count = (
      await sql(
        'SELECT count(*)::text count FROM transactions WHERE idempotency_key=$1',
        [row.idempotency_key],
      )
    )[0].count;
    assert.equal(count, '1');
  }
  assertLedgerBalances(before, after, created);
  assertSafeRejections(responses, allowedErrors);
  result.verified = true;
  saveEvidence(label, result);
  return result;
}
