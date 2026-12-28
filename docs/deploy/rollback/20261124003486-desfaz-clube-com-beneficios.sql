-- Rollback da 20261124003486 (clube de assinatura do cliente). Volte o app ANTES: Clubes, Pacotes do cliente e Comissões leem
-- o que sai aqui. PARA se algum cliente ainda tem período pago pela frente: encerre e devolva pela tela antes, ou ele perde o
-- que pagou (o encerrado na hora não conta: o benefício dele já parou, com ou sem devolução). Os períodos e os usos SÃO APAGADOS: guarde antes, se precisar:
--   \copy private.periodos_do_clube to 'periodos-do-clube.csv' csv header
--   \copy private.usos_do_clube to 'usos-do-clube.csv' csv header
-- As receitas, as devoluções e as comissões ficam. Atendimento coberto e ainda não concluído volta ao preço que tinha.
-- Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

LOCK TABLE private.periodos_do_clube, private.usos_do_clube IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_pagos bigint;
BEGIN
  SELECT count(DISTINCT s.id) INTO v_pagos
    FROM public.subscriptions s JOIN private.periodos_do_clube p ON p.subscription_id = s.id
   WHERE s.status <> 'canceled' AND p.fim > private.brizu_dia_da_loja(s.shop_id, now());
  IF v_pagos > 0 THEN
    RAISE EXCEPTION 'há % clube(s) com período pago pela frente: encerre e devolva antes de desfazer', v_pagos;
  END IF;
END $$;

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$'cancelada_em', sb.canceled_at,
           'clube', private.brizu_extrato_do_clube(sb.id))$de$,
  $para$'cancelada_em', sb.canceled_at)$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  $de$'clube', CASE WHEN p.subscription_id IS NOT NULL THEN jsonb_build_object(
                   'nome', (SELECT cl.plan_name FROM public.subscriptions cl WHERE cl.id = p.subscription_id),
                   'base_centavos', p.base_centavos,
                   'percentual', p.percentual) END,
                 'desfeita', p.desfeita_em IS NOT NULL$de$,
  $para$'desfeita', p.desfeita_em IS NOT NULL$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  $de$c.client_package_id, c.sessao_do_pacote, c.subscription_id, $de$,
  $para$c.client_package_id, c.sessao_do_pacote, $para$);
SELECT pg_temp.trocar('private.brizu_realizado_no_mes(uuid, date, uuid)',
  $de$THEN coalesce(private.brizu_valor_da_sessao(s.client_package_id, s.numero),
             (SELECT u.base_centavos FROM private.usos_do_clube u WHERE u.appointment_id = a.id)) END AS sessao$de$,
  $para$THEN private.brizu_valor_da_sessao(s.client_package_id, s.numero) END AS sessao$para$);
SELECT pg_temp.trocar('public.brizu_clientes_com_clube(uuid, uuid[])',
  $de$AND s.status = 'active'
       AND private.brizu_situacao_do_clube(s, private.brizu_dia_da_loja(_shop_id, statement_timestamp()))
           IN ('em_dia', 'nao_renova', 'atrasado');$de$,
  $para$AND s.status = 'active';$para$);
SELECT pg_temp.trocar('public.brizu_abrir_comanda_do_atendimento(uuid, uuid)',
  $de$v_preco := CASE WHEN private.brizu_clube_na_comanda(a.id) THEN 0 ELSE round(a.price * 100)::integer END;$de$,
  $para$v_preco := round(a.price * 100)::integer;$para$);

DROP TRIGGER zz_clube_no_atendimento ON public.appointments;
DROP TRIGGER zz_comissao_do_clube ON public.appointments;
DROP TRIGGER subscription_plans_beneficios ON public.subscription_plans;
DROP TRIGGER brizu_receita_do_clube_so_servidor ON public.finance_entries;
UPDATE public.appointments a SET price = u.preco
  FROM private.usos_do_clube u WHERE u.appointment_id = a.id AND a.status IN ('pending', 'confirmed');
UPDATE public.subscriptions SET status = 'canceled', canceled_at = now() WHERE ancora IS NOT NULL AND status <> 'canceled';

DROP FUNCTION public.brizu_incluir_no_clube(uuid, uuid, uuid, text, uuid);
DROP FUNCTION public.brizu_receber_clube(uuid, text, date, uuid);
DROP FUNCTION public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid);
DROP FUNCTION public.brizu_clubes_do_estabelecimento(uuid);
DROP FUNCTION public.brizu_servico_do_clube_na_comanda(uuid, uuid);
DROP FUNCTION public.brizu_meus_clubes();
DROP FUNCTION private.brizu_extrato_do_clube(uuid);
DROP FUNCTION private.brizu_pagos_a_devolver_do_clube(uuid, date);
DROP FUNCTION private.brizu_devolvivel_do_clube(uuid, date);
DROP FUNCTION private.brizu_clube_aceita_receber(uuid);
DROP FUNCTION private.brizu_receber_periodo(public.subscriptions, text, uuid);
DROP FUNCTION private.brizu_comissao_segue_o_clube();
DROP FUNCTION private.brizu_clube_na_comanda(uuid);
DROP FUNCTION private.brizu_clube_no_atendimento();
DROP FUNCTION private.brizu_usar_o_clube(public.appointments);
DROP FUNCTION private.brizu_valorar_periodo_do_clube(public.subscriptions, integer);
DROP FUNCTION private.brizu_saldo_do_clube(public.subscriptions, date);
DROP FUNCTION private.brizu_periodo_do_dia(uuid, date);
DROP FUNCTION private.brizu_situacao_do_clube(public.subscriptions, date);
DROP FUNCTION private.brizu_clube_pago_ate(uuid);
DROP FUNCTION private.brizu_fim_do_periodo(date, text, integer);
DROP FUNCTION private.brizu_beneficios_do_clube();
DROP FUNCTION private.brizu_receita_do_clube_so_servidor();
ALTER TABLE public.commissions DROP COLUMN subscription_id;
ALTER TABLE public.finance_entries DROP COLUMN clube_periodo_id;
DROP TABLE private.valores_do_uso_do_clube;
DROP TABLE private.usos_do_clube;
DROP TABLE private.periodos_do_clube;
ALTER TABLE public.subscriptions DROP COLUMN encerramento_cents, DROP COLUMN encerramento_id, DROP COLUMN acaba_em, DROP COLUMN ancora;

-- sem isto, o próximo push acha que a migração já está aplicada
DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003486';
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
