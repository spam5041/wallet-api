BEGIN;
CREATE UNIQUE INDEX users_name_key ON users(name);
CREATE INDEX accounts_user_id_id_idx ON accounts(user_id,id);
CREATE INDEX transactions_account_from_created_at_id_idx ON transactions(account_from,created_at,id);
CREATE INDEX transactions_account_to_created_at_id_idx ON transactions(account_to,created_at,id);
CREATE INDEX transactions_parent_id_idx ON transactions(parent_id);

-- Reject legacy data requiring rounding.
DO $$ BEGIN
  IF EXISTS (SELECT FROM transactions WHERE amount::text::numeric <> round(amount::text::numeric,2))
  THEN RAISE EXCEPTION 'Review legacy amount precision'; END IF;
END $$;
ALTER TABLE transactions
  ALTER amount TYPE numeric(20,2) USING amount::text::numeric,
  ALTER created_at SET DEFAULT CURRENT_TIMESTAMP,
  ADD request_key varchar(128),
  ADD CHECK (amount > 0 AND amount <> 'NaN'),
  ADD CHECK (account_from IS DISTINCT FROM account_to);
CREATE UNIQUE INDEX transactions_request_key_key ON transactions(request_key);

CREATE VIEW movements AS
  SELECT id, account_from AS account_id, -amount AS amount, created_at
  FROM transactions WHERE status='COMPLETED' AND account_from IS NOT NULL
  UNION ALL
  SELECT id, account_to, amount, created_at
  FROM transactions WHERE status='COMPLETED' AND account_to IS NOT NULL;

ALTER TABLE accounts
  ADD balance numeric(20,2) NOT NULL DEFAULT 0,
  ADD reserved numeric(20,2) NOT NULL DEFAULT 0,
  ADD CHECK (currency IN ('USD','GBP','EUR')),
  ADD CHECK (balance >= reserved AND reserved >= 0 AND balance <> 'NaN');
UPDATE accounts a SET
  balance = coalesce((SELECT sum(amount) FROM movements WHERE account_id=a.id),0),
  reserved = coalesce((SELECT sum(h.amount) FROM transactions h
    WHERE h.account_from=a.id AND h.status='HELD' AND NOT EXISTS
    (SELECT FROM transactions c WHERE c.parent_id=h.id AND c.status IN ('COMPLETED','FAILED'))),0);

SELECT setval('users_id_seq', greatest(max(id),(SELECT last_value FROM users_id_seq))) FROM users;
SELECT setval('accounts_id_seq', greatest(max(id),(SELECT last_value FROM accounts_id_seq))) FROM accounts;
SELECT setval('transactions_id_seq', greatest(max(id),(SELECT last_value FROM transactions_id_seq))) FROM transactions;

CREATE FUNCTION post_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'COMPLETED' OR NEW.request_key IS NULL OR NEW.parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid posting';
  END IF;
  PERFORM id FROM accounts WHERE id IN (NEW.account_from, NEW.account_to) ORDER BY id FOR UPDATE;
  IF (SELECT currency FROM accounts WHERE id=NEW.account_from) <>
     (SELECT currency FROM accounts WHERE id=NEW.account_to) THEN
    RAISE EXCEPTION 'Currency mismatch';
  END IF;
  UPDATE accounts SET balance=balance-NEW.amount WHERE id=NEW.account_from;
  UPDATE accounts SET balance=balance+NEW.amount WHERE id=NEW.account_to;
  RETURN NEW;
END $$;
CREATE TRIGGER post_operation AFTER INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION post_operation();

CREATE FUNCTION reject_history_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable journal';
END $$;
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE OR TRUNCATE ON transactions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_edit();
CREATE TRIGGER immutable_currency BEFORE UPDATE OF currency ON accounts
  FOR EACH ROW WHEN (OLD.currency IS DISTINCT FROM NEW.currency)
  EXECUTE FUNCTION reject_history_edit();
COMMIT;
