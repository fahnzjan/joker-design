-- The quote and the ledger use the same existing per-job debit.
CREATE FUNCTION mira_generation_credits() RETURNS bigint
    LANGUAGE sql IMMUTABLE AS $$ SELECT 1::bigint $$;

CREATE OR REPLACE FUNCTION mira_account_generation_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO mira_credit_ledger(job_id, user_id, kind, amount)
        VALUES (NEW.id, NEW.user_id, 'debit', -mira_generation_credits());
    ELSE
        INSERT INTO mira_credit_ledger(job_id, user_id, kind, amount)
        SELECT job_id, user_id, 'refund', -amount FROM mira_credit_ledger
        WHERE job_id = NEW.id AND user_id = NEW.user_id AND kind = 'debit'
        ON CONFLICT (job_id, kind) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;
