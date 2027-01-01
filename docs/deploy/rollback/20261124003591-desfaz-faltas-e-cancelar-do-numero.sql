-- Antes do da 20261124003548: as funções daqui chamam a da troca de fuso.
-- Desfaz 20261124003591. Primeiro o app: a ficha e a tela de Proteção chamam as funções daqui, e "Marcar de novo" some.
-- Quem faltou volta a marcar sozinho. Perdem-se a regra de cada estabelecimento e o registro de quem bloqueou, liberou ou
-- cancelou; os horários cancelados e os marcados de novo ficam como estão. O bloqueio e o teto da 3436 continuam valendo.
-- Depois, regere a ACL do corte: o roteiro atual cita as funções que saem daqui.
BEGIN;
SET LOCAL lock_timeout = '10s';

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

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
'(''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),
      (''private.brizu_registro_da_ficha'', ''feito_em < pg_catalog.now() - interval ''''12 months''''''),
      (''private.brizu_cancelados_juntos'', ''cancelado_em < pg_catalog.now() - interval ''''2 days''''''),',
'(''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
'você pode pedir revisão à loja. "decisoes_sobre_marcar" = quando o estabelecimento bloqueou, liberou ou cancelou os seus horários de uma vez.''',
'você pode pedir revisão à loja.''');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$para$           'decisoes_sobre_marcar', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN (
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('acao', r.acao, 'em', r.feito_em) ORDER BY r.id)
               FROM private.brizu_registro_da_ficha AS r WHERE r.client_id = c.id) END,
           'bloqueio_para_marcar', CASE WHEN$para$,
$de$           'bloqueio_para_marcar', CASE WHEN$de$);

SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
'(''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),
    (''private.brizu_registro_da_ficha'', ''client_id'', ''apagar''),',
'(''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),');

SELECT pg_temp.trocar(
  'private.brizu_limite_passa_para_a_equipe(uuid,uuid)',
$para$aviso_para_equipe = CASE
           WHEN private.brizu_faltou_demais(w.shop_id, private.brizu_cadastro_fone_nacional(w.phone), w.client_id)
             THEN 'Quer marcar, mas já faltou outras vezes. Combine com a pessoa e marque pela agenda.'
           ELSE 'Quer marcar mais horários do que o limite por telefone. Combine com a pessoa.' END,$para$,
$de$aviso_para_equipe = 'Quer marcar mais horários do que o limite por telefone. Combine com a pessoa.',$de$);

SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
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
$para$,
$de$  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)',
$para$  -- 20261124003591: esta porta não cobra on-line
  IF private.brizu_faltou_demais(_shop_id, NULL, _client_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'numero_bloqueado'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
$para$,
$de$  SELECT * INTO _validation
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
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

  -- 20261124003436: quem entrou na conta, ou escreve$para$,
$de$  -- 20261124003436: quem entrou na conta, ou escreve$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$  PERFORM set_config('brizu.agendamento_conta', '', true);
  PERFORM set_config('brizu.reserva_pela_pagina', '', true);
$para$,
$de$  PERFORM set_config('brizu.agendamento_conta', '', true);
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  PERFORM set_config('brizu.reserva_pela_pagina', 'sim', true);
$para$,
$de$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$x$  _repeticao boolean := false;
$x$,
$y$  _repeticao boolean := false;
  _preco_centavos bigint;
  _valor bigint;
  _conta record;
$y$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$    -- 20261124003591: a conta do valor saiu para brizu_cobranca_da_reserva
    UPDATE public.appointments a
       SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                         now() + interval '33 minutes')
     WHERE a.id = _r.appointment_id
       AND a.shop_id = _shop_id
       AND a.status = 'pending'
       AND private.brizu_cobranca_da_reserva(_shop_id, a.price) > 0;
$para$,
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
$de$);

SELECT pg_temp.trocar(
  'public.brizu_bloquear_ficha(uuid,text)',
$para$  INSERT INTO private.brizu_registro_da_ficha (client_id, acao, feito_por)
  VALUES (_client, CASE WHEN private.brizu_numero_bloqueado(v_loja, v_fone, _client) THEN 'renovou' ELSE 'bloqueou' END, auth.uid());
  INSERT INTO private.brizu_bloqueio_da_ficha AS b (client_id, motivo, bloqueado_por, vale_ate)
$para$,
$de$  INSERT INTO private.brizu_bloqueio_da_ficha AS b (client_id, motivo, bloqueado_por, vale_ate)
$de$);

SELECT pg_temp.trocar(
  'public.brizu_bloquear_ficha(uuid,text)',
$para$       AND (c.id = _client OR private.brizu_cadastro_fone_nacional(c.phone) = v_fone);
    IF FOUND THEN
      INSERT INTO private.brizu_registro_da_ficha (client_id, acao, feito_por) VALUES (_client, 'desbloqueou', auth.uid());
    END IF;
    RETURN public.brizu_bloqueio_da_ficha(_client);
$para$,
$de$       AND (c.id = _client OR private.brizu_cadastro_fone_nacional(c.phone) = v_fone);
    RETURN public.brizu_bloqueio_da_ficha(_client);
$de$);

DROP FUNCTION public.brizu_marcar_de_novo(uuid, uuid);
DROP FUNCTION public.brizu_cancelar_do_numero(uuid, uuid[], boolean, text);
DROP FUNCTION public.brizu_liberar_faltas(uuid);
DROP FUNCTION public.brizu_marcacao_da_ficha(uuid);
DROP FUNCTION public.brizu_mudar_regra_de_faltas(uuid, boolean, integer);
DROP FUNCTION public.brizu_regra_de_faltas(uuid);
DROP FUNCTION private.brizu_loja_da_gerencia(uuid);
DROP FUNCTION private.brizu_horarios_do_numero(uuid);
DROP FUNCTION private.brizu_cobranca_da_reserva(uuid, numeric);
DROP FUNCTION private.brizu_faltou_demais(uuid, text, uuid);
DROP FUNCTION private.brizu_faltas_recentes(uuid, text, uuid);
DROP FUNCTION private.brizu_quando_faltou(uuid, text, uuid);
DROP FUNCTION private.brizu_fichas_do_numero(uuid);
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  '
    DELETE FROM private.brizu_registro_da_ficha WHERE client_id = v_ficha.id;',
  '');
DROP TABLE private.brizu_cancelados_juntos;
DROP TABLE private.brizu_regra_de_faltas;
DROP TABLE private.brizu_registro_da_ficha;
DROP FUNCTION private.brizu_faltas_padrao();

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
