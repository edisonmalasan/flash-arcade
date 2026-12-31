-- Databases that applied 0001 before account recovery was added.
CREATE TABLE IF NOT EXISTS password_resets (
  token TEXT PRIMARY KEY,
  player_id UUID NOT NULL UNIQUE REFERENCES players (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
