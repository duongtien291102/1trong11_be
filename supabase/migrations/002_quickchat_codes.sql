-- Align mp_messages.preset_code check constraint with MP-2 canonical enum
ALTER TABLE mp_messages DROP CONSTRAINT IF EXISTS mp_messages_preset_code_check;
ALTER TABLE mp_messages
  ADD CONSTRAINT mp_messages_preset_code_check CHECK (
    preset_code IN (
      'COME_HARD_LABOR',
      'I_PICK_TRAIN_STUDY',
      'I_PICK_SOCIALIZE',
      'I_PICK_LAY_LOW',
      'I_AM_AFK',
      'WAIT_FOR_ME'
    )
  );
