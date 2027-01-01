-- Verificação do agendamento web com reserva atômica
-- (migração 20261124001580). Roda tudo numa transação e desfaz no fim.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/agendamento-web-com-reserva.sql
--
-- Termina com ERRO se alguma regra falhar. Rode o arquivo inteiro (ele termina
-- em ROLLBACK), de preferência num banco de teste/homologação. Precisa de uma
-- loja com profissional, serviço ativo e horários livres nos próximos dias.
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_slots record;
  v_h jsonb := '[]'::jsonb;
  v_r record;
  v_d record;
  v_hold timestamptz;
  -- só para provar que a grade não depende da hora em que a verificação roda:
  -- SET verif.agora = '2026-12-18 03:00:00+00' antes do arquivo (padrão: now())
  v_agora timestamptz := coalesce(nullif(current_setting('verif.agora', true), '')::timestamptz, now());
  v_soltar text;
  v_assinatura constant text :=
    'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)'; -- 13 argumentos desde a 20261124003165 (11 desde a 20261124001610)
BEGIN
  -- loja com 8 horários livres (validação pública aceita)
  FOR v_slots IN
    SELECT s.id, coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo') AS tz FROM public.shops s
     WHERE EXISTS (SELECT 1 FROM public.professionals p WHERE p.shop_id = s.id)
       AND EXISTS (SELECT 1 FROM public.services v WHERE v.shop_id = s.id AND v.active)
  LOOP
    SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.ini), '[]'::jsonb) INTO v_h FROM (
     -- um horário por DIA (nunca dois no mesmo dia): os oito não se atrapalham
     SELECT * FROM (SELECT DISTINCT ON ((z.ini AT TIME ZONE v_slots.tz)::date) z.pro, z.srv, z.ini, z.fim FROM (
      SELECT c.pro, c.srv, t.ini, t.ini + make_interval(mins => coalesce(c.dur, 30)) AS fim
        FROM (SELECT DISTINCT ON (p.id) p.id pro, v.id srv, v.duration_minutes dur
                FROM public.professionals p
                JOIN public.services v ON v.shop_id = p.shop_id AND v.active
               WHERE p.shop_id = v_slots.id
               ORDER BY p.id, v.id LIMIT 2) c,
             -- as 24 horas de cada dia, ancoradas no INÍCIO DO DIA no fuso da loja (e
             -- não na hora em que o teste roda)
             (SELECT ((date_trunc('day', v_agora AT TIME ZONE v_slots.tz)
                       + make_interval(days => d, hours => hh)) AT TIME ZONE v_slots.tz) ini
                FROM generate_series(2, 16) d, generate_series(0, 23) hh) t,
             LATERAL public.dz23_validate_public_booking(
               v_slots.id, c.pro, c.srv, t.ini, t.ini + make_interval(mins => coalesce(c.dur, 30))) x
       WHERE x.reason IS NULL
         -- livre DE VERDADE: o banco local tem agenda de uso real, e a validação
         -- pública não olha agendamento, reserva nem bloqueio (quem olha é o
         -- agendamento, que devolve slot_taken)
         AND NOT EXISTS (
           SELECT 1 FROM public.appointments a
            WHERE a.professional_id = c.pro AND a.status NOT IN ('canceled', 'no_show')
              AND tstzrange(a.starts_at, a.ends_at, '[)')
                  && tstzrange(t.ini, t.ini + make_interval(mins => coalesce(c.dur, 30)), '[)'))
         AND NOT EXISTS (
           SELECT 1 FROM public.appointment_holds h
            WHERE h.professional_id = c.pro AND h.expires_at > now()
              AND tstzrange(h.starts_at, h.ends_at, '[)')
                  && tstzrange(t.ini, t.ini + make_interval(mins => coalesce(c.dur, 30)), '[)'))
         AND NOT EXISTS (
           SELECT 1 FROM public.barber_schedule_blocks b
            WHERE b.shop_id = v_slots.id AND (b.professional_id IS NULL OR b.professional_id = c.pro)
              AND tstzrange(b.starts_at, b.ends_at, '[)')
                  && tstzrange(t.ini, t.ini + make_interval(mins => coalesce(c.dur, 30)), '[)'))
         AND NOT EXISTS (
           SELECT 1 FROM public.calendar_busy_blocks cb
            WHERE cb.professional_id = c.pro AND cb.start_time < t.ini + make_interval(mins => coalesce(c.dur, 30))
              AND cb.end_time > t.ini)
     ) z
     ORDER BY (z.ini AT TIME ZONE v_slots.tz)::date, z.ini, z.pro) d
     ORDER BY d.ini LIMIT 8
    ) q;
    IF jsonb_array_length(v_h) = 8 THEN v_loja := v_slots.id; EXIT; END IF;
  END LOOP;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'sem loja com 8 horários livres: a verificação não pode agendar';
  END IF;

  DELETE FROM public.tenant_payment_accounts WHERE shop_id = v_loja;

  -- 1) loja sem conta de pagamento: agenda, sem reserva
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->0->>'pro')::uuid, (v_h->0->>'srv')::uuid, (v_h->0->>'ini')::timestamptz,
    (v_h->0->>'fim')::timestamptz, 'Verificação A', '11999990001', NULL, NULL, 'verif1580-a');
  IF NOT v_r.ok THEN RAISE EXCEPTION 'regra 1: agendamento falhou (%)', v_r.error; END IF;
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF v_hold IS NOT NULL THEN RAISE EXCEPTION 'regra 1: loja sem conta ganhou reserva'; END IF;

  -- 2) FULL com subconta não ACTIVE: sem reserva
  INSERT INTO public.tenant_payment_accounts
         (shop_id, stripe_connected_account_id, stripe_status, policy_type, card_enabled, pix_enabled)
  VALUES (v_loja, 'acct_verif1580', 'UNDER_REVIEW', 'FULL', true, false);
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->1->>'pro')::uuid, (v_h->1->>'srv')::uuid, (v_h->1->>'ini')::timestamptz,
    (v_h->1->>'fim')::timestamptz, 'Verificação B', '11999990002', NULL, NULL, 'verif1580-b');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS NOT NULL THEN RAISE EXCEPTION 'regra 2: subconta inativa ganhou reserva'; END IF;

  -- 3) ACTIVE sem meio ligado: sem reserva
  UPDATE public.tenant_payment_accounts
     SET stripe_status = 'ACTIVE', card_enabled = false, pix_enabled = false WHERE shop_id = v_loja;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->2->>'pro')::uuid, (v_h->2->>'srv')::uuid, (v_h->2->>'ini')::timestamptz,
    (v_h->2->>'fim')::timestamptz, 'Verificação C', '11999990003', NULL, NULL, 'verif1580-c');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS NOT NULL THEN RAISE EXCEPTION 'regra 3: loja sem meio ganhou reserva'; END IF;

  -- 4) FULL, ACTIVE, cartão: reserva de 33 min no agendamento pendente
  UPDATE public.tenant_payment_accounts SET card_enabled = true WHERE shop_id = v_loja;
  SELECT * INTO v_d FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->3->>'pro')::uuid, (v_h->3->>'srv')::uuid, (v_h->3->>'ini')::timestamptz,
    (v_h->3->>'fim')::timestamptz, 'Verificação D', '11999990004', NULL, NULL, 'verif1580-d');
  SELECT payment_hold_until INTO v_hold FROM public.appointments
   WHERE id = v_d.appointment_id AND status = 'pending';
  IF NOT v_d.ok OR v_hold IS DISTINCT FROM now() + interval '33 minutes' THEN
    RAISE EXCEPTION 'regra 4: reserva esperada de 33 min, veio %', v_hold - now();
  END IF;

  -- 5) repetição com a mesma chave, NA MESMA transação (o created_at ainda é
  --    igual a now()): mesmo agendamento, reserva maior não é encurtada nem estendida
  UPDATE public.appointments
     SET payment_hold_until = now() + interval '2 hours'
   WHERE id = v_d.appointment_id;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->3->>'pro')::uuid, (v_h->3->>'srv')::uuid, (v_h->3->>'ini')::timestamptz,
    (v_h->3->>'fim')::timestamptz, 'Verificação D', '11999990004', NULL, NULL, 'verif1580-d');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_d.appointment_id;
  IF NOT v_r.ok OR v_r.appointment_id <> v_d.appointment_id
     OR v_hold IS DISTINCT FROM now() + interval '2 hours' THEN
    RAISE EXCEPTION 'regra 5: repetição mexeu na reserva (%)', v_hold - now();
  END IF;

  -- 6) repetição de agendamento sem reserva não ganha reserva
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = v_d.appointment_id;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->3->>'pro')::uuid, (v_h->3->>'srv')::uuid, (v_h->3->>'ini')::timestamptz,
    (v_h->3->>'fim')::timestamptz, 'Verificação D', '11999990004', NULL, NULL, 'verif1580-d');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_d.appointment_id;
  IF v_hold IS NOT NULL THEN RAISE EXCEPTION 'regra 6: repetição criou reserva'; END IF;

  -- 7) DEPOSIT: reserva
  UPDATE public.tenant_payment_accounts
     SET policy_type = 'DEPOSIT', deposit_type = 'PERCENTAGE', deposit_value = 30 WHERE shop_id = v_loja;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->4->>'pro')::uuid, (v_h->4->>'srv')::uuid, (v_h->4->>'ini')::timestamptz,
    (v_h->4->>'fim')::timestamptz, 'Verificação G', '11999990005', NULL, NULL, 'verif1580-g');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS DISTINCT FROM now() + interval '33 minutes' THEN
    RAISE EXCEPTION 'regra 7: sinal sem reserva de 33 min';
  END IF;

  -- 7b) sinal abaixo do mínimo da Stripe (R$ 0,30 fixo): a cobrança não cobra
  --     online, então não há reserva
  UPDATE public.tenant_payment_accounts
     SET deposit_type = 'FIXED', deposit_value = 0.30 WHERE shop_id = v_loja;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->5->>'pro')::uuid, (v_h->5->>'srv')::uuid, (v_h->5->>'ini')::timestamptz,
    (v_h->5->>'fim')::timestamptz, 'Verificação J', '11999990007', NULL, NULL, 'verif1580-j');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS NOT NULL THEN
    RAISE EXCEPTION 'regra 7b: sinal abaixo do mínimo da Stripe ganhou reserva';
  END IF;

  -- 7c) tetos de valorACobrar: sinal fixo acima do preço vira o preço, e
  --     porcentagem acima de 100 vira 100; os dois cobram online, com reserva
  UPDATE public.tenant_payment_accounts
     SET deposit_type = 'FIXED', deposit_value = 99999 WHERE shop_id = v_loja;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->6->>'pro')::uuid, (v_h->6->>'srv')::uuid, (v_h->6->>'ini')::timestamptz,
    (v_h->6->>'fim')::timestamptz, 'Verificação K', '11999990008', NULL, NULL, 'verif1580-k');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS NULL THEN RAISE EXCEPTION 'regra 7c: sinal fixo acima do preço sem reserva'; END IF;
  UPDATE public.tenant_payment_accounts
     SET deposit_type = 'PERCENTAGE', deposit_value = 150 WHERE shop_id = v_loja;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->7->>'pro')::uuid, (v_h->7->>'srv')::uuid, (v_h->7->>'ini')::timestamptz,
    (v_h->7->>'fim')::timestamptz, 'Verificação L', '11999990009', NULL, NULL, 'verif1580-l');
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_r.appointment_id;
  IF NOT v_r.ok OR v_hold IS NULL THEN RAISE EXCEPTION 'regra 7c: porcentagem acima de 100 sem reserva'; END IF;

  -- 8) horário ocupado: mesmo erro da original, nada criado
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    v_loja, (v_h->4->>'pro')::uuid, (v_h->4->>'srv')::uuid, (v_h->4->>'ini')::timestamptz,
    (v_h->4->>'fim')::timestamptz, 'Verificação H', '11999990006', NULL, NULL, 'verif1580-h');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'slot_taken' OR v_r.appointment_id IS NOT NULL THEN
    RAISE EXCEPTION 'regra 8: horário ocupado deveria dar slot_taken, veio % %', v_r.ok, v_r.error;
  END IF;

  -- 10) soltar a reserva (brizu_soltar_reserva_sem_cobranca): rodada da Stripe
  --     em voo segura; de outra loja não alcança; sem rodada, solta
  UPDATE public.appointments SET payment_hold_until = now() + interval '33 minutes'
   WHERE id = v_d.appointment_id;
  INSERT INTO public.customer_payments
    (shop_id, appointment_id, amount_cents, method, status, provider)
  VALUES (v_loja, v_d.appointment_id, 6000, 'CARD', 'PENDING', 'STRIPE');
  v_soltar := public.brizu_soltar_reserva_sem_cobranca(v_d.appointment_id, v_loja, v_d.client_id);
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_d.appointment_id;
  IF v_soltar <> 'rodada_em_voo' OR v_hold IS NULL THEN
    RAISE EXCEPTION 'regra 10: rodada PENDING deveria segurar a reserva (%)', v_soltar;
  END IF;
  -- sem reserva mas com rodada viva: continua rodada_em_voo (nunca "pague no local")
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = v_d.appointment_id;
  v_soltar := public.brizu_soltar_reserva_sem_cobranca(v_d.appointment_id, v_loja, v_d.client_id);
  IF v_soltar <> 'rodada_em_voo' THEN
    RAISE EXCEPTION 'regra 10: rodada viva sem reserva deveria dar rodada_em_voo (%)', v_soltar;
  END IF;
  UPDATE public.appointments SET payment_hold_until = now() + interval '33 minutes'
   WHERE id = v_d.appointment_id;
  v_soltar := public.brizu_soltar_reserva_sem_cobranca(v_d.appointment_id, gen_random_uuid(), v_d.client_id);
  IF v_soltar <> 'inexistente' THEN RAISE EXCEPTION 'regra 10: outra loja alcançou o agendamento'; END IF;
  UPDATE public.customer_payments SET status = 'EXPIRED' WHERE appointment_id = v_d.appointment_id;
  v_soltar := public.brizu_soltar_reserva_sem_cobranca(v_d.appointment_id, v_loja, v_d.client_id);
  SELECT payment_hold_until INTO v_hold FROM public.appointments WHERE id = v_d.appointment_id;
  IF v_soltar <> 'solta' OR v_hold IS NOT NULL THEN
    RAISE EXCEPTION 'regra 10: sem rodada em voo a reserva deveria ser solta (%)', v_soltar;
  END IF;
  IF has_function_privilege('anon', 'public.brizu_soltar_reserva_sem_cobranca(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_soltar_reserva_sem_cobranca(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'regra 10: anon ou authenticated executa a função de soltar';
  END IF;

  -- 9) só service_role executa
  IF has_function_privilege('anon', v_assinatura, 'EXECUTE')
     OR has_function_privilege('authenticated', v_assinatura, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_assinatura, 'EXECUTE') THEN
    RAISE EXCEPTION 'regra 9: privilégios errados na RPC';
  END IF;

  RAISE NOTICE 'agendamento web com reserva: 12 regras conferidas';
END
$$;

ROLLBACK;
