CREATE OR REPLACE FUNCTION public.mp_write_story(room_key uuid, expected_month integer, changes jsonb, finish boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  item jsonb;
  actor jsonb;
  flags jsonb;
  rec mp_players%ROWTYPE;
BEGIN
  PERFORM 1 FROM mp_rooms WHERE id = room_key AND status = 'playing' AND current_month = expected_month FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF jsonb_array_length(changes) NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'Invalid story batch'; END IF;
  -- Validate and lock every input before writing the first result.
  FOR item IN SELECT value FROM jsonb_array_elements(changes) ORDER BY value->>'id' LOOP
    SELECT * INTO rec FROM mp_players WHERE id = (item->>'id')::uuid AND room_id = room_key FOR UPDATE;
    IF NOT FOUND OR rec.status IS DISTINCT FROM item->>'status'
      OR rec.game_state IS DISTINCT FROM nullif(item->'previous','null'::jsonb)
      OR rec.id::text IS DISTINCT FROM item#>>'{next,player,id}' THEN RETURN false; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(changes) LOOP
    actor := item#>'{next,player}';
    flags := actor->'flags';
    UPDATE mp_players SET game_state = item->'next', status = actor->>'status',
      respect = (actor#>>'{stats,respect}')::numeric, health_band = item->>'health_band',
      gang_tier = (flags->>'gangTier')::integer, solitary_months = (flags->>'solitaryMonths')::integer,
      private_state = private_state || jsonb_build_object('stats',actor->'stats','isSnitch',flags->'isSnitch',
        'isWrongful',flags->'isWrongful','consequenceTags',actor->'consequenceTags','pendingEffects',item#>'{next,pendingEffects}'),
      final_stats = CASE WHEN actor->>'status' <> 'in_prison' THEN actor->'stats' ELSE final_stats END,
      committed_at = CASE WHEN actor->>'status' = 'in_prison' THEN committed_at END,
      committed_stance = CASE WHEN actor->>'status' = 'in_prison' THEN committed_stance END,
      intended_stance = CASE WHEN actor->>'status' = 'in_prison' THEN intended_stance END,
      updated_at = now() WHERE id = (item->>'id')::uuid;
  END LOOP;
  IF finish THEN UPDATE mp_rooms SET status = 'finished', finished_at = now() WHERE id = room_key; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.mp_write_story(uuid,integer,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_write_story(uuid,integer,jsonb,boolean) TO service_role;
