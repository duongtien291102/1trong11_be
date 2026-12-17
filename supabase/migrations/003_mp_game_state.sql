-- MP-5: Store full MpGameState snapshot per player for deterministic synchronous resolve
ALTER TABLE mp_players ADD COLUMN IF NOT EXISTS game_state JSONB;
