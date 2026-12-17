export const BOOTSTRAP_LOCK_KEY = 718293401;

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS party_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  version BIGINT NOT NULL DEFAULT 1,
  reset_epoch INT NOT NULL DEFAULT 1,
  next_directive_num INT NOT NULL DEFAULT 1,
  cooldown_seconds INT NOT NULL DEFAULT 5 CHECK (cooldown_seconds BETWEEN 0 AND 30),
  theme TEXT NOT NULL DEFAULT 'classified',
  printer_status JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE party_state ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'classified';

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 500),
  enabled BOOLEAN NOT NULL DEFAULT true,
  in_deck BOOLEAN NOT NULL DEFAULT true,
  queue_order INT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS dealt_log (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  reset_epoch INT NOT NULL,
  directive_num INT NOT NULL,
  printed_directive_num INT NULL,
  mission_id TEXT NULL REFERENCES missions(id) ON DELETE SET NULL,
  mission_text TEXT NOT NULL,
  dealt_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('host', 'kiosk')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  id BIGSERIAL PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip_time ON auth_attempts (ip_hash, attempted_at DESC);
`;
