import assert from 'node:assert/strict';

export function assertLedgerBalances(before, after, movements) {
  const expected = new Map(before.map((row) => [row.id, BigInt(row.balance)]));
  for (const row of movements) {
    assert.equal(row.status, 'COMPLETED');
    for (const [endpoint, sign] of [
      ['account_from', -1n],
      ['account_to', 1n],
    ]) {
      const id = row[endpoint];
      if (expected.has(id))
        expected.set(id, expected.get(id) + sign * BigInt(row.cents));
    }
  }
  for (const row of after)
    assert.equal(BigInt(row.balance), expected.get(row.id));
}

export function assertSafeRejections(responses, expectedCode) {
  for (const response of responses.filter((item) => item.errors)) {
    assert.equal(response.data, null);
    for (const error of response.errors) {
      if (Array.isArray(expectedCode))
        assert.ok(expectedCode.includes(error.extensions.code));
      else if (expectedCode) assert.equal(error.extensions.code, expectedCode);
      assert.deepEqual(Object.keys(error.extensions), ['code']);
      assert.doesNotMatch(
        JSON.stringify(error),
        /Prisma|PostgreSQL|\$queryRaw|SELECT |pg_sleep|stacktrace|audit13 secret|stage14 simulated|P2002|P0001|55P03/,
      );
    }
  }
}
