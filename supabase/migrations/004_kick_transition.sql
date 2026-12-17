-- Serialize ballots for a room and persist the outcome in the same transaction.
CREATE OR REPLACE FUNCTION mp_cast_kick(r uuid, target uuid, voter uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  room_status text;
  member mp_players%ROWTYPE;
  active_count integer;
  voters uuid[];
  needed integer;
  ts timestamptz := now();
BEGIN
  SELECT status INTO room_status FROM mp_rooms WHERE id = r FOR UPDATE;
  SELECT * INTO member FROM mp_players WHERE room_id = r AND id = target FOR UPDATE;
  IF room_status = 'finished' OR member.id IS NULL OR member.status <> 'in_prison'
     OR member.committed_stance IS NOT NULL OR voter = target OR NOT EXISTS (
       SELECT 1 FROM mp_players WHERE room_id = r AND id = voter AND status = 'in_prison'
     ) THEN RETURN NULL; END IF;
  INSERT INTO mp_votekicks(room_id,target_player_id,voter_id) VALUES(r,target,voter)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE mp_players SET last_seen_at = ts WHERE id = voter;
  SELECT count(*) INTO active_count FROM mp_players WHERE room_id = r AND status = 'in_prison';
  needed := greatest(1, least(active_count - 1, ceil(active_count * 2.0 / 3)::integer));
  SELECT array_agg(v.voter_id ORDER BY v.created_at, v.id) INTO voters FROM mp_votekicks v
    JOIN mp_players p ON p.id = v.voter_id AND p.status = 'in_prison'
    WHERE v.room_id = r AND v.target_player_id = target;
  IF cardinality(voters) >= needed THEN
    UPDATE mp_players SET status = 'deceased', kicked_at = ts, kicked_by = voters,
      final_stats = private_state->'stats', intended_stance = NULL, committed_stance = NULL,
      committed_at = NULL, game_state = jsonb_set(game_state,'{player,status}','"deceased"')
      WHERE id = target;
    UPDATE mp_votekicks SET result = 'passed' WHERE room_id = r AND target_player_id = target;
    -- Recount previously cast ballots after a three-person room drops to two.
    IF active_count = 3 THEN
      SELECT p.* INTO member FROM mp_players p
        JOIN mp_votekicks v ON v.target_player_id = p.id AND v.room_id = r
        JOIN mp_players sender ON sender.id = v.voter_id AND sender.status = 'in_prison'
        WHERE p.room_id = r AND p.status = 'in_prison' AND p.committed_stance IS NULL
        ORDER BY v.created_at, v.id LIMIT 1;
      IF FOUND THEN
        UPDATE mp_players SET status = 'deceased', kicked_at = ts,
          kicked_by = ARRAY(SELECT id FROM mp_players WHERE room_id = r AND status = 'in_prison' AND id <> member.id),
          final_stats = private_state->'stats', intended_stance = NULL, committed_at = NULL,
          game_state = jsonb_set(game_state,'{player,status}','"deceased"') WHERE id = member.id;
        UPDATE mp_votekicks SET result = 'passed' WHERE room_id = r AND target_player_id = member.id;
        active_count := 2;
      END IF;
    END IF;
    IF active_count = 2 THEN
      UPDATE mp_rooms SET status = 'finished', finished_at = ts WHERE id = r;
    END IF;
  END IF;
  RETURN jsonb_build_object('votes',cardinality(voters),'needed',needed,'passed',cardinality(voters) >= needed);
END;
$$;
REVOKE ALL ON FUNCTION mp_cast_kick(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mp_cast_kick(uuid,uuid,uuid) TO service_role;
