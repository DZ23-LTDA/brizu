-- Rollback da 20261124003453 (sessão de suporte reconhecida pelo banco, item 1.165).
-- VOLTE O APP ANTES: o app novo pergunta a brizu_estado_da_sessao em toda chamada autenticada.
-- O app antigo volta a abrir a conta da pessoa com link comum: sem a 3453, deixe as duas entradas fora do ar.
-- Encerra antes toda sessão de suporte aberta. O registro de quem entrou continua em platform_audit_log.
BEGIN;
SET LOCAL lock_timeout = '10s';

DELETE FROM auth.sessions a USING private.brizu_sessoes_de_suporte s WHERE a.id = s.session_id;
SELECT cron.unschedule('brizu-suporte-vencido');

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT p.polrelid::regclass AS tabela FROM pg_policy p WHERE p.polname = 'brizu_no_suporte' LOOP
    EXECUTE format('DROP POLICY brizu_no_suporte ON %s', t.tabela);
  END LOOP;
END $$;

-- as funções que já existiam perdem só o trecho que a 3453 pôs (o que outra migração mudou depois fica)
DO $$
DECLARE
  f record;
  v_def text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('public.brizu_sessao_viva()', E'\n       AND private.brizu_suporte_vale(s.id)'),
      ('public.brizu_segundo_fator_pendente()', E'\n       AND private.brizu_suporte_vale(s.id)'),
      ('public.brizu_barrar_sessao_revogada()', E'\n  PERFORM private.brizu_barrar_porta_no_suporte('
        || E'\n    current_setting(''request.path'', true), current_setting(''request.method'', true));'),
      ('public.exportar_dados_do_titular', 'v_oito := v_oito || private.brizu_exportar_acessos_do_suporte(_user_id);
  '),
      ('public.exportar_dados_do_titular', ', ''acessos_do_suporte'', ''Quando a equipe do Brizu entrou na sua conta para ajudar, em qual estabelecimento e por quê.''
        '),
      ('private.brizu_login_recente()', 'AND NOT private.brizu_em_suporte() '),
      ('private.brizu_sessao_pode_aceitar()', ' AND NOT private.brizu_em_suporte()'),
      ('public.is_shop_member(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.is_shop_owner(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.is_shop_manager(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.is_shop_staff(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.is_shop_primary_owner(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.brizu_dona_da_loja(uuid,uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.can_manage_inventory(uuid)', '(private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND '),
      ('public.dz23_plan_state(uuid)', ' AND (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id))'),
      ('public.my_professional_records()', ' AND (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(professional.shop_id))')
    ) l (funcao, trecho)
  LOOP
    v_def := pg_get_functiondef(CASE WHEN f.funcao LIKE '%(%' THEN f.funcao::regprocedure ELSE f.funcao::regproc::regprocedure END);
    IF position(f.trecho IN v_def) = 0 THEN
      RAISE EXCEPTION '% não tem mais o trecho da 3453: confira antes de voltar', f.funcao;
    END IF;
    EXECUTE replace(v_def, f.trecho, '');
  END LOOP;
END $$;

-- a ficha do cliente, com qualquer assinatura: quem a recriou depois da 3453 repetiu o trecho
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p
            WHERE p.pronamespace = 'private'::regnamespace AND p.proname = 'brizu_ficha_papel' LOOP
    EXECUTE replace(f.def, 'private.brizu_em_suporte() OR ', '');
  END LOOP;
END $$;

-- a sessão do suporte deixa de passar sem o segundo fator da pessoa
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.brizu_sessao_viva()'::regprocedure);
  v_abre constant text := E'AND (CASE\n             WHEN EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email';
  v_fecha constant text := ' OR private.brizu_em_suporte())';
BEGIN
  IF position(v_abre IN v_def) = 0 OR position(v_fecha IN v_def) = 0 THEN
    RAISE EXCEPTION 'brizu_sessao_viva não tem mais o trecho da 3453: confira antes de voltar';
  END IF;
  EXECUTE replace(replace(v_def, v_abre, replace(v_abre, '(CASE', 'CASE')), v_fecha, '');
END $$;

-- as travas são do resgate de conta (20261124003445): sai só o motivo do suporte
DO $$
DECLARE
  v_def text := pg_get_functiondef('private.brizu_recusa_credencial(uuid,text)'::regprocedure);
  v_meu constant text := ', private.brizu_recusa_por_suporte(_usuario, _mudanca)';
BEGIN
  IF position(v_meu IN v_def) = 0 THEN
    RAISE EXCEPTION 'brizu_recusa_credencial não tem mais o motivo do suporte: confira antes de voltar';
  END IF;
  EXECUTE replace(v_def, v_meu, '');
END $$;
DROP TRIGGER IF EXISTS aa_brizu_guarda_segundo_fator ON auth.mfa_factors;

DROP FUNCTION public.brizu_estado_da_sessao();
DROP FUNCTION public.brizu_suporte_situacao();
DROP FUNCTION public.brizu_suporte_preparar(uuid, uuid, uuid, uuid, text, text, text);
DROP FUNCTION public.brizu_suporte_ligar(uuid, uuid);
DROP FUNCTION public.brizu_suporte_encerrar(uuid, uuid, boolean);
DROP FUNCTION public.brizu_suporte_da_conta(uuid);
DROP FUNCTION public.brizu_acessos_sem_o_suporte();
DROP FUNCTION private.brizu_acesso_da_pessoa(uuid, timestamptz);
DROP FUNCTION private.brizu_guarda_segundo_fator();
DROP FUNCTION private.brizu_recusa_por_suporte(uuid, text);
DROP FUNCTION private.brizu_suporte_protegido();
DROP FUNCTION private.brizu_exportar_acessos_do_suporte(uuid);
DROP FUNCTION private.brizu_suporte_derrubar_vencidas();
DROP FUNCTION private.brizu_suporte_fechar_tabelas();
DROP FUNCTION private.brizu_barrar_porta_no_suporte(text, text);
DROP FUNCTION private.brizu_suporte_portas(text);
DROP FUNCTION private.brizu_suporte_vale(uuid);
DROP FUNCTION private.brizu_suporte_na_loja(uuid);
DROP FUNCTION private.brizu_sem_suporte();
DROP FUNCTION private.brizu_loja_do_suporte();
DROP FUNCTION private.brizu_em_suporte();
DROP TABLE private.brizu_sessoes_de_suporte;
DROP FUNCTION private.brizu_sessao_de_agora();

COMMIT;
