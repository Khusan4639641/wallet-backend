WITH owner AS (
  SELECT id,name FROM users WHERE name=$1 ORDER BY id LIMIT 1
), ours AS (
  SELECT a.* FROM accounts a JOIN owner u ON u.id=a.user_id
), incoming AS (
  SELECT account_to id,SUM(ROUND(amount::numeric*100)) cents
  FROM transactions WHERE status='COMPLETED' GROUP BY account_to
), outgoing AS (
  SELECT account_from id,SUM(ROUND(amount::numeric*100)) cents
  FROM transactions WHERE status='COMPLETED' GROUP BY account_from
), held AS (
  SELECT h.account_from id,
    SUM(GREATEST(ROUND(h.amount::numeric*100)-COALESCE((
      SELECT SUM(ROUND(c.amount::numeric*100)) FROM transactions c
      WHERE c.parent_id=h.id AND c.account_from=h.account_from AND c.status='COMPLETED'
    ),0),0)) cents
  FROM transactions h
  WHERE h.status='HELD' AND h.parent_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM transactions c WHERE c.parent_id=h.id
      AND c.account_from=h.account_from AND c.status='FAILED')
  GROUP BY h.account_from
), expected_accounts AS (
  SELECT a.id,jsonb_build_object(
    'currency',a.currency,
    'balance',(COALESCE(i.cents,0)-COALESCE(o.cents,0))/100,
    'available',GREATEST(COALESCE(i.cents,0)-COALESCE(o.cents,0)-COALESCE(h.cents,0),0)/100,
    'transactions',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id',t.id,'status',t.status,'parentId',t.parent_id,
        'amount',(CASE WHEN t.account_to=a.id THEN ROUND(t.amount::numeric*100) ELSE 0 END
                 -CASE WHEN t.account_from=a.id THEN ROUND(t.amount::numeric*100) ELSE 0 END)/100,
        'createdAt',to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) ORDER BY t.created_at DESC,t.id DESC)
      FROM transactions t WHERE t.account_to=a.id OR t.account_from=a.id
    ),'[]'::jsonb)
  ) payload
  FROM ours a LEFT JOIN incoming i ON i.id=a.id
  LEFT JOIN outgoing o ON o.id=a.id LEFT JOIN held h ON h.id=a.id
), flows AS (
  SELECT t.*,
    EXISTS(SELECT 1 FROM ours a WHERE a.id=t.account_from) source_is_ours,
    EXISTS(SELECT 1 FROM ours a WHERE a.id=t.account_to) destination_is_ours
  FROM transactions t WHERE t.status='COMPLETED'
), monthly AS (
  SELECT to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM') AS month,a.currency,
    COALESCE(SUM(ROUND(f.amount::numeric*100)) FILTER(WHERE f.destination_is_ours),0)/100 income,
    COALESCE(SUM(ROUND(f.amount::numeric*100)) FILTER(WHERE f.source_is_ours),0)/100 expense,
    COUNT(*) count
  FROM flows f JOIN ours a ON a.id=CASE WHEN f.destination_is_ours THEN f.account_to ELSE f.account_from END
  WHERE f.source_is_ours<>f.destination_is_ours GROUP BY 1,2
), expected AS (
  SELECT CASE WHEN EXISTS(SELECT 1 FROM owner) THEN jsonb_build_object(
    'name',(SELECT name FROM owner),
    'accounts',COALESCE((SELECT jsonb_agg(payload ORDER BY id) FROM expected_accounts),'[]'::jsonb),
    'monthlyStats',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'month',month,'currency',currency,'income',income,'expense',expense,'count',count
    ) ORDER BY month,currency) FROM monthly),'[]'::jsonb)
  ) ELSE 'null'::jsonb END payload
)
SELECT payload=$2::jsonb matches,
  CASE WHEN payload=$2::jsonb THEN NULL ELSE payload::text END expected FROM expected;
