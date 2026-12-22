CREATE TABLE mira_users (
    id text PRIMARY KEY,
    position bigint GENERATED ALWAYS AS IDENTITY,
    name text NOT NULL,
    folded_name text NOT NULL UNIQUE,
    sort_key bytea NOT NULL,
    admin boolean NOT NULL,
    disabled boolean NOT NULL,
    salt text NOT NULL,
    password_hash text NOT NULL
);
CREATE INDEX mira_users_position ON mira_users(position);
CREATE INDEX mira_users_name ON mira_users(sort_key);

CREATE TABLE mira_sessions (
    digest text PRIMARY KEY,
    user_id text NOT NULL REFERENCES mira_users(id) ON DELETE CASCADE,
    staff boolean NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX mira_sessions_user ON mira_sessions(user_id);
CREATE INDEX mira_sessions_expiry ON mira_sessions(expires_at);

CREATE TABLE mira_tokens (
    id text PRIMARY KEY,
    priority integer NOT NULL UNIQUE DEFERRABLE INITIALLY DEFERRED,
    name text NOT NULL,
    folded_name text NOT NULL UNIQUE,
    sort_key bytea NOT NULL,
    disabled boolean NOT NULL,
    secret text NOT NULL DEFAULT '',
    CHECK (id <> 'default' OR secret = '')
);
CREATE TABLE mira_models (
    token_id text REFERENCES mira_tokens(id) ON DELETE CASCADE,
    model_id text NOT NULL,
    position integer NOT NULL,
    definition jsonb NOT NULL,
    configured boolean NOT NULL,
    PRIMARY KEY (token_id, model_id),
    UNIQUE (token_id, position),
    CHECK (definition->>'id' = model_id)
);

CREATE TABLE mira_presets (
    id text PRIMARY KEY,
    position bigint GENERATED ALWAYS AS IDENTITY,
    folded_name text NOT NULL UNIQUE,
    sort_key bytea NOT NULL,
    weight integer NOT NULL,
    updated_at timestamptz NOT NULL,
    disabled boolean NOT NULL,
    document jsonb NOT NULL CHECK (document->>'id' = id)
);
CREATE INDEX mira_presets_order ON mira_presets(weight, updated_at DESC, position);
CREATE INDEX mira_presets_name ON mira_presets(sort_key);

-- The original request/response metadata remains a historical snapshot even after token removal.
CREATE TABLE mira_generations (
    id text PRIMARY KEY,
    position bigint GENERATED ALWAYS AS IDENTITY,
    created_at timestamptz NOT NULL,
    document jsonb NOT NULL CHECK (document->>'id' = id),
    user_id text GENERATED ALWAYS AS (document->>'user_id') STORED,
    task_id text GENERATED ALWAYS AS (document->>'task_id') STORED,
    model text GENERATED ALWAYS AS (document->>'model') STORED,
    status text GENERATED ALWAYS AS (document->>'status') STORED,
    total_tokens bigint GENERATED ALWAYS AS (coalesce((document#>>'{usage,total_tokens}')::bigint,0)) STORED
);
CREATE INDEX mira_generations_position ON mira_generations(position DESC);
CREATE INDEX mira_generations_time ON mira_generations(created_at DESC);
CREATE INDEX mira_generations_task ON mira_generations(user_id,task_id);
CREATE INDEX mira_generations_model ON mira_generations(model);
CREATE INDEX mira_generations_status ON mira_generations(status);

CREATE TABLE mira_workspaces (
    user_id text PRIMARY KEY REFERENCES mira_users(id) ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision >= 0),
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mira_imports (
    source text PRIMARY KEY,
    imported_at timestamptz NOT NULL DEFAULT now()
);
