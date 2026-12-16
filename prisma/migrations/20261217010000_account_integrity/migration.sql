BEGIN;

-- Take a consistent snapshot while installing the guards. Never silently
-- replace balances or reserves if a pre-existing database has drifted.
LOCK TABLE transactions, accounts IN SHARE ROW EXCLUSIVE MODE;
CREATE VIEW account_discrepancies AS
WITH ledger AS (
  SELECT account_id, sum(amount) AS total FROM movements GROUP BY account_id
), holds AS (
  SELECT h.account_from AS account_id, sum(h.amount) AS total
  FROM transactions h
  WHERE h.status = 'HELD' AND h.account_from IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM transactions c
      WHERE c.parent_id = h.id AND c.status IN ('COMPLETED', 'FAILED')
    )
  GROUP BY h.account_from
)
SELECT a.id, a.balance, coalesce(l.total, 0) AS expected_balance,
       a.reserved, coalesce(h.total, 0) AS expected_reserved
FROM accounts a
LEFT JOIN ledger l ON l.account_id = a.id
LEFT JOIN holds h ON h.account_id = a.id
WHERE a.balance <> coalesce(l.total, 0) OR a.reserved <> coalesce(h.total, 0);

DO $$ BEGIN
  IF EXISTS (SELECT FROM account_discrepancies) THEN
    RAISE EXCEPTION 'Reconcile account balances and holds before upgrading';
  END IF;
END $$;

-- The only nested account balance writer in this schema is post_operation.
-- Imported holds stay fixed until a hold lifecycle is introduced.
CREATE FUNCTION guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance <> 0 OR NEW.reserved <> 0 THEN
      RAISE EXCEPTION 'A new account must start empty';
    END IF;
  ELSIF NEW.user_id <> OLD.user_id OR NEW.reserved <> OLD.reserved
     OR (NEW.balance <> OLD.balance AND pg_trigger_depth() = 1) THEN
    RAISE EXCEPTION 'Account totals and ownership are protected';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_account BEFORE INSERT OR UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account();

ALTER TABLE transactions ADD CONSTRAINT valid_request_key
  CHECK (request_key IS NULL OR request_key COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,128}$');
COMMIT;
