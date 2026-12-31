-- Flash Arcade Core Platform Schema (PostgreSQL 17)
-- Mirrors apps/api/src/db/schema.ts (ADRs 0005, 0006, 0007, 0011, 0013 + Contract Section 8).

CREATE TABLE IF NOT EXISTS players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  username_lower TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'Player',
  banned BOOLEAN NOT NULL DEFAULT FALSE,
  ban_reason TEXT,
  save_retained_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS players_email_idx ON players (email);

CREATE TABLE IF NOT EXISTS email_verifications (
  token TEXT PRIMARY KEY,
  player_id UUID NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_resets (
  token TEXT PRIMARY KEY,
  player_id UUID NOT NULL UNIQUE REFERENCES players (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS friend_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_player_id UUID NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  to_player_id UUID NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS friendships (
  player_id UUID NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  friend_player_id UUID NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (player_id, friend_player_id)
);

CREATE TABLE IF NOT EXISTS title_availability_overrides (
  slug TEXT PRIMARY KEY,
  desired_availability TEXT NOT NULL,
  reason TEXT,
  updated_by_player_id UUID REFERENCES players (id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_player_id UUID REFERENCES players (id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_grants (
  id UUID PRIMARY KEY,
  admin_player_id UUID NOT NULL REFERENCES players (id),
  admin_username TEXT NOT NULL,
  target_player_id UUID NOT NULL REFERENCES players (id),
  target_username TEXT NOT NULL,
  title_slug TEXT NOT NULL,
  resource_key TEXT NOT NULL,
  amount INTEGER NOT NULL,
  item_id TEXT,
  character_id TEXT,
  reason TEXT NOT NULL,
  outcome TEXT NOT NULL,
  outcome_code TEXT,
  outcome_message TEXT,
  before_balance BIGINT,
  after_balance BIGINT,
  active_session_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_grants_target_player_idx ON admin_grants (target_player_id);
CREATE INDEX IF NOT EXISTS admin_grants_title_slug_idx ON admin_grants (title_slug);
CREATE INDEX IF NOT EXISTS admin_grants_created_at_idx ON admin_grants (created_at);
