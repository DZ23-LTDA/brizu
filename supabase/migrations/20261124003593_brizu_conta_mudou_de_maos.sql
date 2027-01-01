-- Item 1.323: a conta que acabou de mudar de mãos fica fechada por 30 segundos (R64). ALTO.
--
-- A 20261124003572 já fechava os 30 segundos depois do primeiro e-mail e do fim do resgate, lendo a liberação 'email' usada
-- (brizu_acabou_de_concluir). Faltavam dois caminhos que também tiram o segundo fator E zeram a senha na mesma transação, sem gravar
-- liberação 'email':
--   * brizu_concluir_saida_do_segundo_fator (saída do segundo fator em 7 dias, 20261124003538 + 20261124003577);
--   * brizu_cadastro_desarmar_conta (o dono verdadeiro do e-mail ou do número prova a posse de uma conta que outra pessoa armou).
-- Logo depois de cada uma, a conta não tem fator e a senha está vazia: um pedido do invasor que já estava em andamento no Auth (segurava a
-- linha de auth.users na trava) caía logo após e passava, gravando a senha dele — justo quando a pessoa legítima recuperava a conta.
--
-- Agora as duas rotinas gravam uma marca própria "conta mudou de mãos" (conta, instante do relógio, transação). brizu_acabou_de_concluir
-- passa a olhar também para ela, então as cinco portas (exige_liberacao, exige_liberacao_do_login, exige_liberacao_do_fator,
-- telefone_pede_liberacao e liberar_credencial) continuam consultando um lugar só. A marca é separada da liberação 'email' de propósito:
-- não se finge uma liberação usada, para não misturar o histórico.
--
-- A pessoa legítima não fica presa sem explicação: nos 30 segundos a tela de recuperação recebe a situação 'aguarde' de
-- brizu_liberar_credencial (já tratada desde a 20261124003572) e tenta de novo passada a janela. O tempo é o mesmo da 003572: três vezes o
-- máximo de um pedido no Auth (GOTRUE_API_MAX_REQUEST_DURATION, 10 s de fábrica na 2.197).
--
-- A marca é estado efêmero de segurança (conta, instante, transação), não dado pessoal: como as outras tabelas de credencial por user_id
-- (private.brizu_liberacoes, private.brizu_sessoes_do_email), não entra em lgpd_decisao_por_tabela, que é por client_id. A disposição LGPD
-- dela é a cascata na exclusão da conta (ON DELETE CASCADE) e a limpeza de um dia (brizu_descartar_vencidos). É fechada a todos os papéis
-- (RLS ligada, sem política; só os gatilhos do banco a gravam).
-- Prova: tests/sql/conta-mudou-de-maos.sql. Roteiro: item 1.323. Rollback: docs/deploy/rollback/20261124003593-desfaz-conta-mudou-de-maos.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_acabou_de_concluir(uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003572 (credencial pede segundo fator)';
  END IF;
END $$;

-- a marca: uma linha por conta, trocada a cada troca de mãos. transacao é a da gravação, para a própria transação não se barrar
CREATE TABLE private.brizu_conta_mudou_de_maos (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  em timestamptz NOT NULL,
  transacao xid8 NOT NULL
);
ALTER TABLE private.brizu_conta_mudou_de_maos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_conta_mudou_de_maos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_conta_mudou_de_maos IS
  'Brizu 3593: a conta acabou de trocar de mãos (saída do segundo fator, desarme). Fecha a conta por 30 s. Só os gatilhos do banco gravam.';

CREATE FUNCTION private.brizu_marcar_troca_de_maos(_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  INSERT INTO private.brizu_conta_mudou_de_maos AS m (user_id, em, transacao)
  VALUES (_user_id, clock_timestamp(), pg_current_xact_id())
  ON CONFLICT (user_id) DO UPDATE SET em = EXCLUDED.em, transacao = EXCLUDED.transacao;
$$;
REVOKE ALL ON FUNCTION private.brizu_marcar_troca_de_maos(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- brizu_acabou_de_concluir passa a olhar também a marca. A liberação 'email' continua valendo (primeiro e-mail e resgate)
CREATE OR REPLACE FUNCTION private.brizu_acabou_de_concluir(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_liberacoes l
                  WHERE l.user_id = _usuario AND l.tipo = 'email' AND l.usada_em > clock_timestamp() - interval '30 seconds'
                    AND l.transacao IS DISTINCT FROM pg_current_xact_id())
      OR EXISTS (SELECT 1 FROM private.brizu_conta_mudou_de_maos m
                  WHERE m.user_id = _usuario AND m.em > clock_timestamp() - interval '30 seconds'
                    AND m.transacao IS DISTINCT FROM pg_current_xact_id());
$$;

-- as duas rotinas gravam a marca na mesma transação, depois de zerar a senha
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF strpos(v_def, _para) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3593: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- saída do segundo fator: a marca entra depois da recuperação começar (senha já zerada)
SELECT pg_temp.trocar(
  'public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)',
  '  IF FOUND THEN PERFORM private.brizu_comecar_recuperacao(_user_id, _sessao); END IF;',
  '  IF FOUND THEN PERFORM private.brizu_comecar_recuperacao(_user_id, _sessao); END IF;
  PERFORM private.brizu_marcar_troca_de_maos(_user_id);');

-- desarme: a marca entra no fim, depois de zerar a senha e tirar fatores, chaves e logins externos
SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  '  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN (''email'', ''phone'');',
  '  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN (''email'', ''phone'');
  PERFORM private.brizu_marcar_troca_de_maos(_user_id);');

-- a marca some na limpeza de um dia
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_conta_mudou_de_maos'', ''em < pg_catalog.now() - interval ''''1 day''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
