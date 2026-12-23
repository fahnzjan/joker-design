-- JSON requests remain queryable. Multipart bodies include binary reference
-- media and must keep the exact bytes matching the stored Content-Type.
ALTER TABLE mira_generation_jobs
    ADD COLUMN upstream_id text NOT NULL DEFAULT '',
    ADD COLUMN error text NOT NULL DEFAULT '',
    ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
    ALTER COLUMN payload TYPE jsonb USING (
        CASE WHEN payload IS NULL THEN NULL
             WHEN content_type = 'application/json' THEN convert_from(payload, 'UTF8')::jsonb
             ELSE jsonb_build_object('body_base64', encode(payload, 'base64')) END
    ),
    ALTER COLUMN result DROP DEFAULT;

UPDATE mira_generation_jobs
SET error = CASE WHEN phase = 'failed' THEN result ELSE '' END,
    updated_at = created_at;

ALTER TABLE mira_generation_jobs
    ALTER COLUMN result TYPE jsonb USING (
        CASE WHEN kind = 'image' AND phase = 'done' THEN jsonb_build_object('url', result)
             ELSE '{}'::jsonb END
    ),
    ALTER COLUMN result SET DEFAULT '{}'::jsonb;

CREATE INDEX mira_generation_jobs_user_phase_created
    ON mira_generation_jobs (user_id, phase, created_at);
