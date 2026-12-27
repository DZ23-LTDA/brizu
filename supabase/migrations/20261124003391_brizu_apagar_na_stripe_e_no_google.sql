-- R64-G, fatia 2: o que foi apagado aqui sai também da Stripe e do Google.
--
-- A anonimização limpava a ficha e perdia a referência: o cadastro com o cartão seguia na Stripe, o contato no Google da
-- dona e o nome nos eventos da agenda, sem ninguém aqui saber apagá-los. Agora a referência vai para uma fila, na MESMA
-- transação e antes de a ficha ser limpa. A fila guarda só ids: nem nome, nem telefone, nem e-mail.
--   * ficha anonimizada: cadastro na Stripe, contato no Google e eventos que ainda mostram o nome;
--   * conta excluída: o cadastro de quem pagava a assinatura do Brizu;
--   * cadastro criado na Stripe que não chegou a ser gravado na ficha;
--   * saída da equipe ou troca de dona (20261124003390): a rotina de lá passa a apagar também os contatos, e então devolve a chave.
-- Apagar em serviço de fora não tem volta. As duas rotinas nascem DESLIGADAS (private.brizu_apagar_em_terceiros), e só sai da
-- fila o que o serviço de fora confirmou.
-- Roteiro: item 1.121. Rollback: docs/deploy/rollback/20261124003391-desfaz-apagar-na-stripe-e-no-google.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- A seção 5 recria brizu_reservar_contato_google a partir da 20261124001980. Se outra migração a mudou, recriar desfaria a mudança
-- em silêncio: para aqui, antes de tocar em qualquer coisa.
DO $$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.brizu_reservar_contato_google(uuid, uuid, uuid, text)'))
     IS DISTINCT FROM '06510715924d542dccf130a9151e6635' THEN
    RAISE EXCEPTION 'brizu_reservar_contato_google não é a da 20261124001980: junte as duas versões antes de aplicar a 20261124003391';
  END IF;
END
$$;

-- ── 1. as chaves gerais ───────────────────────────────────────────────────────
ALTER TABLE private.brizu_apagar_em_terceiros DROP CONSTRAINT brizu_apagar_em_terceiros_rotina_check;
ALTER TABLE private.brizu_apagar_em_terceiros ADD CONSTRAINT brizu_apagar_em_terceiros_rotina_check
  CHECK (rotina IN ('google_saida_da_equipe', 'cliente_na_stripe', 'cliente_no_google'));
INSERT INTO private.brizu_apagar_em_terceiros (rotina) VALUES ('cliente_na_stripe'), ('cliente_no_google');

-- ── 2. a fila ─────────────────────────────────────────────────────────────────
-- Sem chave estrangeira de propósito: a ficha, a conta ou o estabelecimento podem sumir antes.
CREATE TABLE private.brizu_fora_a_apagar (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL CHECK (tipo IN ('stripe_ficha', 'stripe_conta', 'google_contato', 'google_evento')),
  motivo text NOT NULL CHECK (motivo IN ('anonimizada', 'conta_excluida', 'nao_gravado', 'saida_da_equipe')),
  -- cus_..., people/c... ou o id do atendimento. Nula só no contato que ainda estava sendo criado: é achado pela marca
  referencia text,
  shop_id uuid,
  client_id uuid,
  professional_id uuid,
  -- a conta Google onde o contato está, em código (brizu_conta_em_codigo): a linha pode ficar aqui por muito tempo
  conta text,
  -- só na assinatura: o ambiente da Stripe em que ela nasceu
  ambiente text CHECK (ambiente IN ('live', 'sandbox')),
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- uma hora: um envio ou uma cobrança que já tinha começado termina antes, e não regrava o que foi apagado
  proxima_em timestamptz NOT NULL DEFAULT clock_timestamp() + interval '1 hour',
  tentativas integer NOT NULL DEFAULT 0,
  ultimo_erro text,
  -- há cobrança, estorno ou contestação em andamento, ou outra pessoa usa o mesmo cadastro
  esperando_desde timestamptz,
  -- a conexão com o Google não existe mais: só a dona daquela conta apaga
  sem_acesso_em timestamptz,
  reserva uuid,
  reservado_ate timestamptz,
  CHECK (referencia IS NOT NULL OR tipo = 'google_contato')
);
CREATE UNIQUE INDEX brizu_fora_a_apagar_uma_vez_idx ON private.brizu_fora_a_apagar
  (tipo, coalesce(referencia, ''), coalesce(conta, ''), coalesce(client_id::text, ''));
CREATE INDEX brizu_fora_a_apagar_fila_idx ON private.brizu_fora_a_apagar (proxima_em) WHERE sem_acesso_em IS NULL;
CREATE INDEX brizu_fora_a_apagar_ficha_idx ON private.brizu_fora_a_apagar (professional_id) WHERE professional_id IS NOT NULL;
COMMENT ON TABLE private.brizu_fora_a_apagar IS
  'O que falta apagar na Stripe e no Google depois de apagado aqui. Só ids. A linha sai quando o serviço de fora confirma.';
REVOKE ALL ON private.brizu_fora_a_apagar FROM PUBLIC, anon, authenticated, service_role;

-- O e-mail da conta Google vira um código, para saber se é a mesma conta. Não é anônimo: quem já tem o e-mail o reconhece.
CREATE FUNCTION private.brizu_conta_em_codigo(_email text) RETURNS text
LANGUAGE sql
IMMUTABLE STRICT
SET search_path TO ''
AS $$
  SELECT encode(sha256(convert_to(lower(btrim(_email)), 'UTF8')), 'hex');
$$;

-- ── 3. quem põe na fila ───────────────────────────────────────────────────────
-- lgpd_anonimizar_ficha fecha o pedido ANTES de limpar a ficha: aqui as referências ainda existem.
CREATE FUNCTION private.brizu_anonimizada_apaga_fora() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, client_id)
  SELECT 'stripe_ficha', 'anonimizada', c.stripe_customer_id, c.shop_id, c.id
    FROM public.clients c
   WHERE c.id = NEW.client_id AND c.stripe_customer_id <> ''
  -- já estava na fila como não gravado, com a espera longa: agora é pedido da pessoa
  ON CONFLICT (tipo, coalesce(referencia, ''), coalesce(conta, ''), coalesce(client_id::text, ''))
  DO UPDATE SET motivo = excluded.motivo, proxima_em = excluded.proxima_em;
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, client_id, professional_id, conta)
  SELECT 'google_contato', 'anonimizada', g.resource_name, g.shop_id, g.client_id, g.professional_id,
         private.brizu_conta_em_codigo(g.conta_google)
    FROM public.client_google_contacts g
   WHERE g.client_id = NEW.client_id
  ON CONFLICT DO NOTHING;
  -- sem conexão, ninguém aqui alcança o evento: fica o registro. Conexão retirada tem a própria limpeza (20261124003390)
  INSERT INTO private.brizu_fora_a_apagar
    (tipo, motivo, referencia, shop_id, client_id, professional_id, conta, sem_acesso_em)
  SELECT 'google_evento', 'anonimizada', a.id::text, a.shop_id, a.client_id, a.professional_id,
         private.brizu_conta_em_codigo(t.email), CASE WHEN t.professional_id IS NULL THEN clock_timestamp() END
    FROM public.appointments a
    LEFT JOIN public.professional_calendar_tokens t ON t.professional_id = a.professional_id AND t.provider = 'google'
   WHERE a.client_id = NEW.client_id AND a.google_event_id IS NOT NULL
     AND (t.professional_id IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e WHERE e.professional_id = a.professional_id))
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
CREATE TRIGGER zz_anonimizada_apaga_fora
  AFTER UPDATE OF status ON public.lgpd_pedidos_titular
  FOR EACH ROW WHEN (NEW.status = 'anonimizado' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.brizu_anonimizada_apaga_fora();

-- A conta apagada leva as assinaturas em cascata, e com elas o id do cadastro. Assinatura apagada com a conta ainda de pé
-- (o estabelecimento saiu) não entra.
CREATE FUNCTION private.brizu_conta_excluida_apaga_fora() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF OLD.stripe_customer_id <> '' AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
    INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, ambiente)
    VALUES ('stripe_conta', 'conta_excluida', OLD.stripe_customer_id, OLD.shop_id,
            CASE WHEN OLD.environment = 'live' THEN 'live' ELSE 'sandbox' END)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER zz_conta_excluida_apaga_fora
  AFTER DELETE ON public.stripe_subscriptions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_conta_excluida_apaga_fora();

-- O cadastro nasceu na Stripe e a gravação dele na ficha falhou, ou foi recusada porque ela acabava de ser anonimizada: a
-- referência só existe na mão de quem o criou. A espera de 25 h é a da chave de idempotência da Stripe (24 h): antes disso, uma
-- nova tentativa recebe este mesmo cadastro. Se ele foi gravado nesse meio-tempo, brizu_reservar_apagar_fora tira a linha.
CREATE FUNCTION public.brizu_cadastro_da_stripe_nao_gravado(_client_id uuid, _shop_id uuid, _customer text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, client_id, proxima_em)
  VALUES ('stripe_ficha', 'nao_gravado', _customer, _shop_id, _client_id, clock_timestamp() + interval '25 hours')
  ON CONFLICT DO NOTHING;
$$;

-- A conexão retirada leva os eventos daquela conta para a limpeza dela, com a chave que ainda abre a agenda.
CREATE FUNCTION private.brizu_corte_assume_os_eventos() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM private.brizu_fora_a_apagar f
   WHERE f.tipo = 'google_evento' AND f.professional_id = NEW.professional_id
     AND (f.conta = private.brizu_conta_em_codigo(NEW.conta) OR (f.conta IS NULL AND f.sem_acesso_em IS NULL));
  RETURN NULL;
END
$$;
CREATE TRIGGER corte_assume_os_eventos
  AFTER INSERT ON private.brizu_google_a_encerrar
  FOR EACH ROW EXECUTE FUNCTION private.brizu_corte_assume_os_eventos();

-- Limpeza terminada: os eventos já não têm nome, ou já não existem. Sem soltar o vínculo, uma anonimização futura os
-- registraria como se ainda mostrassem o cliente. Se a conta voltou, a linha saiu antes da limpeza e o vínculo segue valendo;
-- mas o evento de quem já foi anonimizado, e que faltava limpar, vai para a fila geral: com a conexão nova, ou só como
-- registro se ela também já não existe. BEFORE: depois, os eventos que faltavam já teriam saído em cascata.
CREATE FUNCTION private.brizu_limpeza_solta_os_eventos() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO private.brizu_fora_a_apagar
    (tipo, motivo, referencia, shop_id, client_id, professional_id, conta, sem_acesso_em)
  SELECT 'google_evento', 'anonimizada', a.id::text, a.shop_id, a.client_id, a.professional_id,
         private.brizu_conta_em_codigo(nullif(OLD.conta, '')), CASE WHEN t.email IS NULL THEN clock_timestamp() END
    FROM private.brizu_google_eventos_a_limpar v
    JOIN public.appointments a ON a.google_event_id = v.event_id AND a.professional_id = OLD.professional_id
    LEFT JOIN public.professional_calendar_tokens t ON t.professional_id = a.professional_id AND t.provider = 'google'
     AND lower(btrim(t.email)) = nullif(OLD.conta, '')
   WHERE v.encerramento_id = OLD.id
     AND EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular p WHERE p.client_id = a.client_id AND p.status = 'anonimizado')
  ON CONFLICT DO NOTHING;
  UPDATE public.appointments a SET google_event_id = NULL
   WHERE a.professional_id = OLD.professional_id AND a.google_event_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM private.brizu_google_eventos_a_limpar v
                      WHERE v.encerramento_id = OLD.id AND v.event_id = a.google_event_id)
     AND NOT EXISTS (SELECT 1 FROM public.professional_calendar_tokens t
                      WHERE t.professional_id = OLD.professional_id AND t.provider = 'google');
  RETURN OLD;
END
$$;
CREATE TRIGGER limpeza_solta_os_eventos
  BEFORE DELETE ON private.brizu_google_a_encerrar
  FOR EACH ROW EXECUTE FUNCTION private.brizu_limpeza_solta_os_eventos();

-- ── 4. a fila, para o servidor ────────────────────────────────────────────────
CREATE FUNCTION public.brizu_reservar_apagar_fora(_limite integer DEFAULT 20)
RETURNS TABLE (id uuid, reserva uuid, tipo text, referencia text, shop_id uuid, client_id uuid, professional_id uuid,
               conta text, ambiente text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_stripe constant boolean := EXISTS (SELECT 1 FROM private.brizu_apagar_em_terceiros r
                                        WHERE r.rotina = 'cliente_na_stripe' AND r.ligada);
  v_google constant boolean := EXISTS (SELECT 1 FROM private.brizu_apagar_em_terceiros r
                                        WHERE r.rotina = 'cliente_no_google' AND r.ligada);
BEGIN
  IF v_google THEN
    -- a mesma conta foi conectada de novo: agora dá para apagar
    UPDATE private.brizu_fora_a_apagar f
       SET sem_acesso_em = NULL, proxima_em = clock_timestamp()
      FROM public.professional_calendar_tokens t
     WHERE f.sem_acesso_em IS NOT NULL AND t.professional_id = f.professional_id AND t.provider = 'google'
       AND t.state = 'CONNECTED' AND private.brizu_conta_em_codigo(t.email) = f.conta;
  END IF;
  -- a nova tentativa gravou o cadastro na ficha: é dela, não falta apagar
  DELETE FROM private.brizu_fora_a_apagar f
   USING public.clients c
   WHERE f.motivo = 'nao_gravado' AND c.id = f.client_id AND c.stripe_customer_id = f.referencia;
  RETURN QUERY
  WITH alvo AS (
    SELECT f.id
      FROM private.brizu_fora_a_apagar f
     WHERE f.sem_acesso_em IS NULL
       AND f.proxima_em <= clock_timestamp()
       AND (f.reservado_ate IS NULL OR f.reservado_ate < clock_timestamp())
       AND ((v_stripe AND f.tipo LIKE 'stripe%') OR (v_google AND f.tipo LIKE 'google%'))
       -- a conexão desta conta está sendo encerrada: a rotina de lá tem a chave e leva este contato junto
       AND NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e
                        WHERE f.tipo = 'google_contato' AND e.professional_id = f.professional_id
                          AND private.brizu_conta_em_codigo(e.conta) = f.conta AND e.sem_acesso_em IS NULL)
     ORDER BY f.proxima_em, f.id
     LIMIT least(greatest(coalesce(_limite, 1), 1), 100)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE private.brizu_fora_a_apagar f
     SET reserva = gen_random_uuid(), reservado_ate = clock_timestamp() + interval '10 minutes'
    FROM alvo
   WHERE f.id = alvo.id
  RETURNING f.id, f.reserva, f.tipo, f.referencia, f.shop_id, f.client_id, f.professional_id, f.conta, f.ambiente;
END
$$;

-- Conferido logo antes de apagar: outra ficha ou outra conta ainda usa este cadastro da Stripe?
CREATE FUNCTION public.brizu_apagar_fora_em_uso(_id uuid, _reserva uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_linha private.brizu_fora_a_apagar%ROWTYPE;
BEGIN
  SELECT * INTO v_linha FROM private.brizu_fora_a_apagar f WHERE f.id = _id AND f.reserva = _reserva;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserva_perdida' USING ERRCODE = 'P0001';
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.clients c WHERE c.stripe_customer_id = v_linha.referencia)
      OR EXISTS (SELECT 1 FROM public.stripe_subscriptions a WHERE a.stripe_customer_id = v_linha.referencia);
END
$$;

-- _resultado: 'feito' (o serviço de fora confirmou: sai da fila), 'esperar' (confere de novo amanhã), 'sem_acesso' (fica o
-- registro) ou 'repetir' (com o motivo).
CREATE FUNCTION public.brizu_concluir_apagar_fora(_id uuid, _reserva uuid, _resultado text, _motivo text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_linha private.brizu_fora_a_apagar%ROWTYPE;
BEGIN
  SELECT * INTO v_linha FROM private.brizu_fora_a_apagar f WHERE f.id = _id AND f.reserva = _reserva FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF _resultado = 'feito' THEN
    -- o vínculo antigo sai junto, se ainda for este: a próxima sincronização não procura um contato apagado
    DELETE FROM public.client_google_contacts g
     WHERE v_linha.tipo = 'google_contato' AND g.client_id = v_linha.client_id
       AND g.professional_id = v_linha.professional_id AND private.brizu_conta_em_codigo(g.conta_google) = v_linha.conta
       AND g.resource_name IS NOT DISTINCT FROM v_linha.referencia;
    DELETE FROM private.brizu_fora_a_apagar f WHERE f.id = _id;
  ELSIF _resultado = 'esperar' THEN
    UPDATE private.brizu_fora_a_apagar f
       SET esperando_desde = coalesce(f.esperando_desde, clock_timestamp()), tentativas = 0, ultimo_erro = left(_motivo, 80),
           proxima_em = clock_timestamp() + interval '1 day', reserva = NULL, reservado_ate = NULL
     WHERE f.id = _id;
  ELSIF _resultado = 'sem_acesso' THEN
    UPDATE private.brizu_fora_a_apagar f
       SET sem_acesso_em = clock_timestamp(), esperando_desde = NULL, ultimo_erro = left(_motivo, 80), reserva = NULL,
           reservado_ate = NULL
     WHERE f.id = _id;
  ELSIF _resultado = 'repetir' THEN
    -- 10 min, 20, 40... até um dia
    UPDATE private.brizu_fora_a_apagar f
       SET tentativas = f.tentativas + 1, esperando_desde = NULL, ultimo_erro = left(_motivo, 80), reserva = NULL,
           reservado_ate = NULL,
           proxima_em = clock_timestamp()
             + least(interval '10 minutes' * power(2, least(f.tentativas, 8)), interval '1 day')
     WHERE f.id = _id;
  ELSE
    RAISE EXCEPTION 'resultado_invalido' USING ERRCODE = '22023';
  END IF;
  RETURN true;
END
$$;

-- Para a tela da plataforma e o alerta da rotina. Só contagens.
CREATE FUNCTION public.brizu_situacao_apagar_fora()
RETURNS TABLE (stripe_ligada boolean, google_ligada boolean, na_fila integer, esperando integer, com_falha integer,
               sem_acesso integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce((SELECT r.ligada FROM private.brizu_apagar_em_terceiros r WHERE r.rotina = 'cliente_na_stripe'), false),
         coalesce((SELECT r.ligada FROM private.brizu_apagar_em_terceiros r WHERE r.rotina = 'cliente_no_google'), false),
         count(*) FILTER (WHERE f.sem_acesso_em IS NULL AND f.esperando_desde IS NULL AND f.tentativas < 5)::integer,
         count(*) FILTER (WHERE f.sem_acesso_em IS NULL AND f.esperando_desde IS NOT NULL)::integer,
         count(*) FILTER (WHERE f.sem_acesso_em IS NULL AND f.esperando_desde IS NULL AND f.tentativas >= 5)::integer,
         count(*) FILTER (WHERE f.sem_acesso_em IS NOT NULL)::integer
    FROM private.brizu_fora_a_apagar f;
$$;

-- Os casos que falham, dos mais antigos aos mais novos, para a plataforma saber onde olhar. Nada de quem foi apagado: só o id do
-- cadastro na Stripe e o estabelecimento a procurar, e nem ele na conta excluída, porque o nome pode ser o da própria pessoa.
CREATE FUNCTION public.brizu_falhas_apagar_fora()
RETURNS TABLE (tipo text, cadastro text, ambiente text, estabelecimento text, motivo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT x.tipo, x.cadastro, x.ambiente, s.name, x.motivo
    FROM (SELECT f.tipo, CASE WHEN f.tipo LIKE 'stripe%' THEN f.referencia END AS cadastro, f.ambiente,
                 CASE WHEN f.motivo <> 'conta_excluida' THEN f.shop_id END AS shop_id, f.ultimo_erro AS motivo, f.criado_em
            FROM private.brizu_fora_a_apagar f
           WHERE f.sem_acesso_em IS NULL AND f.esperando_desde IS NULL AND f.tentativas >= 5
          UNION ALL
          SELECT 'google_equipe', NULL, NULL, e.shop_id, e.ultimo_erro, e.criado_em
            FROM private.brizu_google_a_encerrar e
           WHERE e.sem_acesso_em IS NULL AND e.tentativas >= 5) x
    LEFT JOIN public.shops s ON s.id = x.shop_id
   ORDER BY x.criado_em
   LIMIT 50;
$$;

-- ── 5. os contatos de quem saiu da equipe ─────────────────────────────────────
-- Lê um lote, dando baixa no anterior (_feitos). Existir esta função é o que libera a rotina da 20261124003390.
CREATE FUNCTION public.brizu_contatos_do_encerramento_google(_id uuid, _reserva uuid, _feitos text[] DEFAULT '{}')
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_conexao private.brizu_google_a_encerrar%ROWTYPE;
BEGIN
  SELECT * INTO v_conexao FROM private.brizu_google_a_encerrar e WHERE e.id = _id AND e.reserva = _reserva FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserva_perdida' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM private.brizu_google_contatos_a_apagar c
   WHERE c.encerramento_id = _id AND c.resource_name = ANY (_feitos);
  DELETE FROM public.client_google_contacts g
   WHERE g.professional_id = v_conexao.professional_id AND lower(btrim(g.conta_google)) = v_conexao.conta
     AND g.resource_name = ANY (_feitos);
  -- os que esperavam na fila geral por esta mesma conta: só esta chave ainda abre
  WITH meus AS (
    DELETE FROM private.brizu_fora_a_apagar f
     WHERE f.tipo = 'google_contato' AND f.referencia IS NOT NULL
       AND f.professional_id = v_conexao.professional_id AND f.conta = private.brizu_conta_em_codigo(v_conexao.conta)
    RETURNING f.referencia
  )
  INSERT INTO private.brizu_google_contatos_a_apagar (encerramento_id, resource_name)
  SELECT _id, m.referencia FROM meus m WHERE m.referencia <> ALL (_feitos)
  ON CONFLICT DO NOTHING;
  RETURN QUERY
    SELECT c.resource_name FROM private.brizu_google_contatos_a_apagar c
     WHERE c.encerramento_id = _id ORDER BY c.resource_name LIMIT 50;
END
$$;

-- A mesma reserva da 20261124003390, com três diferenças: entram também as conexões que só esperam os contatos
-- (so_contatos); quem reconectou a mesma conta E é a dona fica com os contatos dela; e, se não é a dona e a chave antiga já
-- não abre, os contatos vão para a fila geral, que usa a conexão nova.
DROP FUNCTION public.brizu_reservar_encerramento_google(integer);
CREATE FUNCTION public.brizu_reservar_encerramento_google(_limite integer DEFAULT 5)
RETURNS TABLE (id uuid, reserva uuid, professional_id uuid, calendar_id text, refresh_token_enc text,
               access_token_enc text, access_expira_em timestamptz, canal_id text, canal_recurso text,
               criado_em timestamptz, so_contatos boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.brizu_apagar_em_terceiros r
                  WHERE r.rotina = 'google_saida_da_equipe' AND r.ligada) THEN
    RETURN;
  END IF;
  IF NOT private.brizu_apaga_contatos_do_google() THEN
    RAISE EXCEPTION 'falta_quem_apaga_os_contatos' USING ERRCODE = 'P0001';
  END IF;
  -- a MESMA conta Google voltou para a MESMA ficha (desativou por engano e reconectou): os eventos são dela de novo.
  -- Os contatos, só se ela é a dona
  DELETE FROM private.brizu_google_contatos_a_apagar c
   USING private.brizu_google_a_encerrar e, public.professional_calendar_tokens t, public.professionals p, public.shops s
   WHERE c.encerramento_id = e.id AND t.professional_id = e.professional_id AND t.provider = 'google'
     AND e.conta <> '' AND lower(btrim(t.email)) = e.conta
     AND p.id = e.professional_id AND s.id = p.shop_id AND s.owner_id = p.user_id
     AND (e.reservado_ate IS NULL OR e.reservado_ate < clock_timestamp());
  WITH saem AS (
    DELETE FROM private.brizu_google_contatos_a_apagar c
     USING private.brizu_google_a_encerrar e, public.professional_calendar_tokens t
     WHERE c.encerramento_id = e.id AND e.sem_acesso_em IS NOT NULL
       AND t.professional_id = e.professional_id AND t.provider = 'google' AND t.state = 'CONNECTED'
       AND e.conta <> '' AND lower(btrim(t.email)) = e.conta
    RETURNING c.resource_name, e.professional_id, e.conta
  )
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, professional_id, conta)
  SELECT 'google_contato', 'saida_da_equipe', x.resource_name,
         (SELECT p.shop_id FROM public.professionals p WHERE p.id = x.professional_id),
         x.professional_id, private.brizu_conta_em_codigo(x.conta)
    FROM saem x
  ON CONFLICT DO NOTHING;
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
     WHERE e.sem_acesso_em IS NULL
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
            e.access_expira_em, e.canal_id, e.canal_recurso, e.criado_em, e.eventos_limpos_em IS NOT NULL;
END
$$;

-- A mesma da 20261124003390, contando como presa também a que não consegue apagar os contatos.
CREATE OR REPLACE FUNCTION public.brizu_situacao_encerramento_google()
RETURNS TABLE (ligada boolean, pendentes integer, presas integer, guardadas integer, sem_acesso integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce((SELECT r.ligada FROM private.brizu_apagar_em_terceiros r WHERE r.rotina = 'google_saida_da_equipe'), false),
         count(*) FILTER (WHERE e.sem_acesso_em IS NULL)::integer,
         count(*) FILTER (WHERE e.sem_acesso_em IS NULL AND e.tentativas >= 5)::integer,
         count(*) FILTER (WHERE e.sem_acesso_em IS NULL AND e.eventos_limpos_em IS NOT NULL)::integer,
         count(*) FILTER (WHERE e.sem_acesso_em IS NOT NULL)::integer
    FROM private.brizu_google_a_encerrar e;
$$;

-- A mesma da 20261124001980, recusando também a ficha arquivada (a anonimizada é arquivada).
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
  -- O cliente precisa ser da loja informada (nunca cruza lojas) e não estar arquivado. A trava espera uma anonimização em
  -- andamento: quem leu a ficha antes dela não cria o contato com o nome antigo depois.
  PERFORM 1 FROM public.clients c WHERE c.id = p_client AND c.shop_id = p_shop AND c.archived_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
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

-- ── 6. a rotina ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_agendar_apagar_fora()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE WARNING 'brizu_agendar_apagar_fora: pg_cron, pg_net ou Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name IN ('CRON_SECRET', 'BARBER_HOOK_BASE_URL')) <> 2 THEN
    RAISE WARNING 'brizu_agendar_apagar_fora: segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-apagar-fora') THEN
    PERFORM cron.unschedule('brizu-apagar-fora');
  END IF;
  PERFORM cron.schedule(
    'brizu-apagar-fora',
    '*/10 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/apagar-fora',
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
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'private.brizu_conta_em_codigo(text)',
    'private.brizu_anonimizada_apaga_fora()',
    'private.brizu_conta_excluida_apaga_fora()',
    'private.brizu_corte_assume_os_eventos()',
    'private.brizu_limpeza_solta_os_eventos()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_cadastro_da_stripe_nao_gravado(uuid, uuid, text)',
    'public.brizu_reservar_apagar_fora(integer)',
    'public.brizu_apagar_fora_em_uso(uuid, uuid)',
    'public.brizu_concluir_apagar_fora(uuid, uuid, text, text)',
    'public.brizu_situacao_apagar_fora()',
    'public.brizu_falhas_apagar_fora()',
    'public.brizu_agendar_apagar_fora()',
    'public.brizu_contatos_do_encerramento_google(uuid, uuid, text[])',
    'public.brizu_reservar_encerramento_google(integer)',
    'public.brizu_situacao_encerramento_google()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$$;

SELECT public.brizu_agendar_apagar_fora();

COMMIT;
