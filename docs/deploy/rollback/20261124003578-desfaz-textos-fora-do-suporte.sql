-- Desfaz 20261124003578 (textos livres fora do suporte). Com o app parado, na mesma janela em que ele volta, ANTES do da 003574.
-- Encerra toda sessão de suporte aberta: os textos voltam a sair pelas tabelas, inclusive para quem entrar depois. Para não abrir
-- isso, volte também a 20261124003453.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- antes de reabrir a leitura, nenhuma sessão de suporte viva; a trava espera a que estiver sendo aberta agora
LOCK TABLE private.brizu_sessoes_de_suporte IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM auth.sessions a USING private.brizu_sessoes_de_suporte s WHERE a.id = s.session_id;
UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE encerrada_em IS NULL;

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

SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$      'brizu_turnos_do_caixa',
      -- os bloqueios da agenda: quando e de quem, sem o que a equipe escreveu
      'brizu_bloqueios_para_o_suporte'
$de$,
$para$      'brizu_turnos_do_caixa'
$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'finance_categories',
      'no_show_rules', 'payment_settlements', 'pix_charges',$de$,
$para$'finance_categories', 'finance_entries',
      'financial_ledger_entries', 'no_show_rules', 'payment_refunds', 'payment_settlements', 'pix_charges', 'stock_movements',$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'referrals', 'whatsapp_auto_replies'$de$,
$para$'referrals', 'review_notifications', 'whatsapp_auto_replies'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'loyalty_accounts', 'loyalty_rewards',$de$,
$para$'loyalty_accounts', 'loyalty_redemptions', 'loyalty_rewards', 'loyalty_transactions', 'nps_responses',$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'client_group_members', 'client_packages'$de$,
$para$'client_group_members', 'client_groups', 'client_packages'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'shop_reviews', 'support_departments'$de$,
$para$'shop_reviews', 'suppliers', 'support_departments'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'automations', 'feature_flags'$de$,
$para$'automations', 'equipment', 'feature_flags'$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$'barber_waiting_list',
      'business_hours'$de$,
$para$'barber_schedule_blocks', 'barber_waiting_list',
      'brizu_bloqueios_semanais', 'business_hours'$para$);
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
DROP FUNCTION public.brizu_bloqueios_para_o_suporte(uuid);

-- tira os GRANTs por coluna antes
REVOKE SELECT ON TABLE public.barber_no_show_events FROM authenticated;
GRANT SELECT ON TABLE public.barber_no_show_events TO authenticated;
COMMENT ON TABLE public.barber_no_show_events IS NULL;
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
