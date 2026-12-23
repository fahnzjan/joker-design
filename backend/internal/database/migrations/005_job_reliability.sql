ALTER TABLE mira_generation_jobs ADD COLUMN lease_until timestamptz;

-- Preserve receipts recorded by the earlier image worker. An in-flight POST
-- without a receipt may have been accepted and cannot safely be repeated.
UPDATE mira_generation_jobs j
SET upstream_id = g.task_id
FROM mira_generations g
WHERE j.kind = 'image' AND j.id = g.id AND j.user_id = g.user_id
  AND j.upstream_id = '' AND coalesce(g.task_id, '') <> '';

UPDATE mira_generation_jobs
SET lease_until = now(), payload = NULL
WHERE phase = 'sending' AND (kind = 'image' OR result @> '{"managed":true}');

-- Older versions counted every successful poll as an attempt.
UPDATE mira_generation_jobs
SET attempts = 0
WHERE phase IN ('queued','sending','polling')
  AND (kind = 'image' OR result @> '{"managed":true}');

CREATE INDEX mira_generation_jobs_leases ON mira_generation_jobs(lease_until)
    WHERE phase IN ('sending','polling') AND lease_until IS NOT NULL;

-- Ledger entries must outlive the 30-day retention of image job receipts.
CREATE TABLE mira_credit_ledger (
    job_id text NOT NULL,
    user_id text NOT NULL REFERENCES mira_users(id) ON DELETE CASCADE,
    kind text NOT NULL,
    amount bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (job_id, kind),
    CHECK ((kind = 'debit' AND amount < 0) OR (kind = 'refund' AND amount > 0))
);
CREATE INDEX mira_credit_ledger_user ON mira_credit_ledger(user_id, created_at);

-- Both submission paths insert the job in their own transaction. A trigger
-- keeps the ledger atomic with that insert and with every terminal failure,
-- including failures detected by the compensation scan.
CREATE FUNCTION mira_account_generation_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO mira_credit_ledger(job_id, user_id, kind, amount)
        VALUES (NEW.id, NEW.user_id, 'debit', -1);
    ELSE
        INSERT INTO mira_credit_ledger(job_id, user_id, kind, amount)
        SELECT job_id, user_id, 'refund', -amount FROM mira_credit_ledger
        WHERE job_id = NEW.id AND user_id = NEW.user_id AND kind = 'debit'
        ON CONFLICT (job_id, kind) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER mira_charge_generation AFTER INSERT ON mira_generation_jobs
    FOR EACH ROW WHEN (NEW.phase = 'queued' AND
        (NEW.kind = 'image' OR NEW.result @> '{"managed":true}'))
    EXECUTE FUNCTION mira_account_generation_job();

CREATE TRIGGER mira_refund_generation AFTER UPDATE OF phase ON mira_generation_jobs
    FOR EACH ROW WHEN (NEW.phase = 'failed')
    EXECUTE FUNCTION mira_account_generation_job();
