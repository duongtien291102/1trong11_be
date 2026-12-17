-- Multiplayer A2 (v2.5-mp-alpha) — Supabase Schema & RLS
-- 4 tables: mp_rooms, mp_players, mp_messages, mp_votekicks

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS mp_rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code TEXT NOT NULL UNIQUE,
  seed TEXT NOT NULL,
  country_id TEXT NOT NULL CHECK (country_id IN ('US', 'VN', 'SV', 'NO')),
  crime_id TEXT NOT NULL,
  sentence_total INT NOT NULL CHECK (sentence_total >= 1),
  initial_stats JSONB NOT NULL,
  family_support INT NOT NULL DEFAULT 0 CHECK (family_support BETWEEN 0 AND 3),
  host_player_id UUID,
  current_month INT NOT NULL DEFAULT 0 CHECK (current_month >= 0),
  status TEXT NOT NULL DEFAULT 'lobby'
    CHECK (status IN ('lobby', 'playing', 'finished')),
  max_players INT NOT NULL DEFAULT 3 CHECK (max_players BETWEEN 2 AND 3),
  shared_speed INT NOT NULL DEFAULT 1 CHECK (shared_speed IN (1, 4, 16)),
  shared_speed_updated_by UUID,
  shared_speed_updated_at TIMESTAMPTZ,
  current_turn_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS mp_players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES mp_rooms(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  player_token_hash TEXT NOT NULL,
  current_month INT NOT NULL DEFAULT 0 CHECK (current_month >= 0),
  status TEXT NOT NULL DEFAULT 'in_prison'
    CHECK (status IN ('in_prison', 'released', 'deceased', 'escaped', 'exonerated', 'recidivist', 'kicked')),
  health_band TEXT NOT NULL DEFAULT 'khỏe'
    CHECK (health_band IN ('khỏe', 'mệt', 'yếu', 'nguy kịch')),
  respect INT NOT NULL DEFAULT 0,
  gang_tier INT NOT NULL DEFAULT 0 CHECK (gang_tier BETWEEN 0 AND 3),
  solitary_months INT NOT NULL DEFAULT 0 CHECK (solitary_months >= 0),
  intended_stance TEXT CHECK (intended_stance IN ('HARD_LABOR', 'TRAIN_STUDY', 'SOCIALIZE', 'LAY_LOW')),
  committed_stance TEXT CHECK (committed_stance IN ('HARD_LABOR', 'TRAIN_STUDY', 'SOCIALIZE', 'LAY_LOW')),
  committed_at TIMESTAMPTZ,
  private_state JSONB NOT NULL,
  final_stats JSONB,
  is_online BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kicked_at TIMESTAMPTZ,
  kicked_by UUID[],
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mp_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES mp_rooms(id) ON DELETE CASCADE,
  player_id UUID NOT NULL REFERENCES mp_players(id) ON DELETE CASCADE,
  preset_code TEXT NOT NULL CHECK (
    preset_code IN (
      'COME_HARD_LABOR',
      'I_PICK_TRAIN_STUDY',
      'I_PICK_SOCIALIZE',
      'I_PICK_LAY_LOW',
      'I_AM_AFK',
      'WAIT_FOR_ME'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mp_votekicks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES mp_rooms(id) ON DELETE CASCADE,
  target_player_id UUID NOT NULL REFERENCES mp_players(id) ON DELETE CASCADE,
  voter_id UUID NOT NULL REFERENCES mp_players(id) ON DELETE CASCADE,
  result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'passed', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, target_player_id, voter_id)
);

CREATE INDEX IF NOT EXISTS idx_mp_rooms_status ON mp_rooms(status);
CREATE INDEX IF NOT EXISTS idx_mp_rooms_code ON mp_rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_mp_players_room ON mp_players(room_id);
CREATE INDEX IF NOT EXISTS idx_mp_messages_room_created ON mp_messages(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mp_votekicks_room_target ON mp_votekicks(room_id, target_player_id, created_at DESC);

-- Row Level Security: block direct browser anon access; only backend service_role reads/writes.
ALTER TABLE mp_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_votekicks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON mp_rooms, mp_players, mp_messages, mp_votekicks FROM anon, authenticated;
GRANT ALL ON mp_rooms, mp_players, mp_messages, mp_votekicks TO service_role;
