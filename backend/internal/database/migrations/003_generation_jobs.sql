-- The application database owns the job. Redis only carries its opaque ID.
CREATE TABLE mira_generation_jobs (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES mira_users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('image', 'video')),
    phase text NOT NULL DEFAULT 'queued' CHECK (phase IN ('queued','sending','polling','done','failed')),
    channel text NOT NULL,
    selection text NOT NULL,
    content_type text NOT NULL,
    payload bytea,
    result text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    due_at timestamptz NOT NULL DEFAULT now(),
    dispatch_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mira_generation_dispatch ON mira_generation_jobs(dispatch_at)
    WHERE phase IN ('queued','sending','polling');
