-- 001 prohibited a stored credential for the former server-managed channel.
-- Keep all rows, priorities and model definitions intact.
ALTER TABLE mira_tokens DROP CONSTRAINT IF EXISTS mira_tokens_check;
