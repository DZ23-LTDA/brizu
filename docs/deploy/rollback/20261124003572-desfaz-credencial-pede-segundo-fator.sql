-- Desfaz a 20261124003572: a conta com segundo fator volta a trocar credencial no Auth só com a senha, e o primeiro e-mail, a troca de telefone
-- e o fim do resgate voltam a valer pela conta por alguns minutos. Volte o aplicativo antes: o novo chama brizu_liberar_credencial.
-- Quem estava no meio de uma troca de telefone pede o código de novo: a liberação aberta não volta para a conta inteira.
-- O app também precisa voltar por causa do envio do SMS, que pergunta a brizu_sms_da_troca: sem ela, nenhum SMS sai.
-- Depois da volta da 20261124003577 e antes da volta das 20261124003538, 20261124003513, 20261124003497 e 20261124003453.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS ab_brizu_exige_liberacao ON auth.users;
DROP TRIGGER IF EXISTS ab_brizu_tira_o_segredo ON auth.users;
DROP TRIGGER IF EXISTS zz_brizu_confere_o_segredo ON auth.users;
DROP TRIGGER IF EXISTS ab_brizu_exige_liberacao ON auth.identities;
DROP TRIGGER IF EXISTS ab_brizu_exige_liberacao ON auth.mfa_factors;

-- antes da função que lê a coluna: o Postgres a confere ao recriar
ALTER TABLE private.brizu_contas_por_aparelho ADD COLUMN troca_de_telefone_ate timestamptz;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'desfaz 3572: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_recusa_por_numero(uuid,text)',
  'NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(_usuario, ''telefone''))',
  'NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario AND c.troca_de_telefone_ate > now())');
SELECT pg_temp.trocar(
  'public.brizu_abrir_conclusao_do_resgate(text)',
  '''email_novo'', v_r.email_novo,
    ''segredo'', private.brizu_nova_liberacao(v_r.user_id, NULL, ''email'', pg_catalog.lower(v_r.email_novo), ''2 minutes'', true))',
  '''email_novo'', v_r.email_novo)');
SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  '  PERFORM pg_catalog.set_config(''brizu.desarme'', _user_id::text, true);
  UPDATE auth.users SET encrypted_password = '''' WHERE',
  '  UPDATE auth.users SET encrypted_password = '''' WHERE');
SELECT pg_temp.trocar(
  'public.brizu_desligar_codigo_por_email(uuid,uuid)',
  '-- 003572: sem o aplicativo no lugar, a conta fica só com a senha
  IF public.brizu_segundo_fator_da_conta(_user_id) = ''email''
     AND NOT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'')
     AND NOT private.brizu_sessao_provou_o_fator(_user_id, _sessao) THEN
    PERFORM private.brizu_recusar_mudanca();
  END IF;
  DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;',
  'DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;');
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_liberacoes'', ''vale_ate < pg_catalog.now() - interval ''''1 day''''''),',
  '(''public.device_tokens'', ''NOT is_active''),');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

CREATE FUNCTION public.brizu_liberar_troca_de_telefone()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
BEGIN
  IF v_conta IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  IF public.brizu_sessao_ve_desde() <> '-infinity' THEN RETURN false; END IF;
  IF private.brizu_conta_so_de_whatsapp(v_conta) THEN
    INSERT INTO private.brizu_contas_por_aparelho AS c (user_id, troca_de_telefone_ate) VALUES (v_conta, pg_catalog.now() + interval '1 hour')
    ON CONFLICT (user_id) DO UPDATE SET troca_de_telefone_ate = EXCLUDED.troca_de_telefone_ate;
  ELSE
    UPDATE private.brizu_contas_por_aparelho SET troca_de_telefone_ate = pg_catalog.now() + interval '1 hour' WHERE user_id = v_conta;
  END IF;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_troca_de_telefone() IS
  'Brizu 3497: chamada antes de pedir o código do telefone novo. false = este aparelho espera confirmação.';
REVOKE ALL ON FUNCTION public.brizu_liberar_troca_de_telefone() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_troca_de_telefone() TO authenticated;

DROP FUNCTION public.brizu_liberar_credencial(text, text);
DROP FUNCTION public.brizu_liberar_primeiro_email(uuid, text);
DROP FUNCTION private.brizu_exige_liberacao();
DROP FUNCTION private.brizu_exige_liberacao_do_login();
DROP FUNCTION private.brizu_exige_liberacao_do_fator();
DROP FUNCTION private.brizu_confere_o_segredo();
DROP FUNCTION private.brizu_tira_o_segredo();
DROP FUNCTION public.brizu_sms_da_troca(uuid, text);
DROP FUNCTION private.brizu_telefone_pede_liberacao(uuid);
DROP FUNCTION private.brizu_recusar_mudanca();
DROP FUNCTION private.brizu_acabou_de_concluir(uuid);
DROP FUNCTION private.brizu_em_fim_de_resgate(uuid);
DROP FUNCTION private.brizu_auth_muda_a_conta(uuid);
DROP FUNCTION private.brizu_sessao_provou_o_fator(uuid, uuid);
DROP FUNCTION private.brizu_usar_liberacao(uuid, text, text);
DROP FUNCTION private.brizu_liberacoes_abertas(uuid, text);
DROP FUNCTION private.brizu_nova_liberacao(uuid, uuid, text, text, interval, boolean);
DROP TABLE private.brizu_liberacoes;

COMMIT;

NOTIFY pgrst, 'reload schema';
