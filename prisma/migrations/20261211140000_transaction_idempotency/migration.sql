-- NULL preserves the existing behavior of all historical and unkeyed operations.
ALTER TABLE "transactions" ADD COLUMN "idempotency_key" VARCHAR(128);

-- Global across mutation kinds and replicas; concurrent inserts cannot both commit.
CREATE UNIQUE INDEX "transactions_idempotency_key_key"
ON "transactions"("idempotency_key");
