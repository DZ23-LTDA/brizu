-- Item 1.306: o que a equipe e o cliente escrevem não chega à sessão de suporte (20261124003453).
-- O que era: a política deixava o suporte ler a linha inteira destas tabelas, e nelas há texto livre: descrição de lançamento,
-- motivo de devolução e de falta, título e detalhe de bloqueio, observação de fornecedor e o comentário da pesquisa.
-- O que passa a ser:
--   * 11 tabelas saem da leitura do suporte. Nenhuma tela que ele abre depende delas, fora os bloqueios. Da lista saem também
--     financial_ledger_entries e payment_refunds, que a API já não lê (20261124003371);
--   * os bloqueios vêm por public.brizu_bloqueios_para_o_suporte: quando, de quem, se repete e se é feriado oficial;
--   * das faltas saem só as três colunas de texto. Nenhuma tela as lê pela tabela, de nenhum papel.
-- Para quem não é suporte nada muda: a política do suporte continua verdadeira para a sessão comum.
-- Depois da 20261124003453 e da 20261124003574. App e migração na mesma janela, com o app parado (roteiro, item 1.306).
-- Prova: tests/sql/textos-fora-do-suporte.sql e tests/sql/suporte-texto-livre-tem-decisao.sql.
-- Rollback: docs/deploy/rollback/20261124003578-desfaz-textos-fora-do-suporte.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: para sem mudar nada
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

CREATE FUNCTION public.brizu_bloqueios_para_o_suporte(_shop_id uuid)
RETURNS TABLE (id uuid, professional_id uuid, profissional text, starts_at timestamptz, ends_at timestamptz,
               serie_id uuid, dia_da_semana smallint, inicio time, fim time, vale_ate date, feriado date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF NOT private.brizu_em_suporte() OR NOT public.is_shop_member(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT b.id, b.professional_id, p.name, b.starts_at, b.ends_at,
           b.serie_id, s.dia_da_semana, s.inicio, s.fim, s.vale_ate,
           -- a data sai da lista oficial, nunca do texto: só a marca exata que brizu_definir_dias_fechados grava encontra uma
           CASE WHEN b.professional_id IS NULL AND b.reason LIKE 'feriado\_nacional:%' THEN (
             SELECT f.dia
               FROM public.brizu_feriados_nacionais(extract(year FROM b.starts_at AT TIME ZONE 'UTC')::integer) AS f(dia)
              WHERE b.reason = 'feriado_nacional:' || to_char(f.dia, 'YYYY-MM-DD')) END
      FROM public.barber_schedule_blocks AS b
      LEFT JOIN public.professionals AS p ON p.id = b.professional_id
      LEFT JOIN public.brizu_bloqueios_semanais AS s ON s.id = b.serie_id
     WHERE b.shop_id = _shop_id;
END;
$fn$;
COMMENT ON FUNCTION public.brizu_bloqueios_para_o_suporte(uuid) IS
  'Os bloqueios da agenda para a sessão de suporte: quando, de quem, se repete e o feriado oficial, sem título nem detalhe. Só responde ao suporte, no estabelecimento escolhido.';
REVOKE ALL ON FUNCTION public.brizu_bloqueios_para_o_suporte(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_bloqueios_para_o_suporte(uuid) TO authenticated;

-- 1) a lista do que o suporte lê e chama
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'barber_schedule_blocks', 'barber_waiting_list',
      'brizu_bloqueios_semanais', 'business_hours'$de$,
$para$'barber_waiting_list',
      'business_hours'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'automations', 'equipment', 'feature_flags'$de$,
$para$'automations', 'feature_flags'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'shop_reviews', 'suppliers', 'support_departments'$de$,
$para$'shop_reviews', 'support_departments'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'client_group_members', 'client_groups', 'client_packages'$de$,
$para$'client_group_members', 'client_packages'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'loyalty_accounts', 'loyalty_redemptions', 'loyalty_rewards', 'loyalty_transactions', 'nps_responses',$de$,
$para$'loyalty_accounts', 'loyalty_rewards',$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'referrals', 'review_notifications', 'whatsapp_auto_replies'$de$,
$para$'referrals', 'whatsapp_auto_replies'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'finance_categories', 'finance_entries',
      'financial_ledger_entries', 'no_show_rules', 'payment_refunds', 'payment_settlements', 'pix_charges', 'stock_movements',$de$,
$para$'finance_categories',
      'no_show_rules', 'payment_settlements', 'pix_charges',$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$      'brizu_turnos_do_caixa'
$de$,
$para$      'brizu_turnos_do_caixa',
      -- os bloqueios da agenda: quando e de quem, sem o que a equipe escreveu
      'brizu_bloqueios_para_o_suporte'
$para$);

-- 2) a política de cada uma é refeita pela lista nova: fora dela, a tabela nasce fechada
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['barber_schedule_blocks', 'brizu_bloqueios_semanais', 'client_groups', 'equipment', 'finance_entries',
                           'loyalty_redemptions', 'loyalty_transactions', 'nps_responses', 'review_notifications',
                           'stock_movements', 'suppliers'] LOOP
    EXECUTE pg_catalog.format('DROP POLICY brizu_no_suporte ON public.%I', t);
  END LOOP;
END $$;
SELECT private.brizu_suporte_fechar_tabelas();

-- 3) as faltas: tirar o SELECT da tabela leva junto os de coluna
REVOKE SELECT ON TABLE public.barber_no_show_events FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  v_colunas text;
BEGIN
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.barber_no_show_events'::pg_catalog.regclass
     AND a.attnum > 0 AND NOT a.attisdropped AND a.attname NOT IN ('reason', 'notes', 'motivo_desfeita');
  EXECUTE pg_catalog.format('GRANT SELECT (%s) ON TABLE public.barber_no_show_events TO authenticated', v_colunas);
END $$;
COMMENT ON TABLE public.barber_no_show_events IS
  'As faltas. reason, notes e motivo_desfeita são texto da equipe e ficam fora da API. Coluna nova nesta tabela precisa de GRANT SELECT próprio.';
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
