-- Freios da reserva pública (item 1.176). Depois da 20261124003411, que diz quais horários foram marcados sem entrar na
-- conta. Tudo dentro da reserva: página, rota pública e Sofia passam pelo mesmo ponto.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3436: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- Os números de partida, num lugar só. Ninguém mediu uso real ainda. Para rever, olhar um mês de:
--   horarios_por_numero: reservas recusadas de quem depois ligou ou entrou na conta (família grande é o caso comum);
--   espera_do_pix, vencidos_no_dia: horários que venceram sem pagamento e foram marcados de novo pelo mesmo número;
--   validade_do_bloqueio: bloqueios renovados ou retirados antes do prazo;
--   reservas_na_hora: avisos em que a agenda estava só cheia, sem reserva falsa.
-- O teto da Sofia fica em src/lib/sofia/teto-da-ia.ts, porque é contado no servidor.
CREATE FUNCTION private.brizu_freios()
RETURNS TABLE (horarios_por_numero integer, espera_do_pix interval, vencidos_no_dia integer, validade_do_bloqueio interval,
               reservas_na_hora integer)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT 3, interval '30 minutes', 2, interval '6 months', 10 $$;
COMMENT ON FUNCTION private.brizu_freios() IS 'Brizu 3436: valores de partida dos freios da reserva.';
REVOKE ALL ON FUNCTION private.brizu_freios() FROM PUBLIC, anon, authenticated, service_role;

-- A. Teto por número e PIX que venceu.
-- A reserva pela Sofia também conta no teto; o limite de mensagens da 3411 segue só para a página, porque no WhatsApp o
-- número já está provado.
ALTER TABLE private.brizu_reserva_sem_login ADD COLUMN pela_pagina boolean NOT NULL DEFAULT true;
SELECT pg_temp.trocar(
  'public.brizu_aviso_da_reserva_liberado(uuid,text)',
  'WHERE r.appointment_id = _appointment_id;',
  'WHERE r.appointment_id = _appointment_id AND r.pela_pagina;');

CREATE INDEX customer_payments_appointment_idx ON public.customer_payments (appointment_id) WHERE appointment_id IS NOT NULL;

-- A pessoa recebeu a cobrança e deixou vencer? Cobrança que não chegou a abrir, falha do provedor e pagamento que entrou
-- depois não contam contra o número. PIX que passou do prazo chega da Stripe como falha, com código próprio.
CREATE FUNCTION private.brizu_deixou_vencer(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(bool_or(p.provider_checkout_session_id IS NOT NULL
                          AND (p.status IN ('EXPIRED', 'CANCELLED')
                               OR (p.status = 'FAILED' AND p.failure_reason = 'payment_intent_payment_attempt_expired')))
                  AND bool_and(p.paid_at IS NULL), false)
    FROM public.customer_payments p
   WHERE p.appointment_id = _appointment_id AND p.idempotency_key LIKE 'agendamento:%';
$$;
REVOKE ALL ON FUNCTION private.brizu_deixou_vencer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- NULL = pode marcar. Um código só para os casos: a recusa não diz o que há naquele número
CREATE FUNCTION private.brizu_freio_do_numero(
  _shop uuid, _fone text, _professional uuid, _starts timestamptz, _ends timestamptz)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  f record;
  v_fuso text;
BEGIN
  -- duas reservas ao mesmo tempo com o mesmo número contam uma depois da outra
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-freio-do-numero:' || _shop::text || ':' || _fone, 0));
  SELECT * INTO f FROM private.brizu_freios();
  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop;
  IF EXISTS (
    SELECT 1
      FROM private.brizu_reserva_sem_login r
      JOIN public.appointments a ON a.id = r.appointment_id
      JOIN public.clients c ON c.id = a.client_id
     CROSS JOIN LATERAL (
       SELECT a.cancellation_reason = 'pagamento_online_nao_concluido' AND private.brizu_deixou_vencer(a.id) AS venceu) v
     WHERE a.shop_id = _shop AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
    HAVING count(*) FILTER (WHERE a.status IN ('pending', 'confirmed') AND a.starts_at > now()) >= f.horarios_por_numero
        OR count(*) FILTER (WHERE v.venceu
                              AND a.professional_id = _professional
                              AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts, _ends, '[)')
                              AND a.cancelled_at > now() - f.espera_do_pix) > 0
        OR count(*) FILTER (WHERE v.venceu
                              AND (a.cancelled_at AT TIME ZONE v_fuso)::date = (now() AT TIME ZONE v_fuso)::date)
             >= f.vencidos_no_dia
  ) THEN
    RETURN 'limite_do_numero';
  END IF;
  RETURN NULL;
END $$;
COMMENT ON FUNCTION private.brizu_freio_do_numero(uuid, text, uuid, timestamptz, timestamptz) IS
  'Brizu 3436: o número ainda pode marcar NESTE estabelecimento sem entrar na conta? Só conta o que foi marcado assim: contar o da conta diria que o número é de cliente.';
REVOKE ALL ON FUNCTION private.brizu_freio_do_numero(uuid, text, uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- a pessoa já está falando com o estabelecimento: a equipe continua dali
CREATE FUNCTION private.brizu_limite_passa_para_a_equipe(_conversa uuid, _shop uuid) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.whatsapp_conversations w
     SET human_requested = true,
         human_requested_at = coalesce(CASE WHEN w.human_requested THEN w.human_requested_at END, now()),
         aviso_para_equipe = 'Quer marcar mais horários do que o limite por telefone. Combine com a pessoa.',
         aviso_para_equipe_em = now()
   WHERE w.id = _conversa AND w.shop_id = _shop;
$$;
REVOKE ALL ON FUNCTION private.brizu_limite_passa_para_a_equipe(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$de$  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));
$de$,
$para$  -- 20261124003436: quem entrou na conta, ou escreve do WhatsApp de uma ficha com conta, não passa pelo teto. Antes da
  -- trava do profissional, na mesma ordem da Sofia: na ordem trocada, as duas portas esperariam uma pela outra
  IF _conta_logada IS NULL
     AND NOT (coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim'
              AND EXISTS (SELECT 1 FROM public.clients c
                           WHERE c.shop_id = _shop_id AND c.auth_user_id IS NOT NULL AND NOT c.telefone_em_conciliacao
                             AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
     AND private.brizu_freio_do_numero(_shop_id, _fone, _professional_id, _starts_at, _ends_at) IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'limite_do_numero'::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));
$para$);

SELECT pg_temp.trocar(
  'public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid,text,text)',
$de$  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
$de$,
$para$  IF _r.error = 'limite_do_numero' THEN
    PERFORM private.brizu_limite_passa_para_a_equipe(
      (SELECT w.id FROM public.whatsapp_conversations w WHERE w.id::text = trim(_conversation_id)), _shop_id);
  END IF;

  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
    -- 20261124003436: sem conta, conta no teto do número; ficha a conferir segue também o limite de mensagens
    INSERT INTO private.brizu_reserva_sem_login (appointment_id, pela_pagina)
    SELECT _r.appointment_id, c.telefone_em_conciliacao
      FROM public.clients c
     WHERE c.id = _r.client_id AND c.auth_user_id IS NULL
    ON CONFLICT DO NOTHING;
$para$);

-- a Sofia reserva por outra função, com a ficha já achada pelo número de quem escreve
SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$de$  IF _professional_id IS NOT NULL THEN
    SELECT b.ok, b.appointment_id, _professional_id AS professional_id, b.error
$de$,
$para$  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
       AND private.brizu_freio_do_numero(
             _shop_id, private.brizu_cadastro_fone_nacional(c.phone), _professional_id, _starts_at, _ends_at) IS NOT NULL
  ) THEN
    PERFORM private.brizu_limite_passa_para_a_equipe(
      (SELECT w.conversation_id FROM public.whatsapp_messages w WHERE w.id = _message_id), _shop_id);
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'limite_do_numero'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  IF _professional_id IS NOT NULL THEN
    SELECT b.ok, b.appointment_id, _professional_id AS professional_id, b.error
$para$);
SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$de$  SELECT coalesce(max(s.ordinal), 0) + 1 INTO _ord
$de$,
$para$  INSERT INTO private.brizu_reserva_sem_login (appointment_id, pela_pagina)
  SELECT _b.appointment_id, false
    FROM public.clients c
   WHERE c.id = _client_id AND c.auth_user_id IS NULL
  ON CONFLICT (appointment_id) DO NOTHING;

  SELECT coalesce(max(s.ordinal), 0) + 1 INTO _ord
$para$);

-- B. Número bloqueado pela gerência.
-- O bloqueio é da FICHA e o número é lido dela na hora, sem cópia do telefone. Trocou o telefone da ficha: o bloqueio vai
-- junto e o número antigo fica livre para quem o receber. Duas fichas com o mesmo número: basta uma bloqueada.
CREATE TABLE private.brizu_bloqueio_da_ficha (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  motivo text NOT NULL CHECK (motivo IN ('faltas', 'reservas_falsas', 'conduta', 'outro')),
  bloqueado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  bloqueado_em timestamptz NOT NULL DEFAULT now(),
  vale_ate timestamptz NOT NULL
);
CREATE INDEX brizu_bloqueio_da_ficha_por_idx ON private.brizu_bloqueio_da_ficha (bloqueado_por);
REVOKE ALL ON TABLE private.brizu_bloqueio_da_ficha FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_bloqueio_da_ficha IS
  'Brizu 3436: quem não marca sozinho neste estabelecimento. Motivo por lista fechada, sem texto livre. Vencido, sai em brizu_descartar_vencidos.';

CREATE FUNCTION private.brizu_numero_bloqueado(_shop uuid, _fone text, _ficha uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.brizu_bloqueio_da_ficha b
      JOIN public.clients c ON c.id = b.client_id
     WHERE c.shop_id = _shop AND b.vale_ate > now()
       AND (c.id = _ficha OR private.brizu_cadastro_fone_nacional(c.phone) = _fone));
$$;
REVOKE ALL ON FUNCTION private.brizu_numero_bloqueado(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- para o servidor conferir antes de gastar IA com a mensagem
CREATE FUNCTION public.brizu_numero_bloqueado(_shop_id uuid, _telefone text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT private.brizu_numero_bloqueado(_shop_id, private.brizu_cadastro_fone_nacional(_telefone)) $$;
COMMENT ON FUNCTION public.brizu_numero_bloqueado(uuid, text) IS
  'Brizu 3436: o número está bloqueado neste estabelecimento? Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_numero_bloqueado(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_numero_bloqueado(uuid, text) TO service_role;

-- NULL = quem pergunta não é da equipe que edita a ficha. A recepção vê só que está bloqueado
CREATE FUNCTION public.brizu_bloqueio_da_ficha(_client uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('bloqueado', b.client_id IS NOT NULL, 'pode_mudar', g.gerencia)
         || CASE WHEN g.gerencia AND b.client_id IS NOT NULL
                 THEN jsonb_build_object('motivo', b.motivo, 'vale_ate', b.vale_ate) ELSE '{}'::jsonb END
    FROM public.clients c
   CROSS JOIN LATERAL (SELECT public.brizu_gerencia_da_loja(c.shop_id, auth.uid()) AS gerencia) g
    LEFT JOIN LATERAL (
      SELECT x.client_id, x.motivo, x.vale_ate
        FROM private.brizu_bloqueio_da_ficha x
        JOIN public.clients d ON d.id = x.client_id
       WHERE d.shop_id = c.shop_id AND x.vale_ate > now()
         AND (d.id = c.id OR private.brizu_cadastro_fone_nacional(d.phone) = private.brizu_cadastro_fone_nacional(c.phone))
       ORDER BY x.vale_ate DESC LIMIT 1) b ON true
   WHERE c.id = _client AND c.anonimizada_em IS NULL
     AND auth.uid() IS NOT NULL AND public.is_shop_staff(c.shop_id, auth.uid()) IS TRUE;
$$;
COMMENT ON FUNCTION public.brizu_bloqueio_da_ficha(uuid) IS
  'Brizu 3436: se o número da ficha está bloqueado. Motivo e validade só para dona, sócia, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_bloqueio_da_ficha(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_bloqueio_da_ficha(uuid) TO authenticated;

-- _motivo NULL = desbloquear. Bloquear de novo renova a validade
CREATE FUNCTION public.brizu_bloquear_ficha(_client uuid, _motivo text) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja uuid;
  v_fone text;
BEGIN
  SELECT c.shop_id, private.brizu_cadastro_fone_nacional(c.phone) INTO v_loja, v_fone
    FROM public.clients c WHERE c.id = _client AND c.anonimizada_em IS NULL FOR UPDATE;
  -- ficha que não existe e ficha de outro estabelecimento respondem igual
  IF auth.uid() IS NULL OR public.brizu_gerencia_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;

  IF _motivo IS NULL THEN
    DELETE FROM private.brizu_bloqueio_da_ficha b
     USING public.clients c
     WHERE c.id = b.client_id AND c.shop_id = v_loja
       AND (c.id = _client OR private.brizu_cadastro_fone_nacional(c.phone) = v_fone);
    RETURN public.brizu_bloqueio_da_ficha(_client);
  END IF;

  INSERT INTO private.brizu_bloqueio_da_ficha AS b (client_id, motivo, bloqueado_por, vale_ate)
  SELECT _client, _motivo, auth.uid(), now() + f.validade_do_bloqueio FROM private.brizu_freios() f
  ON CONFLICT (client_id) DO UPDATE
    SET motivo = EXCLUDED.motivo, bloqueado_por = EXCLUDED.bloqueado_por, bloqueado_em = now(), vale_ate = EXCLUDED.vale_ate;
  -- um chamado que já estava tocando para a equipe para aqui, com a pausa que ele pôs na Sofia: desbloquear vale na
  -- hora. Conversa que alguém assumiu guarda a pausa: foi a equipe que pôs. A conversa continua na lista
  UPDATE public.whatsapp_conversations w
     SET human_requested = false, human_requested_at = NULL, aviso_para_equipe = NULL, aviso_para_equipe_em = NULL,
         ai_paused_until = CASE WHEN w.assigned_to IS NOT NULL THEN w.ai_paused_until END
   WHERE w.shop_id = v_loja AND w.human_requested
     AND (w.client_id = _client OR private.brizu_cadastro_fone_nacional(w.phone) = v_fone);
  RETURN public.brizu_bloqueio_da_ficha(_client);
END $$;
COMMENT ON FUNCTION public.brizu_bloquear_ficha(uuid, text) IS
  'Brizu 3436: bloqueia, renova ou (motivo NULL) desbloqueia o número da ficha. Dona, sócia, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_bloquear_ficha(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_bloquear_ficha(uuid, text) TO authenticated;

-- As três portas de quem marca sozinho. A equipe continua podendo marcar pela agenda; horário já marcado não muda.
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$de$  -- 20261124003436: quem entrou na conta, ou escreve$de$,
$para$  -- 20261124003436: o bloqueio vale também para quem entrou na conta e digitou outro telefone
  IF private.brizu_numero_bloqueado(_shop_id, _fone, (
       SELECT c.id FROM public.clients c WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada LIMIT 1)) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'numero_bloqueado'::text;
    RETURN;
  END IF;

  -- 20261124003436: quem entrou na conta, ou escreve$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)',
$de$  SELECT * INTO _validation
$de$,
$para$  -- 20261124003436
  IF private.brizu_numero_bloqueado(_shop_id, (
       SELECT private.brizu_cadastro_fone_nacional(c.phone) FROM public.clients c WHERE c.id = _client_id), _client_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'numero_bloqueado'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
$para$);
SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$de$  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$de$,
$para$  -- 20261124003436: a proposta podia ter sido feita antes do bloqueio
  IF private.brizu_numero_bloqueado(_shop_id, (
       SELECT private.brizu_cadastro_fone_nacional(c.phone) FROM public.clients c WHERE c.id = _client_id), _client_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'numero_bloqueado'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$para$);

-- A mensagem de um número bloqueado chega como não lida, sem chamado: é o chamado que toca o alarme e repete o aviso.
-- No gatilho, e não em quem escreve, porque são vários (palavra-chave, conferência do número, servidor). O nome começa
-- com "a" para rodar antes de trg_wa_conv_pedido_humano.
CREATE FUNCTION private.brizu_bloqueado_sem_chamado() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF private.brizu_numero_bloqueado(NEW.shop_id, private.brizu_cadastro_fone_nacional(NEW.phone), NEW.client_id) THEN
    NEW.human_requested := false;
    NEW.human_requested_at := NULL;
    NEW.aviso_para_equipe := OLD.aviso_para_equipe;
    NEW.aviso_para_equipe_em := OLD.aviso_para_equipe_em;
    NEW.priority := OLD.priority;
    NEW.pipeline_status := OLD.pipeline_status;
    -- sem isto, a Sofia continuaria parada por 2 horas depois de desbloquear
    NEW.ai_paused_until := OLD.ai_paused_until;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_bloqueado_sem_chamado() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a_brizu_bloqueado_sem_chamado
  BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW
  WHEN (NEW.human_requested)
  EXECUTE FUNCTION private.brizu_bloqueado_sem_chamado();
-- a mesma palavra-chave grava também um aviso no sino
SELECT pg_temp.trocar(
  'public.detect_human_handoff()',
$de$     RETURNING id, shop_id INTO _conv;

    IF _conv.id IS NOT NULL THEN$de$,
$para$     RETURNING id, shop_id, human_requested INTO _conv;

    -- 20261124003436: número bloqueado não vira chamado
    IF _conv.id IS NOT NULL AND _conv.human_requested THEN$para$);

-- LGPD: sai com a anonimização, vai na cópia do titular e vence
SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),
    (''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),');
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  '    DELETE FROM private.brizu_ficha_ligada WHERE client_id = v_ficha.id;',
  '    DELETE FROM private.brizu_ficha_ligada WHERE client_id = v_ficha.id;
    DELETE FROM private.brizu_bloqueio_da_ficha WHERE client_id = v_ficha.id;');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$de$           'cadastrada_em', CASE WHEN$de$,
$para$           'bloqueio_para_marcar', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN (
             SELECT pg_catalog.jsonb_build_object('motivo', b.motivo, 'desde', b.bloqueado_em, 'vale_ate', b.vale_ate)
               FROM private.brizu_bloqueio_da_ficha AS b WHERE b.client_id = c.id) END,
           'cadastrada_em', CASE WHEN$para$);
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  'como a loja o mantém. Uma ficha por loja.''',
  'como a loja o mantém. Uma ficha por loja. "bloqueio_para_marcar" = a loja decidiu que você marca só falando com ela; você pode pedir revisão à loja.''');
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),');

-- O número que abre conta nova depois de 90 dias parado (3378) é de outra pessoa: não herda o bloqueio. Só esta porta
-- depende da 3378; sem ela no banco, tests/sql/freios-da-reserva.sql avisa que a prova não rodou.
CREATE FUNCTION private.brizu_conta_nova_sem_bloqueio() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM private.brizu_bloqueio_da_ficha b
   USING public.clients c
   WHERE c.id = b.client_id
     AND private.brizu_cadastro_fone_nacional(c.phone) = private.brizu_cadastro_fone_nacional(NEW.telefone);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION private.brizu_conta_nova_sem_bloqueio() FROM PUBLIC, anon, authenticated, service_role;
DO $$
BEGIN
  IF to_regclass('private.brizu_conta_guardada') IS NOT NULL THEN
    CREATE TRIGGER brizu_conta_nova_sem_bloqueio
      AFTER INSERT OR UPDATE OF guardada_em ON private.brizu_conta_guardada
      FOR EACH ROW EXECUTE FUNCTION private.brizu_conta_nova_sem_bloqueio();
  END IF;
END $$;

-- C. Aviso de muita reserva sem entrar na conta, no sino da gerência. O teto por número não segura vários números ao mesmo
-- tempo; quem segura é o sinal, e quem decide é a dona. Só a página conta: no WhatsApp o número já está provado.
-- A conta é feita quando o sino pergunta, e não dentro da reserva: não atrasa ninguém e enxerga a rajada inteira.
CREATE INDEX appointments_loja_criado_idx ON public.appointments (shop_id, created_at);

-- a hora do pico das últimas 24 horas, se ele passou do normal deste estabelecimento; senão, NULL
CREATE FUNCTION private.brizu_muita_reserva(_shop uuid) RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_minimo integer;
  v_pico integer;
  v_quando timestamptz;
  v_dia_cheio integer;
BEGIN
  SELECT f.reservas_na_hora INTO v_minimo FROM private.brizu_freios() f;
  SELECT h.total, h.created_at INTO v_pico, v_quando
    FROM (SELECT a.created_at,
                 count(*) OVER (ORDER BY a.created_at RANGE BETWEEN interval '1 hour' PRECEDING AND CURRENT ROW) AS total
            FROM public.appointments a JOIN private.brizu_reserva_sem_login r ON r.appointment_id = a.id
           WHERE a.shop_id = _shop AND a.created_at > now() - interval '25 hours' AND r.pela_pagina) h
   WHERE h.created_at > now() - interval '24 hours'
   ORDER BY h.total DESC, h.created_at DESC
   LIMIT 1;
  IF v_pico IS NULL OR v_pico < v_minimo THEN
    RETURN NULL;
  END IF;
  -- os 30 dias antes de ontem, no relógio do estabelecimento: o pico pode ter sido ontem à noite
  SELECT max(d.total) INTO v_dia_cheio
    FROM (SELECT count(*) AS total
            FROM public.shops s
            JOIN public.appointments a ON a.shop_id = s.id
            JOIN private.brizu_reserva_sem_login r ON r.appointment_id = a.id
           WHERE s.id = _shop AND r.pela_pagina
             AND a.created_at >= ((now() AT TIME ZONE s.timezone)::date - 31)::timestamp AT TIME ZONE s.timezone
             AND a.created_at < ((now() AT TIME ZONE s.timezone)::date - 1)::timestamp AT TIME ZONE s.timezone
           GROUP BY (a.created_at AT TIME ZONE s.timezone)::date) d;
  RETURN CASE WHEN v_pico >= 2 * coalesce(v_dia_cheio, 0) THEN v_quando END;
END $$;
REVOKE ALL ON FUNCTION private.brizu_muita_reserva(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Desde a 20261124003360 só a plataforma lê platform_notifications, e o sino do estabelecimento lia a tabela direto: o aviso
-- do limite da Sofia não aparecia para ninguém. A leitura do sino passa por aqui, só com o tipo e a hora.
CREATE FUNCTION public.brizu_avisos_do_sino(_shop_id uuid) RETURNS TABLE (tipo text, criado_em timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT n.kind, n.created_at
    FROM public.platform_notifications n
   WHERE n.source_shop_id = _shop_id AND n.kind IN ('sofia.teto_do_mes', 'sofia.sem_contatos_novos', 'sofia.sem_audios')
     AND n.created_at > now() - interval '32 days'
     AND public.is_shop_staff(_shop_id, auth.uid())
  UNION ALL
  SELECT 'reserva.muitas_sem_conta', p.quando
    FROM (SELECT CASE WHEN public.brizu_gerencia_da_loja(_shop_id, auth.uid())
                      THEN private.brizu_muita_reserva(_shop_id) END AS quando) p
   WHERE p.quando IS NOT NULL;
$$;
COMMENT ON FUNCTION public.brizu_avisos_do_sino(uuid) IS
  'Brizu 3436: avisos do sino. Limites da Sofia para a equipe; muita reserva sem conta para dona, sócia, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_avisos_do_sino(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_avisos_do_sino(uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
