-- R64-G, fatia 1: quem sai da equipe para de receber os clientes no Google.
--
-- A conexão do Google é da FICHA (professional_calendar_tokens.professional_id), e nem revogar o acesso, nem remover o
-- membro, nem desativar mexiam nela: quem saiu seguia recebendo na agenda pessoal o nome, o telefone e as observações de
-- cada cliente novo, inclusive os de quem assumisse a mesma ficha. Agora, na MESMA transação em que a conta deixa a ficha
-- (ou muda), a ficha é desativada ou é apagada:
--   * a conexão sai da ficha. Sem conexão nada novo é enviado, e quem assumir a ficha conecta a sua, sem herdar a antiga;
--   * caem os convites de conexão e a conexão que estiver no meio do caminho (o link valia até 24 h depois da saída);
--   * saem os bloqueios que vieram da agenda pessoal de quem saiu;
--   * a chave, cifrada, vai para uma fila que só o servidor lê, para a rotina tirar os dados de cliente dos eventos e
--     devolver o acesso ao Google. A referência dos contatos salvos vai junto.
-- O que NÃO corta: a ficha que nunca teve conta (conectou por convite) e ganha uma, e a ficha da dona desativada (ela
-- segue respondendo pelos clientes e recebendo os contatos).
--
-- A rotina que escreve no Google nasce DESLIGADA (private.brizu_apagar_em_terceiros): o corte vale já; mexer na agenda da
-- pessoa só depois do teste com uma conta de verdade.
-- Também aqui: a dona vê e desliga conexões de fichas sem acesso, e a própria pessoa sai da equipe.
-- Roteiro: item 1.120. Rollback: docs/deploy/rollback/20261124003390-desfaz-saida-da-equipe-corta-google.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. a chave geral das rotinas que apagam fora daqui ────────────────────────
CREATE TABLE private.brizu_apagar_em_terceiros (
  rotina text PRIMARY KEY CHECK (rotina IN ('google_saida_da_equipe')),
  ligada boolean NOT NULL DEFAULT false,
  mudou_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE private.brizu_apagar_em_terceiros IS
  'Rotinas que alteram ou apagam dados em serviços de fora. Nascem desligadas; ligar é decisão de quem opera (roteiro de deploy).';
INSERT INTO private.brizu_apagar_em_terceiros (rotina) VALUES ('google_saida_da_equipe');

-- A limpeza guarda a chave de quem tem contatos salvos até alguém apagá-los. Quem apaga é a função abaixo, da próxima
-- migração: sem ela, a chave ficaria guardada para sempre. Por isso a rotina se recusa a rodar e o pós-voo reprova.
CREATE FUNCTION private.brizu_apaga_contatos_do_google()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$ SELECT to_regprocedure('public.brizu_contatos_do_encerramento_google(uuid,uuid,text[])') IS NOT NULL $$;
REVOKE ALL ON FUNCTION private.brizu_apaga_contatos_do_google() FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. a fila ─────────────────────────────────────────────────────────────────
-- Sem chave estrangeira de propósito: a ficha ou o estabelecimento podem ser apagados antes da limpeza.
CREATE TABLE private.brizu_google_a_encerrar (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  professional_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  motivo text NOT NULL CHECK (motivo IN ('saiu', 'desativado', 'excluido', 'pedido')),
  conta text NOT NULL,
  calendar_id text NOT NULL,
  refresh_token_enc text,
  access_token_enc text,
  access_expira_em timestamptz,
  canal_id text,
  canal_recurso text,
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- a pessoa retirou o acesso antes da limpeza: a chave já não abre nada e saiu daqui, mas os eventos antigos seguem na
  -- agenda dela. A linha fica como registro do que falta resolver com a pessoa
  sem_acesso_em timestamptz,
  -- eventos já sem dado de cliente; a linha só continua para apagar os contatos com a mesma chave
  eventos_limpos_em timestamptz,
  tentativas integer NOT NULL DEFAULT 0,
  proxima_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  ultimo_erro text,
  reserva uuid,
  reservado_ate timestamptz
);
CREATE INDEX brizu_google_a_encerrar_fila_idx
  ON private.brizu_google_a_encerrar (proxima_em) WHERE eventos_limpos_em IS NULL AND sem_acesso_em IS NULL;
COMMENT ON TABLE private.brizu_google_a_encerrar IS
  'Conexões do Google retiradas de fichas (saída da equipe). Guarda a chave cifrada só até a limpeza dos eventos e a revogação.';

-- Os eventos que o banco conhece. Os criados antes desta versão não têm a marca da ficha, e só por aqui são achados.
CREATE TABLE private.brizu_google_eventos_a_limpar (
  encerramento_id uuid NOT NULL REFERENCES private.brizu_google_a_encerrar (id) ON DELETE CASCADE,
  event_id text NOT NULL,
  PRIMARY KEY (encerramento_id, event_id)
);

CREATE TABLE private.brizu_google_contatos_a_apagar (
  encerramento_id uuid NOT NULL REFERENCES private.brizu_google_a_encerrar (id) ON DELETE CASCADE,
  resource_name text NOT NULL,
  PRIMARY KEY (encerramento_id, resource_name)
);
COMMENT ON TABLE private.brizu_google_contatos_a_apagar IS
  'Contatos de clientes que o Brizu criou na conta Google retirada. Enquanto houver algum, a chave não é revogada.';

REVOKE ALL ON private.brizu_apagar_em_terceiros, private.brizu_google_a_encerrar, private.brizu_google_eventos_a_limpar,
  private.brizu_google_contatos_a_apagar
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 3. o corte ────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_cortar_google(_professional_id uuid, _shop_id uuid, _motivo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_conexao public.professional_calendar_tokens%ROWTYPE;
  v_id uuid;
BEGIN
  -- a tentativa primeiro: se o retorno do Google está gravando agora, ele já a consumiu e este DELETE espera ele
  -- confirmar; o SELECT abaixo, instrução nova, enxerga a conexão que ele gravou. Ao contrário, ele não acha mais a
  -- tentativa e desiste.
  DELETE FROM public.google_oauth_tentativas WHERE professional_id = _professional_id;
  UPDATE public.google_connect_invites SET status = 'REVOKED'
   WHERE professional_id = _professional_id AND status = 'PENDING';

  SELECT * INTO v_conexao
    FROM public.professional_calendar_tokens
   WHERE professional_id = _professional_id AND provider = 'google'
     FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_conexao.refresh_token_enc IS NOT NULL OR v_conexao.access_token_enc IS NOT NULL THEN
    INSERT INTO private.brizu_google_a_encerrar
      (professional_id, shop_id, motivo, conta, calendar_id, refresh_token_enc, access_token_enc, access_expira_em,
       canal_id, canal_recurso)
    VALUES
      (_professional_id, _shop_id, _motivo, lower(btrim(coalesce(v_conexao.email, ''))),
       coalesce(v_conexao.calendar_id, 'primary'), v_conexao.refresh_token_enc, v_conexao.access_token_enc,
       v_conexao.expires_at, v_conexao.gcal_channel_id, v_conexao.gcal_resource_id)
    RETURNING id INTO v_id;
    INSERT INTO private.brizu_google_eventos_a_limpar (encerramento_id, event_id)
    SELECT DISTINCT v_id, a.google_event_id
      FROM public.appointments a
     WHERE a.professional_id = _professional_id AND a.google_event_id IS NOT NULL;
    INSERT INTO private.brizu_google_contatos_a_apagar (encerramento_id, resource_name)
    SELECT DISTINCT v_id, c.resource_name
      FROM public.client_google_contacts c
     WHERE c.professional_id = _professional_id
       AND c.resource_name IS NOT NULL
       AND lower(btrim(c.conta_google)) = lower(btrim(coalesce(v_conexao.email, '')));
  END IF;

  -- apaga a conexão e os períodos ocupados que vieram dela
  PERFORM public.brizu_desconectar_google(_professional_id, v_conexao.refresh_token_enc, v_conexao.email);
  RETURN true;
END
$$;

CREATE FUNCTION private.brizu_saida_corta_google() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.brizu_cortar_google(OLD.id, OLD.shop_id, 'excluido');
    RETURN OLD;
  END IF;
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    PERFORM private.brizu_cortar_google(NEW.id, NEW.shop_id, 'saiu');
  ELSIF OLD.active AND NOT NEW.active
        AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id AND s.owner_id = NEW.user_id) THEN
    PERFORM private.brizu_cortar_google(NEW.id, NEW.shop_id, 'desativado');
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER zz_saida_corta_google
  AFTER UPDATE OF user_id, active ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_saida_corta_google();
-- BEFORE: depois de apagar, a conexão já teria ido junto em cascata, sem passar pela fila
CREATE TRIGGER zz_exclusao_corta_google
  BEFORE DELETE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_saida_corta_google();

-- ── 4. o que a dona e a própria pessoa podem fazer ────────────────────────────
-- Quem saiu antes desta regra não se distingue de quem conectou sem nunca ter tido acesso: a dona decide, caso a caso.
CREATE FUNCTION public.brizu_google_sem_acesso(_shop_id uuid)
RETURNS TABLE (professional_id uuid, nome text, ativo boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT p.id, p.name, p.active
      FROM public.professionals p
      JOIN public.professional_calendar_tokens t ON t.professional_id = p.id AND t.provider = 'google'
     WHERE p.shop_id = _shop_id AND p.user_id IS NULL
     ORDER BY p.name, p.id;
END
$$;

CREATE FUNCTION public.brizu_desligar_google_sem_acesso(_shop_id uuid, _professional_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- só ficha sem conta, deste estabelecimento: quem tem acesso desliga pela própria tela do Google
  PERFORM 1 FROM public.professionals p
    WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.user_id IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM private.brizu_cortar_google(_professional_id, _shop_id, 'pedido');
END
$$;

CREATE FUNCTION public.brizu_sair_da_equipe(_shop_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
BEGIN
  IF v_conta IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- os gatilhos de shop_members soltam a ficha, os aparelhos e o papel; o da ficha corta o Google
  DELETE FROM public.shop_members m WHERE m.shop_id = _shop_id AND m.user_id = v_conta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- conferido depois da barreira do DELETE: uma troca de dona em curso já terminou. O erro desfaz a saída
  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = v_conta) THEN
    RAISE EXCEPTION 'DONA_NAO_SAI' USING ERRCODE = 'P0001';
  END IF;
END
$$;

-- ── 5. a fila, para o servidor ────────────────────────────────────────────────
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

-- Lê um lote dos eventos conhecidos, dando baixa no lote anterior (_feitos). Só com a reserva na mão.
CREATE FUNCTION public.brizu_eventos_do_encerramento_google(_id uuid, _reserva uuid, _feitos text[] DEFAULT '{}')
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM 1 FROM private.brizu_google_a_encerrar e WHERE e.id = _id AND e.reserva = _reserva FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserva_perdida' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM private.brizu_google_eventos_a_limpar v WHERE v.encerramento_id = _id AND v.event_id = ANY (_feitos);
  RETURN QUERY
    SELECT v.event_id FROM private.brizu_google_eventos_a_limpar v
     WHERE v.encerramento_id = _id ORDER BY v.event_id LIMIT 50;
END
$$;

-- O que fazer com a chave depois de limpar os eventos. Revogar no Google derruba TODAS as conexões da mesma conta: se ela
-- está ligada a outra ficha (a pessoa trabalha em dois lugares), só a nossa cópia é apagada.
CREATE FUNCTION public.brizu_destino_da_chave_google(_id uuid, _reserva uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM private.brizu_google_contatos_a_apagar c WHERE c.encerramento_id = e.id)
             THEN 'guardar'
           WHEN e.conta = ''
             OR EXISTS (SELECT 1 FROM public.professional_calendar_tokens t WHERE lower(btrim(t.email)) = e.conta)
             OR EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar o
                         WHERE o.id <> e.id AND o.conta = e.conta AND o.sem_acesso_em IS NULL)
             THEN 'descartar'
           ELSE 'revogar'
         END
    FROM private.brizu_google_a_encerrar e
   WHERE e.id = _id AND e.reserva = _reserva;
$$;

-- _resultado: 'encerrado' (sai da fila), 'guardar' (falta apagar contatos), 'sem_acesso' (a pessoa retirou o acesso: fica o
-- registro, sem a chave) ou 'repetir' (com o motivo).
CREATE FUNCTION public.brizu_concluir_encerramento_google(_id uuid, _reserva uuid, _resultado text, _erro text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _resultado = 'encerrado' THEN
    DELETE FROM private.brizu_google_a_encerrar e WHERE e.id = _id AND e.reserva = _reserva;
  ELSIF _resultado = 'guardar' THEN
    UPDATE private.brizu_google_a_encerrar e
       SET eventos_limpos_em = clock_timestamp(), reserva = NULL, reservado_ate = NULL, ultimo_erro = NULL
     WHERE e.id = _id AND e.reserva = _reserva;
  ELSIF _resultado = 'sem_acesso' THEN
    UPDATE private.brizu_google_a_encerrar e
       SET sem_acesso_em = clock_timestamp(), refresh_token_enc = NULL, access_token_enc = NULL, reserva = NULL,
           reservado_ate = NULL, ultimo_erro = NULL
     WHERE e.id = _id AND e.reserva = _reserva;
  ELSIF _resultado = 'repetir' THEN
    -- 10 min, 20, 40... até um dia
    UPDATE private.brizu_google_a_encerrar e
       SET tentativas = e.tentativas + 1, reserva = NULL, reservado_ate = NULL, ultimo_erro = left(_erro, 80),
           proxima_em = clock_timestamp()
             + least(interval '10 minutes' * power(2, least(e.tentativas, 8)), interval '1 day')
     WHERE e.id = _id AND e.reserva = _reserva;
  ELSE
    RAISE EXCEPTION 'resultado_invalido' USING ERRCODE = '22023';
  END IF;
  RETURN FOUND;
END
$$;

-- Para o alerta da rotina: quantas esperam, quantas não saem depois de cinco tentativas, quantas guardam a chave até os
-- contatos serem apagados e quantas ficaram com dados na agenda porque a pessoa retirou o acesso antes.
CREATE FUNCTION public.brizu_situacao_encerramento_google()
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

-- ── 6. a rotina ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_agendar_encerramento_google()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE WARNING 'brizu_agendar_encerramento_google: pg_cron, pg_net ou Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name IN ('CRON_SECRET', 'BARBER_HOOK_BASE_URL')) <> 2 THEN
    RAISE WARNING 'brizu_agendar_encerramento_google: segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-encerrar-google') THEN
    PERFORM cron.unschedule('brizu-encerrar-google');
  END IF;
  PERFORM cron.schedule(
    'brizu-encerrar-google',
    '*/10 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/google-encerrar',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 300000
      );
    $job$
  );
  RETURN true;
END;
$fn$;

-- ── 7. permissões ─────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION private.brizu_cortar_google(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_saida_corta_google() FROM PUBLIC, anon, authenticated, service_role;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_google_sem_acesso(uuid)',
    'public.brizu_desligar_google_sem_acesso(uuid, uuid)',
    'public.brizu_sair_da_equipe(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_reservar_encerramento_google(integer)',
    'public.brizu_eventos_do_encerramento_google(uuid, uuid, text[])',
    'public.brizu_destino_da_chave_google(uuid, uuid)',
    'public.brizu_concluir_encerramento_google(uuid, uuid, text, text)',
    'public.brizu_situacao_encerramento_google()',
    'public.brizu_agendar_encerramento_google()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$$;

SELECT public.brizu_agendar_encerramento_google();

COMMIT;
