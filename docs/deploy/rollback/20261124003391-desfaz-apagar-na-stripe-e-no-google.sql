-- Rollback da 20261124003391 (o que foi apagado aqui sai da Stripe e do Google). Volte o app ANTES.
-- ATENÇÃO: o que já foi apagado lá fora NÃO volta. Se a fila tem algo, este arquivo PARA: apagar a fila perderia a única
-- referência do que ainda precisa sair. Ligue as rotinas e espere esvaziar, ou apague a fila à mão, sabendo disso.
-- A rotina da saída da equipe volta a se recusar a rodar enquanto não houver quem apague os contatos (20261124003390). Os que
-- faltam seguem em private.brizu_google_contatos_a_apagar, com a chave guardada, e PARADOS até a 20261124003391 ser reaplicada.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- nada entra na fila entre a conferência e o fim
LOCK TABLE private.brizu_fora_a_apagar IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar) THEN
    RAISE EXCEPTION 'há o que apagar na Stripe ou no Google em private.brizu_fora_a_apagar; veja o começo deste arquivo';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-apagar-fora') THEN
    PERFORM cron.unschedule('brizu-apagar-fora');
  END IF;
END
$$;

DROP TRIGGER IF EXISTS zz_anonimizada_apaga_fora ON public.lgpd_pedidos_titular;
DROP TRIGGER IF EXISTS zz_conta_excluida_apaga_fora ON public.stripe_subscriptions;
DROP TRIGGER IF EXISTS corte_assume_os_eventos ON private.brizu_google_a_encerrar;
DROP TRIGGER IF EXISTS limpeza_solta_os_eventos ON private.brizu_google_a_encerrar;
DROP FUNCTION IF EXISTS private.brizu_anonimizada_apaga_fora();
DROP FUNCTION IF EXISTS private.brizu_conta_excluida_apaga_fora();
DROP FUNCTION IF EXISTS private.brizu_corte_assume_os_eventos();
DROP FUNCTION IF EXISTS private.brizu_limpeza_solta_os_eventos();
DROP FUNCTION IF EXISTS public.brizu_cadastro_da_stripe_nao_gravado(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.brizu_reservar_apagar_fora(integer);
DROP FUNCTION IF EXISTS public.brizu_apagar_fora_em_uso(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_concluir_apagar_fora(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.brizu_situacao_apagar_fora();
DROP FUNCTION IF EXISTS public.brizu_falhas_apagar_fora();
DROP FUNCTION IF EXISTS public.brizu_agendar_apagar_fora();
DROP FUNCTION IF EXISTS public.brizu_contatos_do_encerramento_google(uuid, uuid, text[]);
DROP TABLE IF EXISTS private.brizu_fora_a_apagar;
DROP FUNCTION IF EXISTS private.brizu_conta_em_codigo(text);
DELETE FROM private.brizu_apagar_em_terceiros WHERE rotina IN ('cliente_na_stripe', 'cliente_no_google');
ALTER TABLE private.brizu_apagar_em_terceiros DROP CONSTRAINT brizu_apagar_em_terceiros_rotina_check;
ALTER TABLE private.brizu_apagar_em_terceiros ADD CONSTRAINT brizu_apagar_em_terceiros_rotina_check
  CHECK (rotina IN ('google_saida_da_equipe'));

-- as duas funções da 20261124003390, como eram
DROP FUNCTION IF EXISTS public.brizu_reservar_encerramento_google(integer);
CREATE FUNCTION public.brizu_reservar_encerramento_google(_limite integer DEFAULT 5)
RETURNS TABLE (id uuid, reserva uuid, professional_id uuid, calendar_id text, refresh_token_enc text,
               access_token_enc text, access_expira_em timestamptz, canal_id text, canal_recurso text,
               criado_em timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.brizu_apagar_em_terceiros r
                  WHERE r.rotina = 'google_saida_da_equipe' AND r.ligada) THEN
    RETURN;
  END IF;
  IF NOT private.brizu_apaga_contatos_do_google() THEN
    RAISE EXCEPTION 'falta_quem_apaga_os_contatos' USING ERRCODE = 'P0001';
  END IF;
  -- a MESMA conta Google voltou para a MESMA ficha (desativou por engano e reconectou): os eventos são dela de novo.
  -- Os contatos não: são de quando ela era a dona, e só saem quando alguém os apagar
  UPDATE private.brizu_google_a_encerrar e
     SET eventos_limpos_em = clock_timestamp(), reserva = NULL, reservado_ate = NULL
    FROM public.professional_calendar_tokens t
   WHERE t.professional_id = e.professional_id AND t.provider = 'google'
     AND e.conta <> '' AND lower(btrim(t.email)) = e.conta
     AND e.eventos_limpos_em IS NULL
     AND EXISTS (SELECT 1 FROM private.brizu_google_contatos_a_apagar c WHERE c.encerramento_id = e.id);
  DELETE FROM private.brizu_google_a_encerrar e
   USING public.professional_calendar_tokens t
   WHERE t.professional_id = e.professional_id AND t.provider = 'google'
     AND e.conta <> '' AND lower(btrim(t.email)) = e.conta
     AND NOT EXISTS (SELECT 1 FROM private.brizu_google_contatos_a_apagar c WHERE c.encerramento_id = e.id);
  RETURN QUERY
  WITH alvo AS (
    SELECT e.id
      FROM private.brizu_google_a_encerrar e
     WHERE e.eventos_limpos_em IS NULL
       AND e.sem_acesso_em IS NULL
       AND e.proxima_em <= clock_timestamp()
       AND (e.reservado_ate IS NULL OR e.reservado_ate < clock_timestamp())
       -- um envio que já tinha começado termina antes (depois de 600 s é processo que caiu)
       AND NOT EXISTS (SELECT 1 FROM public.google_envios_em_voo v
                        WHERE v.professional_id = e.professional_id AND v.iniciado_em <= e.criado_em
                          AND v.iniciado_em > clock_timestamp() - interval '600 seconds')
     ORDER BY e.proxima_em, e.id
     LIMIT least(greatest(coalesce(_limite, 1), 1), 20)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE private.brizu_google_a_encerrar e
     SET reserva = gen_random_uuid(), reservado_ate = clock_timestamp() + interval '10 minutes'
    FROM alvo
   WHERE e.id = alvo.id
  RETURNING e.id, e.reserva, e.professional_id, e.calendar_id, e.refresh_token_enc, e.access_token_enc,
            e.access_expira_em, e.canal_id, e.canal_recurso, e.criado_em;
END
$$;

CREATE OR REPLACE FUNCTION public.brizu_situacao_encerramento_google()
RETURNS TABLE (ligada boolean, pendentes integer, presas integer, guardadas integer, sem_acesso integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce((SELECT r.ligada FROM private.brizu_apagar_em_terceiros r WHERE r.rotina = 'google_saida_da_equipe'), false),
         count(*) FILTER (WHERE e.eventos_limpos_em IS NULL AND e.sem_acesso_em IS NULL)::integer,
         count(*) FILTER (WHERE e.eventos_limpos_em IS NULL AND e.sem_acesso_em IS NULL AND e.tentativas >= 5)::integer,
         count(*) FILTER (WHERE e.eventos_limpos_em IS NOT NULL)::integer,
         count(*) FILTER (WHERE e.sem_acesso_em IS NOT NULL)::integer
    FROM private.brizu_google_a_encerrar e;
$$;

-- a reserva do contato, como na 20261124001980
CREATE OR REPLACE FUNCTION public.brizu_reservar_contato_google(
  p_client uuid,
  p_shop uuid,
  p_professional uuid,
  p_conta text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v public.client_google_contacts%ROWTYPE;
  v_conta text := coalesce(lower(btrim(p_conta)), '');
BEGIN
  -- O cliente precisa ser da loja informada (nunca cruza lojas).
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client AND shop_id = p_shop) THEN
    RETURN 'negado';
  END IF;
  -- O profissional também tem de ser desta loja: o vínculo nunca guarda o
  -- profissional de outra loja (nem um id inexistente).
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = p_professional AND shop_id = p_shop
  ) THEN
    RETURN 'negado';
  END IF;
  INSERT INTO public.client_google_contacts (client_id, shop_id, professional_id, conta_google)
  VALUES (p_client, p_shop, p_professional, v_conta)
  ON CONFLICT (client_id) DO NOTHING
  RETURNING * INTO v;
  IF FOUND THEN
    RETURN 'criar:' || v.reserva::text;
  END IF;

  SELECT * INTO v FROM public.client_google_contacts WHERE client_id = p_client FOR UPDATE;
  -- O vínculo sumiu no meio (cliente apagado em cascata): nada a reservar.
  IF NOT FOUND THEN
    RETURN 'negado';
  END IF;
  -- (vínculo antigo gravado com OUTRA loja também recomeça, na loja certa:
  -- nunca é reaproveitado como se fosse desta)
  IF v.professional_id IS DISTINCT FROM p_professional
     OR v.conta_google IS DISTINCT FROM v_conta
     OR v.shop_id IS DISTINCT FROM p_shop THEN
    -- O dono trocou de profissional ou de conta Google: recomeça na conta
    -- nova, procurando antes o contato pelo marcador (pode já existir lá).
    UPDATE public.client_google_contacts
       SET professional_id = p_professional, shop_id = p_shop, conta_google = v_conta,
           resource_name = NULL, etag = NULL, reservado_em = clock_timestamp(),
           synced_at = NULL, reserva = gen_random_uuid()
     WHERE client_id = p_client
    RETURNING * INTO v;
    RETURN 'reconciliar:' || v.reserva::text;
  END IF;
  IF v.resource_name IS NOT NULL THEN
    RETURN 'atualizar:' || v.reserva::text;
  END IF;
  IF v.reservado_em < clock_timestamp() - interval '60 seconds' THEN
    UPDATE public.client_google_contacts
       SET reservado_em = clock_timestamp(), reserva = gen_random_uuid()
     WHERE client_id = p_client
    RETURNING * INTO v;
    RETURN 'reconciliar:' || v.reserva::text;
  END IF;
  RETURN 'ocupado';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_reservar_encerramento_google(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_encerramento_google(integer) TO service_role;

COMMIT;
