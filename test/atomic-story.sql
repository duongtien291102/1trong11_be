-- Run after migrations on a test database. All fixtures are rolled back.
BEGIN;
DO $$
DECLARE
  room_id_test uuid := gen_random_uuid();
  member uuid;
  batch jsonb := '[]';
  broken jsonb;
  funds integer := 100;
BEGIN
  INSERT INTO mp_rooms(id,room_code,seed,country_id,crime_id,sentence_total,initial_stats,status)
    VALUES(room_id_test,room_id_test::text,'test','VN','test',12,'{}','playing');
  FOR i IN 1..3 LOOP
    member := gen_random_uuid();
    INSERT INTO mp_players(id,room_id,display_name,player_token_hash,private_state)
      VALUES(member,room_id_test,'test',member::text,'{"stats":{"funds":100}}');
    batch := batch || jsonb_build_array(jsonb_build_object('id',member,'status','in_prison','previous',null,
      'health_band','khỏe','next',jsonb_build_object('player',jsonb_build_object('id',member,
        'status','in_prison','stats',jsonb_build_object('respect',30,'funds',funds+i),
        'flags','{"gangTier":0,"solitaryMonths":0}'::jsonb))));
  END LOOP;
  -- A constraint violation on the last row must undo the first two updates.
  broken := jsonb_set(batch,'{2,next,player,flags,gangTier}','9');
  BEGIN
    PERFORM mp_write_story(room_id_test,0,broken,true);
    RAISE EXCEPTION 'Expected constraint failure';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS (SELECT FROM mp_players WHERE room_id=room_id_test AND game_state IS NOT NULL)
     OR NOT EXISTS (SELECT FROM mp_rooms WHERE id=room_id_test AND status='playing') THEN
    RAISE EXCEPTION 'Partial write after failure';
  END IF;
  IF NOT mp_write_story(room_id_test,0,batch,false) THEN RAISE EXCEPTION 'Retry failed'; END IF;
  IF mp_write_story(room_id_test,0,batch,true) THEN RAISE EXCEPTION 'Stale batch replayed'; END IF;
  IF (SELECT sum((private_state#>>'{stats,funds}')::integer) FROM mp_players WHERE room_id=room_id_test) <> 306
     THEN RAISE EXCEPTION 'Incorrect balances after retry'; END IF;
END;
$$;
ROLLBACK;
