-- MP-14: Expand mp_messages.preset_code check constraint with 18+ prison-slang & co-conspirator quickchat codes
-- Rollback (if needed): re-apply 002_quickchat_codes.sql after deleting rows with new preset_code values.

ALTER TABLE mp_messages DROP CONSTRAINT IF EXISTS mp_messages_preset_code_check;
ALTER TABLE mp_messages
  ADD CONSTRAINT mp_messages_preset_code_check CHECK (
    preset_code IN (
      'COME_HARD_LABOR',
      'I_PICK_TRAIN_STUDY',
      'I_PICK_SOCIALIZE',
      'I_PICK_LAY_LOW',
      'I_AM_AFK',
      'WAIT_FOR_ME',
      'KEEP_SILENT',
      'WATCH_SNITCH',
      'NEED_FUNDS_HELP',
      'COVER_SHAKEDOWN',
      'PLAN_BREAKOUT',
      'PAY_DEBT_NOW'
    )
  );
