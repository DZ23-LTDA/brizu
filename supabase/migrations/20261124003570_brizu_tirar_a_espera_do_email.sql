-- Tira a espera de 7 dias do primeiro e-mail, que ninguém mais alcança.
--
-- Desde a 20261124003538, aparelho a confirmar não abre pedido: a resposta é sempre "a_confirmar", e quem confirma é a faixa do aparelho novo
-- (20261124003497) ou o estabelecimento. Ficaram sem uso a espera, a pergunta "foi você?" sobre o pedido e as colunas dos dois.
-- Continua igual: aparelho provado põe o e-mail ou exclui a conta na hora, com a liberação de 5 minutos para o Auth.
-- Depois das 20261124003538 e 20261124003565.
-- Prova: tests/sql/segunda-barreira-do-numero.sql. Roteiro: item 1.187.
-- Rollback: docs/deploy/rollback/20261124003570-desfaz-tirar-a-espera-do-email.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_liberar_pelo_numero(_user_id uuid, _segredo text, _acao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash constant text := private.brizu_hash_do_aparelho(_segredo);
  v_so_whatsapp boolean;
  v_provado boolean;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('email', 'exclusao') THEN
    RAISE EXCEPTION 'ação inválida' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL FOR UPDATE;
  v_so_whatsapp := private.brizu_conta_so_de_whatsapp(_user_id);
  -- conta com e-mail não precisa de liberação; a já excluída também não: a nova tentativa só fecha o pedido. A que ganhou e-mail e ainda tem o
  -- corte por aparelho responde pelo aparelho
  IF NOT v_so_whatsapp AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c JOIN auth.users u ON u.id = c.user_id
                                        WHERE c.user_id = _user_id AND u.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT a.provado_em IS NOT NULL INTO v_provado
    FROM private.brizu_aparelhos a WHERE a.user_id = _user_id AND a.segredo_hash = v_hash;
  IF v_provado IS NULL THEN
    RAISE EXCEPTION 'aparelho_desconhecido' USING ERRCODE = '42501';
  END IF;
  IF NOT v_provado THEN
    RETURN pg_catalog.jsonb_build_object('a_confirmar', true);
  END IF;
  IF v_so_whatsapp THEN
    INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, liberacao_ate)
    VALUES (_user_id, _acao, v_hash, pg_catalog.now() + interval '5 minutes')
    ON CONFLICT (user_id) DO UPDATE
      SET acao = EXCLUDED.acao, aparelho_hash = EXCLUDED.aparelho_hash, liberacao_ate = EXCLUDED.liberacao_ate;
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text) IS
  'Brizu 3570: conta só de WhatsApp põe e-mail ou é excluída pelo aparelho provado, na hora. O a confirmar é recusado. Só o servidor.';

-- sem o pedido, o segredo do aparelho não entra mais na resposta
DROP FUNCTION public.brizu_situacao_do_numero(text);
CREATE FUNCTION public.brizu_situacao_do_numero()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'sem_porta', private.brizu_conta_sem_porta(u.id),
    'numero_saiu', u.phone_confirmed_at IS NULL AND EXISTS (SELECT 1 FROM private.brizu_numeros_soltos s WHERE s.user_id = u.id))
    FROM auth.users u WHERE u.id = auth.uid();
$$;
COMMENT ON FUNCTION public.brizu_situacao_do_numero() IS
  'Brizu 3570: se o número saiu da conta de quem chama e se ela ficou sem porta.';
REVOKE ALL ON FUNCTION public.brizu_situacao_do_numero() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_situacao_do_numero() TO authenticated;

DROP FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean);
DROP FUNCTION private.brizu_responde_pelo_numero(uuid, text);

-- pedido que ainda esperava não libera nada: a 20261124003538 já os tinha apagado
DELETE FROM private.brizu_pedidos_do_numero WHERE liberacao_ate IS NULL;
ALTER TABLE private.brizu_pedidos_do_numero DROP COLUMN pedido_em, DROP COLUMN libera_em, ALTER COLUMN liberacao_ate SET NOT NULL;
COMMENT ON TABLE private.brizu_pedidos_do_numero IS
  'Brizu 3570: a liberação de 5 minutos para a conta só de WhatsApp pôr e-mail ou ser excluída, e o aparelho provado que a pediu.';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3570: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''private.brizu_pedidos_do_numero'', ''libera_em < pg_catalog.now() - interval ''''30 days'''''')',
  '(''private.brizu_pedidos_do_numero'', ''liberacao_ate < pg_catalog.now()'')');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
