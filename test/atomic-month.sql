-- Run after migrations 001–007 in a test database.
BEGIN;
DO $$
DECLARE
  room_id_test uuid := gen_random_uuid();
  member uuid;
  members jsonb := '[]';
  batch jsonb := '[]';
  committed text;
BEGIN
  INSERT INTO mp_rooms(id,room_code,seed,country_id,crime_id,sentence_total,initial_stats,status)
    VALUES(room_id_test,room_id_test::text,'test','VN','test',12,'{}','playing');
  FOR i IN 1..3 LOOP
    member := gen_random_uuid();
    committed := CASE WHEN i < 3 THEN 'LAY_LOW' END;
    INSERT INTO mp_players(id,room_id,display_name,player_token_hash,private_state,committed_stance)
      VALUES(member,room_id_test,'test',member::text,'{}',committed);
    members := members || jsonb_build_object('id',member,'previous',null,'committed',committed);
    batch := batch || jsonb_build_object('id',member,'previous',null,'status','in_prison','health_band','khỏe',
      'next',jsonb_build_object('currentMonth',1,'currentStance','LAY_LOW','player',jsonb_build_object('id',member,
        'status','in_prison','stats','{"respect":30}'::jsonb,'flags','{"gangTier":0,"solitaryMonths":0}'::jsonb)));
  END LOOP;
  BEGIN
    PERFORM mp_write_turn(room_id_test,0,member,'LAY_LOW',members,jsonb_set(batch,'{2,next,player,flags,gangTier}','9'),false,now());
    RAISE EXCEPTION 'Expected final-row constraint violation';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS (SELECT FROM mp_players WHERE room_id=room_id_test AND (current_month<>0 OR game_state IS NOT NULL))
    OR (SELECT count(committed_stance) FROM mp_players WHERE room_id=room_id_test) <> 2
    OR (SELECT current_month FROM mp_rooms WHERE id=room_id_test) <> 0 THEN RAISE EXCEPTION 'Partial month'; END IF;
  IF NOT mp_write_turn(room_id_test,0,member,'LAY_LOW',members,batch,false,now()) THEN RAISE EXCEPTION 'Retry failed'; END IF;
  IF mp_write_turn(room_id_test,0,member,'LAY_LOW',members,batch,false,now()) THEN RAISE EXCEPTION 'Replay applied'; END IF;
  IF (SELECT current_month FROM mp_rooms WHERE id=room_id_test) <> 1
    OR EXISTS (SELECT FROM mp_players WHERE room_id=room_id_test AND (current_month<>1 OR committed_stance IS NOT NULL))
    THEN RAISE EXCEPTION 'Month did not advance together'; END IF;
END;
$$;
ROLLBACK;
