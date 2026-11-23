
DO $$
DECLARE
  s RECORD;
  day_keys TEXT[] := ARRAY['sun','mon','tue','wed','thu','fri','sat'];
  k TEXT;
  idx INT;
  d JSONB;
  v_open TEXT;
  v_close TEXT;
  v_closed BOOLEAN;
BEGIN
  FOR s IN SELECT id, business_hours FROM public.shops WHERE business_hours IS NOT NULL LOOP
    DELETE FROM public.business_hours WHERE shop_id = s.id;
    FOR idx IN 0..6 LOOP
      k := day_keys[idx + 1];
      d := s.business_hours -> k;
      IF d IS NULL THEN CONTINUE; END IF;
      v_open := NULLIF(d ->> 'open','');
      v_close := NULLIF(d ->> 'close','');
      v_closed := COALESCE((d ->> 'closed')::boolean, false) OR v_open IS NULL OR v_close IS NULL;
      INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, break_start, break_end, closed)
      VALUES (
        s.id,
        idx,
        CASE WHEN v_closed THEN NULL ELSE v_open::time END,
        CASE WHEN v_closed THEN NULL ELSE v_close::time END,
        NULL, NULL,
        v_closed
      );
    END LOOP;
  END LOOP;
END $$;
