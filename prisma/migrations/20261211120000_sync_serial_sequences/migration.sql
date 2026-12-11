-- Advance sequences beyond explicit seed IDs without rewinding used sequences.
WITH sequence_state AS (
  SELECT
    (SELECT MAX(id) FROM users) AS max_id,
    pg_sequence_last_value(pg_get_serial_sequence('users', 'id')::regclass) AS sequence_value
)
SELECT setval(
  pg_get_serial_sequence('users', 'id'),
  GREATEST(COALESCE(max_id, 1), COALESCE(sequence_value, 1)),
  max_id IS NOT NULL OR sequence_value IS NOT NULL
)
FROM sequence_state;

WITH sequence_state AS (
  SELECT
    (SELECT MAX(id) FROM accounts) AS max_id,
    pg_sequence_last_value(pg_get_serial_sequence('accounts', 'id')::regclass) AS sequence_value
)
SELECT setval(
  pg_get_serial_sequence('accounts', 'id'),
  GREATEST(COALESCE(max_id, 1), COALESCE(sequence_value, 1)),
  max_id IS NOT NULL OR sequence_value IS NOT NULL
)
FROM sequence_state;

WITH sequence_state AS (
  SELECT
    (SELECT MAX(id) FROM transactions) AS max_id,
    pg_sequence_last_value(pg_get_serial_sequence('transactions', 'id')::regclass) AS sequence_value
)
SELECT setval(
  pg_get_serial_sequence('transactions', 'id'),
  GREATEST(COALESCE(max_id, 1), COALESCE(sequence_value, 1)),
  max_id IS NOT NULL OR sequence_value IS NOT NULL
)
FROM sequence_state;