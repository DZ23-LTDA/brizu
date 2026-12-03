-- Verificação: o ID do evento da Agenda só vai para o agendamento se a
-- conexão usada ainda é a mesma e está CONNECTED. Desfaz tudo.
BEGIN;
-- SÓ NO BANCO LOCAL: este roteiro grava dados de teste (desfeitos no fim) e
-- pode criar gatilhos temporários; nunca rode em produção. O banco local é
-- marcado só no PC com: CREATE TABLE private.ambiente_local ();
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;
DO $t$
DECLARE v_prof uuid; v_shop uuid; v_apt uuid; r text; v_ev text;
BEGIN
  SELECT p.id, p.shop_id INTO v_prof, v_shop FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  -- agendamento de teste (gatilhos desligados só aqui: sem fila nem regras)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments(shop_id,professional_id,service_id,starts_at,ends_at)
    SELECT v_shop, v_prof, sv.id, now()+interval '1 day', now()+interval '1 day 30 minutes'
      FROM public.services sv WHERE sv.shop_id=v_shop LIMIT 1
    RETURNING id INTO v_apt;
  SET LOCAL session_replication_role = origin;
  IF v_apt IS NULL THEN RAISE EXCEPTION 'FALHOU: loja de teste sem servico para criar agendamento'; END IF;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-nova','b@gmail.com');

  r := public.brizu_gravar_evento_google(v_apt, v_shop, v_prof, 'chave-antiga', 'evt-antigo');
  SELECT google_event_id INTO v_ev FROM public.appointments WHERE id=v_apt;
  IF r <> 'mudou' OR v_ev IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: conta antiga gravou (% / %)', r, v_ev; END IF;

  UPDATE public.professional_calendar_tokens SET state='DISCONNECTING' WHERE professional_id=v_prof;
  r := public.brizu_gravar_evento_google(v_apt, v_shop, v_prof, 'chave-nova', 'evt-x');
  IF r <> 'mudou' THEN RAISE EXCEPTION 'FALHOU: desconectando gravou (%)', r; END IF;

  UPDATE public.professional_calendar_tokens SET state='CONNECTED' WHERE professional_id=v_prof;
  r := public.brizu_gravar_evento_google(v_apt, v_shop, v_prof, 'chave-nova', 'evt-novo');
  SELECT google_event_id INTO v_ev FROM public.appointments WHERE id=v_apt;
  IF r <> 'ok' OR v_ev <> 'evt-novo' THEN RAISE EXCEPTION 'FALHOU: conexao certa nao gravou (% / %)', r, v_ev; END IF;
  r := public.brizu_gravar_evento_google(v_apt, v_shop, v_prof, 'chave-nova', 'evt-outro');
  IF r <> 'ja_tem' THEN RAISE EXCEPTION 'FALHOU: sobrescreveu ID existente (%)', r; END IF;
  RAISE NOTICE 'recibo do evento: so grava na mesma conexao conectada e nunca sobrescreve';
END $t$;
ROLLBACK;
