-- Falta repetida e "cancelar todos deste telefone" (item 1.321). Depois da 20261124003436, que traz o bloqueio e o teto por
-- número. A equipe nunca é barrada: as regras valem só para quem marca sozinho.
-- Depois também da 20261124003564 (atraso e ausência do profissional) e da 20261124003548 (troca de fuso).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3591: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- Os números de partida, num lugar só. Ninguém mediu uso real ainda. O limite de faltas é o que a dona vê antes de mexer;
-- o que vale para cada estabelecimento está em private.brizu_regra_de_faltas.
CREATE FUNCTION private.brizu_faltas_padrao()
RETURNS TABLE (limite smallint, janela interval, volta interval)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT 2::smallint, interval '6 months', interval '24 hours' $$;
COMMENT ON FUNCTION private.brizu_faltas_padrao() IS
  'Brizu 3467: limite de faltas sugerido, janela em que elas contam e prazo para marcar de novo o que foi cancelado junto.';
REVOKE ALL ON FUNCTION private.brizu_faltas_padrao() FROM PUBLIC, anon, authenticated, service_role;

-- A. Registro do que a equipe decidiu sobre quem marca. Sem telefone e sem texto livre.
-- Vence em 12 meses, mais que a janela das faltas: a linha 'liberou_faltas' é também o ponto de onde a conta recomeça.
CREATE TABLE private.brizu_registro_da_ficha (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  acao text NOT NULL CHECK (acao IN ('bloqueou', 'renovou', 'desbloqueou', 'liberou_faltas', 'cancelou_todos', 'marcou_de_novo')),
  quantos integer CHECK (quantos > 0),
  feito_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  feito_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_registro_da_ficha_idx ON private.brizu_registro_da_ficha (client_id, feito_em);
CREATE INDEX brizu_registro_da_ficha_por_idx ON private.brizu_registro_da_ficha (feito_por);
REVOKE ALL ON TABLE private.brizu_registro_da_ficha FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_registro_da_ficha IS
  'Brizu 3467: quem bloqueou, liberou ou cancelou tudo de um número, e quando. Vence em 12 meses (brizu_descartar_vencidos).';

SELECT pg_temp.trocar(
  'public.brizu_bloquear_ficha(uuid,text)',
$de$       AND (c.id = _client OR private.brizu_cadastro_fone_nacional(c.phone) = v_fone);
    RETURN public.brizu_bloqueio_da_ficha(_client);
$de$,
$para$       AND (c.id = _client OR private.brizu_cadastro_fone_nacional(c.phone) = v_fone);
    IF FOUND THEN
      INSERT INTO private.brizu_registro_da_ficha (client_id, acao, feito_por) VALUES (_client, 'desbloqueou', auth.uid());
    END IF;
    RETURN public.brizu_bloqueio_da_ficha(_client);
$para$);
SELECT pg_temp.trocar(
  'public.brizu_bloquear_ficha(uuid,text)',
$de$  INSERT INTO private.brizu_bloqueio_da_ficha AS b (client_id, motivo, bloqueado_por, vale_ate)
$de$,
$para$  INSERT INTO private.brizu_registro_da_ficha (client_id, acao, feito_por)
  VALUES (_client, CASE WHEN private.brizu_numero_bloqueado(v_loja, v_fone, _client) THEN 'renovou' ELSE 'bloqueou' END, auth.uid());
  INSERT INTO private.brizu_bloqueio_da_ficha AS b (client_id, motivo, bloqueado_por, vale_ate)
$para$);

-- as fichas do mesmo estabelecimento com o número desta, ela incluída
CREATE FUNCTION private.brizu_fichas_do_numero(_client uuid) RETURNS TABLE (ficha uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT d.id
    FROM public.clients c
    JOIN public.clients d ON d.shop_id = c.shop_id
     AND (d.id = c.id
          OR private.brizu_cadastro_fone_nacional(d.phone) = nullif(private.brizu_cadastro_fone_nacional(c.phone), ''))
   WHERE c.id = _client;
$$;
REVOKE ALL ON FUNCTION private.brizu_fichas_do_numero(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- B. Falta repetida: desligada até a dona ligar
CREATE TABLE private.brizu_regra_de_faltas (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  ligada boolean NOT NULL,
  limite smallint NOT NULL CHECK (limite BETWEEN 1 AND 5),
  mudada_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  mudada_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_regra_de_faltas_por_idx ON private.brizu_regra_de_faltas (mudada_por);
REVOKE ALL ON TABLE private.brizu_regra_de_faltas FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_regra_de_faltas IS
  'Brizu 3467: com quantas faltas a pessoa só marca sozinha pagando on-line. Sem linha, a regra está desligada.';

-- Falta desfeita volta o status do horário e sai da conta sozinha. A janela solta o número que trocou de dono.
-- _fone: todas as fichas do número; _ficha: só ela (quem entrou na conta não responde pelo telefone que digitou).
CREATE FUNCTION private.brizu_quando_faltou(_shop uuid, _fone text, _ficha uuid DEFAULT NULL) RETURNS SETOF timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH fichas AS (
    SELECT c.id FROM public.clients c
     WHERE c.shop_id = _shop
       AND (c.id = _ficha OR private.brizu_cadastro_fone_nacional(c.phone) = nullif(_fone, ''))),
  desde AS (
    SELECT greatest(now() - p.janela,
                    (SELECT max(r.feito_em) FROM private.brizu_registro_da_ficha r JOIN fichas f ON f.id = r.client_id
                      WHERE r.acao = 'liberou_faltas')) AS quando
      FROM private.brizu_faltas_padrao() p)
  SELECT a.starts_at
    FROM public.appointments a
    JOIN fichas f ON f.id = a.client_id
   CROSS JOIN desde d
   WHERE a.shop_id = _shop AND a.status = 'no_show' AND a.starts_at > d.quando
     -- quem atrasou ou não veio foi o profissional: a falta não é da pessoa (20261124003564)
     AND private.brizu_movido_pelo_atraso(a.id) IS NOT TRUE;
$$;
COMMENT ON FUNCTION private.brizu_quando_faltou(uuid, text, uuid) IS
  'Brizu 3467: os horários em que houve falta que ainda conta.';
REVOKE ALL ON FUNCTION private.brizu_quando_faltou(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_faltas_recentes(_shop uuid, _fone text, _ficha uuid DEFAULT NULL) RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT count(*)::integer FROM private.brizu_quando_faltou(_shop, _fone, _ficha)
$$;
REVOKE ALL ON FUNCTION private.brizu_faltas_recentes(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_faltou_demais(_shop uuid, _fone text, _ficha uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_regra_de_faltas g
     WHERE g.shop_id = _shop AND g.ligada AND private.brizu_faltas_recentes(_shop, _fone, _ficha) >= g.limite);
$$;
REVOKE ALL ON FUNCTION private.brizu_faltou_demais(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Quanto a página cobra on-line por uma reserva deste preço, em centavos; 0 = não cobra. A mesma conta segura o horário
-- para o pagamento e decide se quem faltou pode marcar.
CREATE FUNCTION private.brizu_cobranca_da_reserva(_shop uuid, _preco numeric) RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT CASE WHEN v.valor >= 50 THEN v.valor ELSE 0 END
      FROM public.tenant_payment_accounts t
     CROSS JOIN LATERAL (SELECT round(coalesce(_preco, 0) * 100)::bigint AS centavos) p
     CROSS JOIN LATERAL (
       SELECT least(p.centavos, CASE
                WHEN t.policy_type = 'FULL' THEN p.centavos
                WHEN t.deposit_value > 0 AND t.deposit_type = 'PERCENTAGE'
                  THEN round(p.centavos * least(t.deposit_value, 100) / 100)
                WHEN t.deposit_value > 0 AND t.deposit_type = 'FIXED' THEN round(t.deposit_value * 100)
                ELSE 0 END)::bigint AS valor) v
     WHERE t.shop_id = _shop
       AND t.policy_type IN ('FULL', 'DEPOSIT')
       AND t.stripe_status = 'ACTIVE'
       AND t.stripe_connected_account_id IS NOT NULL
       AND (t.card_enabled OR t.pix_enabled)
       -- a mesma condição de vender on-line que a reserva usa: sem ela, a página não cobra
       AND public.brizu_venda_online_liberada(t.shop_id)
     LIMIT 1), 0);
$$;
REVOKE ALL ON FUNCTION private.brizu_cobranca_da_reserva(uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$    SELECT t.policy_type, t.deposit_type, t.deposit_value INTO _conta
      FROM public.tenant_payment_accounts t
     WHERE t.shop_id = _shop_id
       AND t.policy_type IN ('FULL', 'DEPOSIT')
       AND t.stripe_status = 'ACTIVE'
       AND t.stripe_connected_account_id IS NOT NULL
       AND (t.card_enabled OR t.pix_enabled)
       AND public.brizu_venda_online_liberada(t.shop_id);

    IF FOUND THEN
      SELECT round(coalesce(a.price, 0) * 100) INTO _preco_centavos
        FROM public.appointments a WHERE a.id = _r.appointment_id;

      _valor := 0;
      IF _preco_centavos > 0 THEN
        IF _conta.policy_type = 'FULL' THEN
          _valor := _preco_centavos;
        ELSIF _conta.deposit_type IN ('PERCENTAGE', 'FIXED') AND _conta.deposit_value > 0 THEN
          _valor := CASE _conta.deposit_type
                      WHEN 'PERCENTAGE' THEN round(_preco_centavos * least(_conta.deposit_value, 100) / 100)
                      ELSE round(_conta.deposit_value * 100)
                    END;
          _valor := least(_valor, _preco_centavos);
        END IF;
      END IF;

      IF _valor >= 50 THEN
        UPDATE public.appointments a
           SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                             now() + interval '33 minutes')
         WHERE a.id = _r.appointment_id
           AND a.shop_id = _shop_id
           AND a.status = 'pending';
      END IF;
    END IF;
$de$,
$para$    -- 20261124003591: a conta do valor saiu para brizu_cobranca_da_reserva
    UPDATE public.appointments a
       SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                         now() + interval '33 minutes')
     WHERE a.id = _r.appointment_id
       AND a.shop_id = _shop_id
       AND a.status = 'pending'
       AND private.brizu_cobranca_da_reserva(_shop_id, a.price) > 0;
$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  _preco_centavos bigint;
  _valor bigint;
  _conta record;
$de$, '');
-- só a página abre a cobrança; pelas outras portas, quem faltou não teria como pagar
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
$de$,
$para$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  PERFORM set_config('brizu.reserva_pela_pagina', 'sim', true);
$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  PERFORM set_config('brizu.agendamento_conta', '', true);
$de$,
$para$  PERFORM set_config('brizu.agendamento_conta', '', true);
  PERFORM set_config('brizu.reserva_pela_pagina', '', true);
$para$);

-- A página responde o mesmo código do bloqueio, para a recusa não dizer que o número tem falta. No WhatsApp, o código que
-- já passa a conversa para a equipe.
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$de$  -- 20261124003436: quem entrou na conta, ou escreve$de$,
$para$  -- 20261124003591: falta repetida só marca pagando on-line
  IF NOT (coalesce(current_setting('brizu.reserva_pela_pagina', true), '') = 'sim'
          AND private.brizu_cobranca_da_reserva(_shop_id, _validation.authoritative_price) > 0)
     AND private.brizu_faltou_demais(_shop_id, CASE WHEN _conta_logada IS NULL THEN _fone END, (
           SELECT c.id FROM public.clients c WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada LIMIT 1)) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid,
      CASE WHEN coalesce(current_setting('brizu.reserva_pela_pagina', true), '') = 'sim'
           THEN 'numero_bloqueado' ELSE 'limite_do_numero' END;
    RETURN;
  END IF;

  -- 20261124003436: quem entrou na conta, ou escreve$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)',
$de$  SELECT * INTO _validation
$de$,
$para$  -- 20261124003591: esta porta não cobra on-line
  IF private.brizu_faltou_demais(_shop_id, NULL, _client_id) THEN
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
$para$  -- 20261124003591
  IF private.brizu_faltou_demais(_shop_id, (
       SELECT private.brizu_cadastro_fone_nacional(c.phone) FROM public.clients c WHERE c.id = _client_id), _client_id) THEN
    PERFORM private.brizu_limite_passa_para_a_equipe(
      (SELECT w.conversation_id FROM public.whatsapp_messages w WHERE w.id = _message_id), _shop_id);
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'limite_do_numero'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$para$);
-- o aviso é só para a equipe: a pessoa lê que a conversa foi encaminhada
SELECT pg_temp.trocar(
  'private.brizu_limite_passa_para_a_equipe(uuid,uuid)',
  $de$aviso_para_equipe = 'Quer marcar mais horários do que o limite por telefone. Combine com a pessoa.',$de$,
  $para$aviso_para_equipe = CASE
           WHEN private.brizu_faltou_demais(w.shop_id, private.brizu_cadastro_fone_nacional(w.phone), w.client_id)
             THEN 'Quer marcar, mas já faltou outras vezes. Combine com a pessoa e marque pela agenda.'
           ELSE 'Quer marcar mais horários do que o limite por telefone. Combine com a pessoa.' END,$para$);

-- NULL = quem pergunta não é da gerência
CREATE FUNCTION public.brizu_regra_de_faltas(_shop_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('ligada', coalesce(g.ligada, false), 'limite', coalesce(g.limite, p.limite),
                            'pode_mudar', public.brizu_dona_da_loja(_shop_id, auth.uid()),
                            'mudada_em', g.mudada_em)
    FROM private.brizu_faltas_padrao() p
    LEFT JOIN private.brizu_regra_de_faltas g ON g.shop_id = _shop_id
   WHERE auth.uid() IS NOT NULL AND public.brizu_gerencia_da_loja(_shop_id, auth.uid()) IS TRUE;
$$;
COMMENT ON FUNCTION public.brizu_regra_de_faltas(uuid) IS
  'Brizu 3467: a regra de faltas do estabelecimento. Dona, sócia, administração e gerência leem; só dona e sócia mudam.';
REVOKE ALL ON FUNCTION public.brizu_regra_de_faltas(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_regra_de_faltas(uuid) TO authenticated;

CREATE FUNCTION public.brizu_mudar_regra_de_faltas(_shop_id uuid, _ligada boolean, _limite integer) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_read_only';
  END IF;
  INSERT INTO private.brizu_regra_de_faltas AS g (shop_id, ligada, limite, mudada_por)
  VALUES (_shop_id, _ligada, _limite, auth.uid())
  ON CONFLICT (shop_id) DO UPDATE
    SET ligada = EXCLUDED.ligada, limite = EXCLUDED.limite, mudada_por = EXCLUDED.mudada_por, mudada_em = now();
  RETURN public.brizu_regra_de_faltas(_shop_id);
END $$;
COMMENT ON FUNCTION public.brizu_mudar_regra_de_faltas(uuid, boolean, integer) IS
  'Brizu 3467: liga, desliga ou muda o limite de faltas. Só dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_mudar_regra_de_faltas(uuid, boolean, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mudar_regra_de_faltas(uuid, boolean, integer) TO authenticated;

-- C. O que a ficha mostra. A recepção vê as faltas e se a pessoa marca sozinha; horários, registro e botões são da gerência
CREATE FUNCTION private.brizu_horarios_do_numero(_client uuid)
RETURNS TABLE (id uuid, inicio timestamptz, servico text, profissional text, pagamento boolean, de text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT a.id, a.starts_at, s.name, p.name,
         -- pago, ou com cobrança que ainda pode entrar: devolver dinheiro é decisão à parte, um a um
         coalesce(a.payment_hold_until > now(), false)
           OR EXISTS (SELECT 1 FROM public.customer_payments c
                       WHERE c.appointment_id = a.id AND c.status NOT IN ('FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED')),
         -- mãe e filha com o mesmo telefone: a lista diz de quem é o horário que não é desta ficha
         (SELECT k.name FROM public.clients k WHERE k.id = f.ficha AND k.id <> _client)
    FROM private.brizu_fichas_do_numero(_client) f
    JOIN public.appointments a ON a.client_id = f.ficha
    LEFT JOIN public.services s ON s.id = a.service_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id
   WHERE a.status IN ('pending', 'confirmed') AND a.starts_at > now();
$$;
REVOKE ALL ON FUNCTION private.brizu_horarios_do_numero(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o que saiu junto, para marcar de novo; a linha vence com o prazo da volta
CREATE TABLE private.brizu_cancelados_juntos (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments(id) ON DELETE CASCADE,
  lote uuid NOT NULL,
  cancelado_em timestamptz NOT NULL DEFAULT now(),
  -- apagado o horário novo, a linha sai junto: SET NULL deixaria marcar de novo outra vez
  novo_id uuid REFERENCES public.appointments(id) ON DELETE CASCADE
);
CREATE INDEX brizu_cancelados_juntos_lote_idx ON private.brizu_cancelados_juntos (lote);
CREATE INDEX brizu_cancelados_juntos_novo_idx ON private.brizu_cancelados_juntos (novo_id);
REVOKE ALL ON TABLE private.brizu_cancelados_juntos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_cancelados_juntos IS
  'Brizu 3467: horários cancelados de uma vez pela ficha, para "Marcar de novo". Vencidos, saem em brizu_descartar_vencidos.';

CREATE FUNCTION public.brizu_marcacao_da_ficha(_client uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
           'faltas', private.brizu_faltas_recentes(c.shop_id, private.brizu_cadastro_fone_nacional(c.phone), c.id),
           'barrada', private.brizu_faltou_demais(c.shop_id, private.brizu_cadastro_fone_nacional(c.phone), c.id),
           'pode_mudar', g.gerencia)
         || CASE WHEN NOT g.gerencia THEN '{}'::jsonb ELSE jsonb_build_object(
           -- a gestão vê de quando são, para entender e liberar (podem ser de quem usava o número antes)
           'faltou_em', coalesce((
             SELECT jsonb_agg(q ORDER BY q)
               FROM private.brizu_quando_faltou(c.shop_id, private.brizu_cadastro_fone_nacional(c.phone), c.id) AS q), '[]'::jsonb),
           'horarios', coalesce((
             SELECT jsonb_agg(jsonb_build_object('id', h.id, 'inicio', h.inicio, 'servico', h.servico,
                                                 'profissional', h.profissional, 'pagamento', h.pagamento, 'de', h.de) ORDER BY h.inicio, h.id)
               FROM private.brizu_horarios_do_numero(c.id) h), '[]'::jsonb),
           -- depois de uma troca de fuso a hora antiga não vale: a tela diz por que não dá para marcar de novo
           'volta_encerrada_pelo_fuso', EXISTS (
             SELECT 1 FROM private.brizu_cancelados_juntos j
               JOIN public.appointments a ON a.id = j.appointment_id
               JOIN private.brizu_fichas_do_numero(c.id) f ON f.ficha = a.client_id
              WHERE j.novo_id IS NULL AND j.cancelado_em > now() - p.volta AND a.starts_at > now()
                AND private.brizu_fuso_trocado_desde(c.shop_id, j.cancelado_em)),
           'volta', (
             SELECT jsonb_build_object('lote', j.lote, 'quantos', count(*), 'ate', min(j.cancelado_em) + p.volta)
               FROM private.brizu_cancelados_juntos j
               JOIN public.appointments a ON a.id = j.appointment_id
               JOIN private.brizu_fichas_do_numero(c.id) f ON f.ficha = a.client_id
              WHERE j.novo_id IS NULL AND j.cancelado_em > now() - p.volta AND a.starts_at > now()
                AND NOT private.brizu_fuso_trocado_desde(c.shop_id, j.cancelado_em)
              GROUP BY j.lote ORDER BY min(j.cancelado_em) DESC LIMIT 1),
           'registro', coalesce((
             SELECT jsonb_agg(jsonb_build_object('acao', r.acao, 'quantos', r.quantos, 'em', r.feito_em,
                                                 'quem', coalesce(nullif(btrim(u.full_name), ''), 'Equipe')) ORDER BY r.id DESC)
               FROM (SELECT x.* FROM private.brizu_registro_da_ficha x
                      WHERE x.client_id = c.id ORDER BY x.id DESC LIMIT 20) r
               LEFT JOIN public.profiles u ON u.id = r.feito_por), '[]'::jsonb)) END
    FROM public.clients c
   CROSS JOIN LATERAL (SELECT public.brizu_gerencia_da_loja(c.shop_id, auth.uid()) IS TRUE AS gerencia) g
   CROSS JOIN private.brizu_faltas_padrao() p
   WHERE c.id = _client AND c.anonimizada_em IS NULL
     AND auth.uid() IS NOT NULL AND public.is_shop_staff(c.shop_id, auth.uid()) IS TRUE;
$$;
COMMENT ON FUNCTION public.brizu_marcacao_da_ficha(uuid) IS
  'Brizu 3467: faltas do número e se ele ainda marca sozinho. Horários em aberto, volta e registro só para a gerência. NULL = quem pergunta não é da equipe que edita a ficha.';
REVOKE ALL ON FUNCTION public.brizu_marcacao_da_ficha(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_marcacao_da_ficha(uuid) TO authenticated;

CREATE FUNCTION private.brizu_loja_da_gerencia(_client uuid) RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT c.shop_id INTO v_loja FROM public.clients c WHERE c.id = _client AND c.anonimizada_em IS NULL;
  -- ficha que não existe e ficha de outro estabelecimento respondem igual
  IF auth.uid() IS NULL OR public.brizu_gerencia_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  RETURN v_loja;
END $$;
REVOKE ALL ON FUNCTION private.brizu_loja_da_gerencia(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a conta de faltas do número recomeça agora
CREATE FUNCTION public.brizu_liberar_faltas(_client uuid) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM private.brizu_loja_da_gerencia(_client);
  INSERT INTO private.brizu_registro_da_ficha (client_id, acao, feito_por)
  SELECT f.ficha, 'liberou_faltas', auth.uid() FROM private.brizu_fichas_do_numero(_client) f;
  RETURN public.brizu_marcacao_da_ficha(_client);
END $$;
COMMENT ON FUNCTION public.brizu_liberar_faltas(uuid) IS
  'Brizu 3467: as faltas até agora deixam de contar para este número. Dona, sócia, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_liberar_faltas(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_faltas(uuid) TO authenticated;

-- _horarios é a lista que a pessoa viu e confirmou: se ela mudou, nada é cancelado
CREATE FUNCTION public.brizu_cancelar_do_numero(
  _client uuid, _horarios uuid[], _avisar boolean, _motivo_do_bloqueio text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja constant uuid := private.brizu_loja_da_gerencia(_client);
  v_agora uuid[];
  v_primeiro uuid;
BEGIN
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_read_only';
  END IF;
  PERFORM 1 FROM public.appointments a
    WHERE a.client_id IN (SELECT f.ficha FROM private.brizu_fichas_do_numero(_client) f)
      AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
    ORDER BY a.id FOR UPDATE;
  SELECT array_agg(h.id ORDER BY h.id) INTO v_agora FROM private.brizu_horarios_do_numero(_client) h WHERE NOT h.pagamento;
  IF v_agora IS DISTINCT FROM (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(_horarios) x) OR v_agora IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'lista_mudou');
  END IF;

  -- um aviso só, com todos os horários: o gatilho mandaria um por horário
  PERFORM set_config('brizu.avisar_cliente', 'off', true);
  UPDATE public.appointments SET status = 'canceled', cancelled_at = now(), cancelled_by = auth.uid(), updated_at = now()
   WHERE id = ANY (v_agora);
  PERFORM set_config('brizu.avisar_cliente', '', true);

  INSERT INTO private.brizu_cancelados_juntos (appointment_id, lote)
  SELECT x, l.lote FROM unnest(v_agora) x CROSS JOIN (SELECT gen_random_uuid() AS lote) l;
  INSERT INTO private.brizu_registro_da_ficha (client_id, acao, quantos, feito_por)
  SELECT a.client_id, 'cancelou_todos', count(*), auth.uid()
    FROM public.appointments a WHERE a.id = ANY (v_agora) GROUP BY a.client_id;

  IF _avisar IS TRUE THEN
    SELECT a.id INTO v_primeiro FROM public.appointments a WHERE a.id = ANY (v_agora) ORDER BY a.starts_at, a.id LIMIT 1;
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
    SELECT e.tenant_id, e.id, e.event_type, e.aggregate_id, 'whatsapp', 'PENDING',
           jsonb_build_object('appointment_id', a.id, 'shop_id', a.shop_id, 'client_id', a.client_id,
                              'starts_at', a.starts_at, 'status', a.status,
                              'horarios', (SELECT jsonb_agg(b.starts_at ORDER BY b.starts_at)
                                             FROM public.appointments b WHERE b.id = ANY (v_agora)))
      FROM public.appointments a
      JOIN public.domain_events e ON e.aggregate_id = a.id AND e.event_type = 'APPOINTMENT_STATUS_CHANGED'
     WHERE a.id = v_primeiro
     ORDER BY e.version DESC, e.created_at DESC LIMIT 1;
  END IF;
  IF _motivo_do_bloqueio IS NOT NULL THEN
    PERFORM public.brizu_bloquear_ficha(_client, _motivo_do_bloqueio);
  END IF;
  RETURN jsonb_build_object('ok', true, 'cancelados', cardinality(v_agora));
END $$;
COMMENT ON FUNCTION public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text) IS
  'Brizu 3467: cancela de uma vez os horários em aberto do número, menos os que têm pagamento on-line. Dona, sócia, administração e gerência; vale com o plano vencido.';
REVOKE ALL ON FUNCTION public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text) TO authenticated;

-- Horário cancelado não reabre: nasce um novo, pela mesma reserva da equipe, se a vaga ainda estiver livre
CREATE FUNCTION public.brizu_marcar_de_novo(_client uuid, _lote uuid) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja constant uuid := private.brizu_loja_da_gerencia(_client);
  r record;
  v_novo uuid;
  v_erro text;
  j jsonb;
  v_novos uuid[] := '{}';
  v_falhas jsonb := '[]'::jsonb;
BEGIN
  -- dois toques no botão: o segundo espera e não acha mais nada para marcar
  PERFORM 1 FROM private.brizu_cancelados_juntos c WHERE c.lote = _lote ORDER BY c.appointment_id FOR UPDATE;
  FOR r IN
    SELECT a.*, s.name AS servico,
           (SELECT (h.detalhes ->> 'client_package_id')::uuid FROM public.appointment_status_history h
             WHERE h.appointment_id = a.id AND h.evento = 'pacote_estorno'
               AND (h.detalhes ->> 'devolvida')::boolean LIMIT 1) AS pacote,
           EXISTS (SELECT 1 FROM public.appointment_status_history h
                    WHERE h.appointment_id = a.id AND h.evento = 'pacote') AS usava_pacote
      FROM private.brizu_cancelados_juntos c
      JOIN public.appointments a ON a.id = c.appointment_id
      LEFT JOIN public.services s ON s.id = a.service_id
     CROSS JOIN private.brizu_faltas_padrao() p
     WHERE c.lote = _lote AND c.novo_id IS NULL AND c.cancelado_em > now() - p.volta
       AND a.starts_at > now() AND a.shop_id = v_loja
       AND NOT private.brizu_fuso_trocado_desde(v_loja, c.cancelado_em)
       AND a.client_id IN (SELECT f.ficha FROM private.brizu_fichas_do_numero(_client) f)
     ORDER BY a.starts_at, a.id
  LOOP
    v_novo := NULL;
    IF r.pacote IS NOT NULL THEN
      j := public.brizu_agendar_com_pacote(r.shop_id, r.professional_id, r.service_id, r.client_id, r.starts_at, r.ends_at,
                                           r.pacote, false, true);
      v_novo := (j ->> 'appointment_id')::uuid;
      v_erro := j ->> 'code';
    ELSIF r.usava_pacote THEN
      -- a sessão não voltou ao pacote: marcar aqui daria o atendimento de graça
      v_erro := 'pacote';
    ELSE
      SELECT b.appointment_id, b.error INTO v_novo, v_erro
        FROM public.book_appointment_admin(r.shop_id, r.professional_id, r.service_id, r.client_id, r.starts_at, r.ends_at,
                                           r.price, r.notes, false, true) b;
    END IF;
    IF v_novo IS NULL THEN
      v_falhas := v_falhas || jsonb_build_object('inicio', r.starts_at, 'servico', r.servico,
        'ocupado', coalesce(v_erro IN ('slot_taken', 'blocked', 'horario_reservado_pagamento', 'conflito_google'), false));
      CONTINUE;
    END IF;
    -- quem marcou continua vendo o horário, e o nome de quem vai ser atendido volta com a confirmação que já existia
    UPDATE public.appointments a
       SET agendado_por = r.agendado_por,
           atendido_nome = r.atendido_nome,
           atendido_id = (SELECT t.id FROM public.atendidos_da_ficha t WHERE t.id = r.atendido_id AND t.archived_at IS NULL),
           atendido_declaracao_em = r.atendido_declaracao_em,
           atendido_declaracao_versao = r.atendido_declaracao_versao
     WHERE a.id = v_novo;
    UPDATE private.brizu_cancelados_juntos c SET novo_id = v_novo WHERE c.appointment_id = r.id;
    v_novos := v_novos || v_novo;
  END LOOP;
  INSERT INTO private.brizu_registro_da_ficha (client_id, acao, quantos, feito_por)
  SELECT a.client_id, 'marcou_de_novo', count(*), auth.uid()
    FROM public.appointments a WHERE a.id = ANY (v_novos) GROUP BY a.client_id;
  RETURN jsonb_build_object('marcados', cardinality(v_novos), 'falhas', v_falhas);
END $$;
COMMENT ON FUNCTION public.brizu_marcar_de_novo(uuid, uuid) IS
  'Brizu 3467: marca de novo, por 24 horas, o que foi cancelado junto e ainda tem a vaga livre. Dona, sócia, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_marcar_de_novo(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_marcar_de_novo(uuid, uuid) TO authenticated;

-- D. LGPD: o registro sai com a anonimização, vai na cópia do titular e vence
SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
  '(''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),',
  '(''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),
    (''private.brizu_registro_da_ficha'', ''client_id'', ''apagar''),');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$de$           'bloqueio_para_marcar', CASE WHEN$de$,
$para$           'decisoes_sobre_marcar', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN (
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('acao', r.acao, 'em', r.feito_em) ORDER BY r.id)
               FROM private.brizu_registro_da_ficha AS r WHERE r.client_id = c.id) END,
           'bloqueio_para_marcar', CASE WHEN$para$);
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  'você pode pedir revisão à loja.''',
  'você pode pedir revisão à loja. "decisoes_sobre_marcar" = quando o estabelecimento bloqueou, liberou ou cancelou os seus horários de uma vez.''');
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  'DELETE FROM private.brizu_bloqueio_da_ficha WHERE client_id = v_ficha.id;',
  'DELETE FROM private.brizu_bloqueio_da_ficha WHERE client_id = v_ficha.id;
    DELETE FROM private.brizu_registro_da_ficha WHERE client_id = v_ficha.id;');
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),',
  '(''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),
      (''private.brizu_registro_da_ficha'', ''feito_em < pg_catalog.now() - interval ''''12 months''''''),
      (''private.brizu_cancelados_juntos'', ''cancelado_em < pg_catalog.now() - interval ''''2 days''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
