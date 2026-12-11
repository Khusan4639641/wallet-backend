import { setEvidenceFilename } from '../helpers/wallet-e2e.mjs';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  connectTestDatabase,
  closeTestDatabase,
  gql,
  userQuery,
} from '../helpers/wallet-e2e.mjs';
import { assertUserMatchesSql } from '../helpers/sql-oracle.mjs';

setEvidenceFilename('users-results.json');

const integration =
  process.env.WALLET_MANAGED_RUN === '1' ? describe : describe.skip;
integration('full original user aggregate against independent SQL', () => {
  beforeAll(connectTestDatabase);
  afterAll(closeTestDatabase);
  test.each(['Alice', 'Bob', 'Charlie', 'Dave', 'missing_user'])(
    '%s returns the full original Query.user contract',
    async (name) => {
      for (const replica of [0, 1]) {
        const response = await gql(userQuery(name), replica);
        expect(response.errors).toBeUndefined();
        await assertUserMatchesSql(name, response.data.user);
        if (name === 'Dave')
          expect(response.data.user).toEqual({
            name: 'Dave',
            accounts: [],
            monthlyStats: [],
          });
        if (name === 'missing_user') expect(response.data.user).toBeNull();
      }
    },
  );
});
