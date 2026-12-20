-- Validate the exact active roster and its decisions under the same room lock as story writes.
CREATE OR REPLACE FUNCTION public.mp_write_turn(room_key uuid, expected_month integer, actor_id uuid,
  stance text, roster jsonb, changes jsonb, finish boolean, turn_time timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  members integer;
  item jsonb;
  rec mp_players%ROWTYPE;
BEGIN
  PERFORM 1 FROM mp_rooms WHERE id = room_key AND status = 'playing' AND current_month = expected_month FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT count(*) INTO members FROM mp_players WHERE room_id = room_key AND status = 'in_prison';
  IF members <> jsonb_array_length(roster) OR members <> (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(roster))
    OR NOT EXISTS (SELECT FROM jsonb_array_elements(roster) WHERE value->>'id' = actor_id::text)
    THEN RETURN false; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(roster) ORDER BY value->>'id' LOOP
    SELECT * INTO rec FROM mp_players WHERE id = (item->>'id')::uuid AND room_id = room_key FOR UPDATE;
    IF NOT FOUND OR rec.status <> 'in_prison' OR rec.current_month <> expected_month
      OR rec.game_state IS DISTINCT FROM nullif(item->'previous','null'::jsonb)
      OR rec.committed_stance IS DISTINCT FROM item->>'committed' THEN RETURN false; END IF;
  END LOOP;
  IF jsonb_array_length(changes) = 0 THEN
    UPDATE mp_players SET committed_stance = stance, intended_stance = stance, committed_at = turn_time,
      last_seen_at = turn_time, updated_at = turn_time WHERE id = actor_id AND committed_stance IS NULL;
    RETURN FOUND;
  END IF;
  IF members <> jsonb_array_length(changes) OR members <> (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(changes))
    OR EXISTS (SELECT FROM jsonb_array_elements(changes) c WHERE (c#>>'{next,currentMonth}')::integer IS DISTINCT FROM expected_month+1
      OR NOT EXISTS (SELECT FROM jsonb_array_elements(roster) r WHERE r->>'id'=c->>'id'
        AND c#>>'{next,currentStance}' = coalesce(r->>'committed', CASE WHEN r->>'id'=actor_id::text THEN stance END)))
    THEN RETURN false; END IF;
  IF NOT public.mp_write_story(room_key, expected_month, changes, finish) THEN RETURN false; END IF;
  UPDATE mp_players SET current_month = expected_month+1, committed_stance = NULL, intended_stance = NULL, committed_at = NULL,
    last_seen_at = CASE WHEN id = actor_id THEN turn_time ELSE last_seen_at END
    WHERE id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(roster));
  UPDATE mp_rooms SET current_month = expected_month+1, current_turn_started_at = turn_time WHERE id = room_key;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.mp_write_turn(uuid,integer,uuid,text,jsonb,jsonb,boolean,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mp_write_turn(uuid,integer,uuid,text,jsonb,jsonb,boolean,timestamptz) TO service_role;
