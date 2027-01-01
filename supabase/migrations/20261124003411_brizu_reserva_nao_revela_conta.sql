-- R64, item 9: a reserva sem login não diz que o telefone é de quem tem conta.
-- Antes ela recusava só esse número (phone_linked_to_account): a diferença respondia a um estranho que a pessoa é
-- cliente dali. Agora a reserva entra numa ficha à parte, marcada para conferir, e a ficha com conta não muda.
-- As funções são alteradas na definição em vigor; se o trecho esperado não estiver lá, a migração para.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3411: o trecho não aparece uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 1. A ficha à parte. Reaproveita a que já existe para o número: no máximo uma pendente por número e loja.
CREATE FUNCTION private.brizu_ficha_pendente_da_reserva(_shop uuid, _fone text, _nome text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_titular uuid;
  v_ficha uuid;
BEGIN
  -- a ficha que ocupa o número; presa para não ser apagada antes de o grupo apontar para ela
  SELECT c.id INTO v_titular
    FROM public.clients c
   WHERE c.shop_id = _shop
     AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
     AND private.brizu_fone_nacional_valido(c.phone)
     AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
   ORDER BY c.telefone_em_conciliacao, c.created_at, c.id
   LIMIT 1
     FOR KEY SHARE;
  IF v_titular IS NULL THEN
    RETURN NULL;
  END IF;

  -- duas primeiras reservas ao mesmo tempo com o mesmo número usam a mesma ficha
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-ficha-pendente:' || _shop::text || ':' || _fone, 0));
  SELECT c.id INTO v_ficha
    FROM public.clients c
   WHERE c.shop_id = _shop
     AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
     AND private.brizu_fone_nacional_valido(c.phone)
     AND c.telefone_em_conciliacao
     AND c.auth_user_id IS NULL AND c.user_id IS NULL
   ORDER BY c.created_at, c.id
   LIMIT 1
     FOR UPDATE;
  IF v_ficha IS NULL THEN
    -- sem e-mail: nada nesta ficha pode ligá-la depois à conta de alguém
    INSERT INTO public.clients (shop_id, name, phone, telefone_em_conciliacao)
    VALUES (_shop, _nome, _fone, true)
    RETURNING id INTO v_ficha;
  END IF;
  -- aparece em "Possíveis duplicadas"
  IF NOT private.brizu_conciliacao_garantir_grupo(v_ficha, _shop, 'ocupado:' || v_titular::text) THEN
    RAISE EXCEPTION '3411: ficha pendente sem grupo de conferência';
  END IF;
  RETURN v_ficha;
END $$;
COMMENT ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text) IS
  'Brizu 3411: ficha a conferir para a reserva sem login num número de quem tem conta. NULL = o número está livre.';
REVOKE ALL ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$de$    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      -- 20261124002390: qualquer ficha da loja com o número, em qualquer
      -- formato gravado (trocar "11…" por "5511…" não contorna a recusa)
      -- Só fichas com número válido: a estrangeira "+7 999…" não bloqueia o
      -- brasileiro "79…" de mesmos dígitos (decisão do orquestrador)
      WHERE c.shop_id = _shop_id
        AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
        AND private.brizu_fone_nacional_valido(c.phone)
        -- 20261124002930 (F23, rodadas 5 a 8): a irmã marcada para conciliação,
        -- sem conta, não recusa o número (a titular trocou de número e ela
        -- ficou com o antigo); a ficha nova entra e a conciliação a revê
        AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
$de$,
$para$    -- 20261124003411: o número é de ficha com conta e quem agenda não provou ser ela. A reserva entra numa ficha a
    -- conferir e a resposta é a mesma de qualquer número: recusar diria que a pessoa é cliente da loja
    IF _client IS NULL THEN
      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name);
    END IF;
$para$);

-- 2. Provar o telefone não liga a ficha a conferir, e ela não conta como ambígua.
SELECT pg_temp.trocar(
  'private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)',
$de$    SELECT c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       -- o corte pelo carimbo do banco (o created_at da ficha é de quem a cria)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))$de$,
$para$    SELECT c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       -- o corte pelo carimbo do banco (o created_at da ficha é de quem a cria)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND NOT c.telefone_em_conciliacao
             AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))$para$);
SELECT pg_temp.trocar(
  'private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)',
$de$    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS na_loja
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))$de$,
$para$    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS na_loja
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND NOT c.telefone_em_conciliacao
             AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))$para$);
SELECT pg_temp.trocar(
  'private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)',
  'OR (_canal = ''phone'' AND private.brizu_cadastro_fone_nacional(c.phone) = _fone)))',
  'OR (_canal = ''phone'' AND NOT c.telefone_em_conciliacao
                      AND private.brizu_cadastro_fone_nacional(c.phone) = _fone)))');
SELECT pg_temp.trocar(
  'private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)',
  'IF _canal = ''phone'' AND NOT private.brizu_ficha_liga_sozinha(_ficha, _uid) THEN',
  'IF _canal = ''phone'' AND (NOT private.brizu_ficha_liga_sozinha(_ficha, _uid)
     OR EXISTS (SELECT 1 FROM public.clients AS m WHERE m.id = _ficha AND m.telefone_em_conciliacao)) THEN');

-- 3. O mesmo número não aparece duas vezes em "clientes que sumiram". Campanha já exige conta com telefone provado.
SELECT pg_temp.trocar(
  'public.brizu_clientes_que_sumiram(uuid,date,uuid,integer)',
  'AND c.shop_id = _shop_id AND c.archived_at IS NULL',
  'AND c.shop_id = _shop_id AND c.archived_at IS NULL AND NOT c.telefone_em_conciliacao');

-- 4. Lembrete da ficha a conferir: sem nome, sem link e sem "1". Só esta lista muda. private.brizu_horario_a_conferir
-- não pode mudar: ela nega o link do horário, e uma reserva que voltasse sem link revelaria a conta.
CREATE OR REPLACE FUNCTION public.brizu_horarios_a_conferir(_appointment_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  -- a linha do WHERE fica como na 3278: a 20261124003447 se apoia nela
  SELECT id FROM unnest(_appointment_ids) AS id
   WHERE private.brizu_horario_a_conferir(id)
      OR EXISTS (SELECT 1 FROM public.appointments a JOIN public.clients c ON c.id = a.client_id
                  WHERE a.id = id.id AND c.telefone_em_conciliacao)
$$;

-- a resposta a esse lembrete vai para a equipe, mesmo que a ficha com conta também tenha um lembrete aberto
CREATE OR REPLACE FUNCTION public.brizu_resposta_a_conferir(
  _shop_id uuid,
  _telefone text,
  _conversation_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _ficha uuid;
  _nacional text;
BEGIN
  SELECT f.client_id, f.nacional INTO _ficha, _nacional
    FROM public.brizu_ficha_pelo_whatsapp(_shop_id, _telefone) f;
  IF NOT EXISTS (
    SELECT 1
      FROM public.appointments a
      JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
     WHERE a.shop_id = _shop_id
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND ((c.id = _ficha
             AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
             AND private.brizu_horario_a_conferir(a.id))
         -- quem recebeu a confirmação de um horário que não marcou também responde por aqui
         OR (greatest(a.confirmation_sent_at, a.reminder_24h_sent_at, a.reminder_2h_sent_at)
               >= now() - interval '48 hours'
             AND c.telefone_em_conciliacao
             AND private.brizu_fone_nacional_valido(c.phone)
             AND private.brizu_cadastro_fone_nacional(c.phone) = _nacional))
  ) THEN
    RETURN false;
  END IF;
  UPDATE public.whatsapp_conversations
     SET human_requested = true,
         human_requested_at = coalesce(CASE WHEN human_requested THEN human_requested_at END, now()),
         aviso_para_equipe = 'Conferir identidade: confirme quem é antes de mexer no horário.',
         aviso_para_equipe_em = now()
   WHERE id = _conversation_id AND shop_id = _shop_id AND phone = _telefone;
  RETURN FOUND;
END $$;

-- 5. "1" com dois horários à espera de resposta não confirma nenhum: a equipe pergunta qual é.
SELECT pg_temp.trocar(
  'public.brizu_confirmar_presenca(uuid,text)',
$de$  SELECT max(a.client_confirmed_at) INTO _ultima_confirmacao
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha;
$de$,
$para$  SELECT max(a.client_confirmed_at) INTO _ultima_confirmacao
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha;

  IF (SELECT count(*) > 1
        FROM public.appointments a
       WHERE a.shop_id = _shop_id AND a.client_id = _ficha
         AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
         AND a.client_confirmed_at IS NULL
         AND NOT private.brizu_horario_a_conferir(a.id)
         AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
         AND (_ultima_confirmacao IS NULL
              OR greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) > _ultima_confirmacao)) THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = coalesce(CASE WHEN human_requested THEN human_requested_at END, now()),
           aviso_para_equipe = 'Respondeu 1 com mais de um horário marcado: pergunte qual confirma.',
           aviso_para_equipe_em = now()
     WHERE shop_id = _shop_id AND phone = _telefone;
    RETURN jsonb_build_object('resultado', 'duvida');
  END IF;
$para$);

-- 6. No máximo 2 mensagens por dia para o mesmo número, por loja, nas reservas feitas sem entrar na conta. O telefone
-- não é guardado aqui: vem da ficha do horário.
CREATE TABLE private.brizu_reserva_sem_login (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments(id) ON DELETE CASCADE,
  criada_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_reserva_sem_login IS
  'Brizu 3411: horário marcado na página pública sem entrar na conta, ou que caiu numa ficha a conferir.';
CREATE TABLE private.brizu_aviso_da_reserva (
  appointment_id uuid NOT NULL REFERENCES private.brizu_reserva_sem_login(appointment_id) ON DELETE CASCADE,
  tipo text NOT NULL,
  liberado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (appointment_id, tipo)
);
COMMENT ON TABLE private.brizu_aviso_da_reserva IS
  'Brizu 3411: mensagens que já gastaram o limite do dia do número. A nova tentativa da mesma mensagem não gasta de novo.';
ALTER TABLE private.brizu_reserva_sem_login ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_aviso_da_reserva ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_reserva_sem_login, private.brizu_aviso_da_reserva
  FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
$de$,
$para$  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
    -- 20261124003411: o limite de mensagens vale para quem marcou sem entrar na conta
    INSERT INTO private.brizu_reserva_sem_login (appointment_id)
    SELECT _r.appointment_id
     WHERE _auth_user_id IS NULL
        OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _r.client_id AND c.telefone_em_conciliacao);
$para$);

-- o histórico do atendimento mostra à equipe o aviso que não saiu e a troca de ficha. SOMA à regra que estiver valendo:
-- reescrever a lista apagaria o evento de outra migração
LOCK TABLE public.appointment_status_history IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
                    WHERE c.conrelid = 'public.appointment_status_history'::regclass AND c.conname = 'appointment_status_history_evento_check');
BEGIN
  IF v_regra IS NULL OR v_regra !~ '^CHECK \(\(evento = ANY \(ARRAY\[(''[a-z_]+''::text(, )?)+\]\)\)\)$' OR v_regra ~ '''(aviso_segurado|ficha)''' THEN
    RAISE EXCEPTION '3411: a regra de eventos do histórico não é a esperada: %', coalesce(v_regra, 'ausente');
  END IF;
  ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
  EXECUTE 'ALTER TABLE public.appointment_status_history ADD CONSTRAINT appointment_status_history_evento_check '
    || replace(v_regra, '])))', ', ''aviso_segurado''::text, ''ficha''::text])))');
END $$;

CREATE FUNCTION public.brizu_aviso_da_reserva_liberado(_appointment_id uuid, _tipo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja uuid;
  v_fone text;
  v_fuso text;
  v_marcada boolean;
  v_motivo text;
BEGIN
  SELECT a.shop_id, private.brizu_cadastro_fone_nacional(c.phone), s.timezone, c.telefone_em_conciliacao
    INTO v_loja, v_fone, v_fuso, v_marcada
    FROM private.brizu_reserva_sem_login r
    JOIN public.appointments a ON a.id = r.appointment_id
    JOIN public.clients c ON c.id = a.client_id
    JOIN public.shops s ON s.id = a.shop_id
   WHERE r.appointment_id = _appointment_id;
  IF NOT FOUND OR v_fone IS NULL THEN
    RETURN true;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-aviso-da-reserva:' || v_loja::text || ':' || v_fone, 0));
  IF EXISTS (SELECT 1 FROM private.brizu_aviso_da_reserva v
              WHERE v.appointment_id = _appointment_id AND v.tipo = _tipo) THEN
    RETURN true;
  END IF;
  IF (SELECT count(*)
        FROM private.brizu_aviso_da_reserva v
        JOIN public.appointments a ON a.id = v.appointment_id
        JOIN public.clients c ON c.id = a.client_id
       WHERE a.shop_id = v_loja
         AND private.brizu_cadastro_fone_nacional(c.phone) = v_fone
         AND (v.liberado_em AT TIME ZONE v_fuso)::date = (now() AT TIME ZONE v_fuso)::date) >= 2 THEN
    v_motivo := 'limite de 2 mensagens por dia para este número';
  ELSIF v_marcada AND EXISTS (
    SELECT 1 FROM public.clients t
     WHERE t.shop_id = v_loja AND NOT t.telefone_em_conciliacao AND t.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(t.phone) = v_fone
       AND private.brizu_modo_do_destinatario(coalesce(t.auth_user_id, t.user_id), t.id, 'whatsapp') = 'nunca') THEN
    v_motivo := 'quem usa este número pediu para não receber WhatsApp';
  END IF;
  IF v_motivo IS NOT NULL THEN
    -- uma linha por mensagem, mesmo que o servidor tente de novo
    INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, motivo, detalhes)
    SELECT a.id, a.shop_id, 'aviso_segurado', a.status, a.status, 'sistema', v_motivo, jsonb_build_object('tipo', _tipo)
      FROM public.appointments a
     WHERE a.id = _appointment_id
       AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history h
                        WHERE h.appointment_id = a.id AND h.evento = 'aviso_segurado' AND h.detalhes ->> 'tipo' = _tipo);
    RETURN false;
  END IF;
  INSERT INTO private.brizu_aviso_da_reserva (appointment_id, tipo) VALUES (_appointment_id, _tipo);
  RETURN true;
END $$;
COMMENT ON FUNCTION public.brizu_aviso_da_reserva_liberado(uuid, text) IS
  'Brizu 3411: a mensagem automática deste horário ainda cabe no limite do dia do número? Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_aviso_da_reserva_liberado(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_da_reserva_liberado(uuid, text) TO service_role;

-- 7. A equipe confere quem é e passa o horário para a ficha certa. Move só o horário e o que é dele; não junta fichas,
-- não liga conta e não grava confirmação de identidade.
CREATE FUNCTION private.brizu_ficha_recontar(_client uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.clients c
     SET reliability_score = greatest(0, least(100, 100 - n.faltas * 15 - n.cancelados * 3 + least(n.feitos, 20))),
         total_no_shows = n.faltas,
         total_completed = n.feitos,
         total_canceled = n.cancelados,
         updated_at = now()
    FROM (SELECT (count(*) FILTER (WHERE a.status = 'completed'))::integer AS feitos,
                 (count(*) FILTER (WHERE a.status = 'no_show'))::integer AS faltas,
                 (count(*) FILTER (WHERE a.status = 'canceled'))::integer AS cancelados
            FROM public.appointments a WHERE a.client_id = _client) n
   WHERE c.id = _client
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_recontar(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a mesma conta do gatilho, num lugar só
CREATE OR REPLACE FUNCTION public.recalc_client_reliability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF coalesce(NEW.client_id, OLD.client_id) IS NOT NULL THEN
    PERFORM private.brizu_ficha_recontar(coalesce(NEW.client_id, OLD.client_id));
  END IF;
  RETURN NEW;
END $$;

-- NULL = pode mover
CREATE FUNCTION private.brizu_horario_nao_move(_appointment_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN a.status = 'canceled' THEN 'cancelado'
           WHEN a.payment_hold_until > now()
             OR EXISTS (SELECT 1 FROM public.customer_payments p
                         WHERE p.appointment_id = a.id AND p.status IN ('PENDING', 'PROCESSING')) THEN 'pagamento_aberto'
           -- a tela de quem pagou prova a posse pela ficha durante 2 horas
           WHEN a.created_at > now() - interval '2 hours'
            AND EXISTS (SELECT 1 FROM public.customer_payments p WHERE p.appointment_id = a.id) THEN 'pago_ha_pouco'
           WHEN EXISTS (SELECT 1 FROM public.barber_no_show_events e
                         WHERE e.appointment_id = a.id AND e.charge_status IN ('pending', 'paid')) THEN 'falta_cobrada'
           WHEN EXISTS (SELECT 1 FROM public.appointment_status_history h
                         WHERE h.appointment_id = a.id AND h.evento = 'pacote') THEN 'usa_pacote'
           WHEN EXISTS (SELECT 1 FROM public.loyalty_redemptions r WHERE r.appointment_id = a.id)
             OR EXISTS (SELECT 1 FROM public.loyalty_transactions l
                         WHERE l.appointment_id = a.id AND least(l.points_delta, l.cashback_delta_cents) < 0) THEN 'usa_pontos'
           -- registro técnico é imutável (guard_immutable) e aponta para a ficha: não se separa dele
           WHEN EXISTS (SELECT 1 FROM public.brow_service_records b WHERE b.appointment_id = a.id)
             OR EXISTS (SELECT 1 FROM public.lash_service_records l WHERE l.appointment_id = a.id)
             OR EXISTS (SELECT 1 FROM public.nail_service_records n WHERE n.appointment_id = a.id)
             OR EXISTS (SELECT 1 FROM public.procedure_records r WHERE r.appointment_id = a.id) THEN 'registro_tecnico'
         END
    FROM public.appointments a
   WHERE a.id = _appointment_id
$$;
REVOKE ALL ON FUNCTION private.brizu_horario_nao_move(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_horarios_da_ficha_a_conferir(_ficha uuid)
RETURNS TABLE (horario uuid, inicio timestamptz, servico text, situacao text, motivo text, libera_em timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- ficha de outra loja responde igual a ficha inexistente
  IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.clients c
        WHERE c.id = _ficha AND public.is_shop_staff(c.shop_id, auth.uid()) IS TRUE) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  RETURN QUERY
  SELECT a.id, a.starts_at, s.name, a.status::text, m.motivo,
         CASE WHEN m.motivo = 'pago_ha_pouco' THEN a.created_at + interval '2 hours' END
    FROM public.appointments a
    JOIN public.clients c ON c.id = a.client_id AND c.telefone_em_conciliacao
                         AND c.auth_user_id IS NULL AND c.user_id IS NULL
    LEFT JOIN public.services s ON s.id = a.service_id
   CROSS JOIN LATERAL (SELECT private.brizu_horario_nao_move(a.id)) AS m(motivo)
   WHERE a.client_id = _ficha AND a.status <> 'canceled'
   ORDER BY a.starts_at, a.id;
END $$;
COMMENT ON FUNCTION public.brizu_horarios_da_ficha_a_conferir(uuid) IS
  'Brizu 3411: horários de uma ficha a conferir e, quando não dá para mover, o motivo. Gestão e recepção.';
REVOKE ALL ON FUNCTION public.brizu_horarios_da_ficha_a_conferir(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_horarios_da_ficha_a_conferir(uuid) TO authenticated;

CREATE FUNCTION public.brizu_mover_horario_para_a_ficha(_appointment_id uuid, _para uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja uuid;
  v_prof uuid;
  v_de uuid;
  v_motivo text;
  v_pontos integer;
  v_cashback integer;
  v_tabela text;
BEGIN
  SELECT a.shop_id, a.professional_id INTO v_loja, v_prof
    FROM public.appointments a WHERE a.id = _appointment_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.is_shop_staff(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'loja_somente_leitura';
  END IF;

  -- a ordem de travas da agenda: profissional, horário e depois as fichas
  PERFORM private.trava_profissional(v_prof);
  SELECT a.client_id INTO v_de
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.shop_id = v_loja AND a.professional_id = v_prof
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'horario_mudou';
  END IF;
  IF v_de = _para THEN
    RETURN; -- já foi movido: repetir não lança nada de novo
  END IF;
  PERFORM 1 FROM public.clients c WHERE c.id IN (v_de, _para) ORDER BY c.id FOR UPDATE;

  -- só da ficha a conferir para a que ocupa o mesmo número, na mesma loja
  IF NOT EXISTS (
    SELECT 1
      FROM public.clients o
      JOIN public.clients d ON d.shop_id = o.shop_id
     WHERE o.id = v_de AND d.id = _para AND o.shop_id = v_loja
       AND o.telefone_em_conciliacao AND NOT d.telefone_em_conciliacao
       AND o.auth_user_id IS NULL AND o.user_id IS NULL
       AND o.anonimizada_em IS NULL AND d.anonimizada_em IS NULL
       AND private.brizu_fone_nacional_valido(o.phone) AND private.brizu_fone_nacional_valido(d.phone)
       AND private.brizu_cadastro_fone_nacional(o.phone) = private.brizu_cadastro_fone_nacional(d.phone)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ficha_de_destino_nao_serve';
  END IF;
  v_motivo := private.brizu_horario_nao_move(_appointment_id);
  IF v_motivo IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'horario_nao_move_' || v_motivo;
  END IF;

  UPDATE public.appointments
     SET client_id = _para,
         -- o cadastro de quem é atendido pertence à ficha; o nome escrito no horário fica
         atendido_id = NULL
   WHERE id = _appointment_id;

  -- os pontos já lançados vão com o horário, uma vez só: o lançamento muda de ficha e o saldo acompanha
  WITH movidos AS (
    UPDATE public.loyalty_transactions
       SET client_id = _para
     WHERE appointment_id = _appointment_id AND client_id = v_de
    RETURNING points_delta, cashback_delta_cents
  )
  SELECT sum(points_delta)::integer, sum(cashback_delta_cents)::integer INTO v_pontos, v_cashback FROM movidos;
  IF v_pontos IS NOT NULL THEN
    UPDATE public.loyalty_accounts
       SET points = points - v_pontos, cashback_cents = cashback_cents - v_cashback, updated_at = now()
     WHERE shop_id = v_loja AND client_id = v_de AND points >= v_pontos AND cashback_cents >= v_cashback;
    IF NOT FOUND THEN
      -- a ficha já gastou esses pontos: levar o lançamento deixaria o saldo dela negativo
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'horario_nao_move_usa_pontos';
    END IF;
    INSERT INTO public.loyalty_accounts AS l (shop_id, client_id, points, cashback_cents)
    VALUES (v_loja, _para, v_pontos, v_cashback)
    ON CONFLICT (shop_id, client_id) DO UPDATE
      SET points = l.points + EXCLUDED.points,
          cashback_cents = l.cashback_cents + EXCLUDED.cashback_cents,
          updated_at = now();
  END IF;

  -- o que é do horário e guarda também a ficha. Comissão e livro-caixa não guardam ficha; a indicação (referrals) fica,
  -- porque vale para cliente novo e a ficha certa já existia
  FOREACH v_tabela IN ARRAY ARRAY[
    'customer_payments', 'comandas', 'coupon_redemptions', 'barber_no_show_events', 'nps_responses',
    'recommended_returns', 'recovery_log', 'client_photos', 'before_after_photos'] LOOP
    EXECUTE format('UPDATE public.%I SET client_id = $1 WHERE appointment_id = $2 AND client_id = $3', v_tabela)
      USING _para, _appointment_id, v_de;
  END LOOP;

  UPDATE public.sofia_actions SET customer_id = _para WHERE appointment_id = _appointment_id AND customer_id = v_de;
  UPDATE public.marketplace_leads SET client_id = _para
   WHERE converted_appointment_id = _appointment_id AND client_id = v_de;
  -- a equipe conferiu quem é: deixa de ser reserva de desconhecido, e o lembrete dela não disputa o limite do número
  DELETE FROM private.brizu_reserva_sem_login WHERE appointment_id = _appointment_id;

  PERFORM private.brizu_ficha_recontar(v_de);
  PERFORM private.brizu_ficha_recontar(_para);

  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, feito_por, origem)
  SELECT a.id, a.shop_id, 'ficha', a.status, a.status, auth.uid(), 'equipe'
    FROM public.appointments a WHERE a.id = _appointment_id;
  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, entity_id, metadata)
  VALUES (v_loja, auth.uid(), 'appointment.moved_to_client', 'appointments', _appointment_id,
          jsonb_build_object('de', v_de, 'para', _para));
END $$;
COMMENT ON FUNCTION public.brizu_mover_horario_para_a_ficha(uuid, uuid) IS
  'Brizu 3411: "É a mesma pessoa": passa o horário da ficha a conferir para a ficha do mesmo número. Gestão e recepção.';
REVOKE ALL ON FUNCTION public.brizu_mover_horario_para_a_ficha(uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_horario_para_a_ficha(uuid, uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
