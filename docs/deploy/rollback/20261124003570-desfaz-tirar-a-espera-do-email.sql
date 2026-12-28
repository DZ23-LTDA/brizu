-- Rollback da 20261124003570. Volte o app ANTES: o de antes manda o segredo do aparelho na consulta da situação do número.
-- Desfaça antes da 20261124003565. Nenhum dado se perde: a liberação aberta continua valendo pelos seus 5 minutos.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3570 (volta): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''private.brizu_pedidos_do_numero'', ''liberacao_ate < pg_catalog.now()'')',
  '(''private.brizu_pedidos_do_numero'', ''libera_em < pg_catalog.now() - interval ''''30 days'''''')');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- a tabela nasce de novo para as colunas voltarem ao lugar delas
CREATE TEMP TABLE brizu_liberacoes ON COMMIT DROP AS SELECT user_id, acao, aparelho_hash, liberacao_ate FROM private.brizu_pedidos_do_numero;
DROP TABLE private.brizu_pedidos_do_numero;
CREATE TABLE private.brizu_pedidos_do_numero (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  acao text NOT NULL CHECK (acao IN ('email', 'exclusao')),
  aparelho_hash text NOT NULL,
  pedido_em timestamptz NOT NULL DEFAULT now(),
  libera_em timestamptz NOT NULL,
  -- a troca no Auth é outra conexão: vale por 5 minutos, só para esta ação
  liberacao_ate timestamptz
);
REVOKE ALL ON TABLE private.brizu_pedidos_do_numero FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_pedidos_do_numero IS
  'Brizu 3447: conta só de WhatsApp que pediu e-mail ou exclusão, a espera de 7 dias e a liberação de 5 minutos.';
INSERT INTO private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate)
SELECT user_id, acao, aparelho_hash, pg_catalog.now(), liberacao_ate FROM brizu_liberacoes;

CREATE FUNCTION private.brizu_responde_pelo_numero(_user_id uuid, _segredo text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                   JOIN private.brizu_aparelhos quem ON quem.user_id = p.user_id AND quem.segredo_hash = private.brizu_hash_do_aparelho(_segredo)
                  WHERE p.user_id = _user_id AND quem.segredo_hash <> p.aparelho_hash AND quem.provado_em IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION private.brizu_responde_pelo_numero(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_responder_pedido_do_numero(_segredo text, _pedido_em timestamptz, _fui_eu boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR _fui_eu IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM auth.users u WHERE u.id = v_conta FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.libera_em > pg_catalog.now()) THEN
    RETURN 'terminou';
  END IF;
  -- a resposta é ao pedido que a pessoa leu: outro aparelho pode ter posto o dele no lugar
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.pedido_em = _pedido_em) THEN
    RETURN 'mudou';
  END IF;
  IF NOT private.brizu_responde_pelo_numero(v_conta, _segredo) THEN
    RAISE EXCEPTION 'aparelho_mais_novo' USING ERRCODE = '42501';
  END IF;
  IF _fui_eu THEN
    UPDATE private.brizu_pedidos_do_numero SET libera_em = pg_catalog.now() WHERE user_id = v_conta;
    RETURN 'liberado';
  END IF;
  PERFORM private.brizu_so_este_aparelho(v_conta, v_sessao, private.brizu_hash_do_aparelho(_segredo));
  RETURN 'numero_solto';
END;
$$;
COMMENT ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) IS
  'Brizu 3447: o aparelho mais antigo diz se foi a pessoa quem pediu. "Não" tira o número e encerra as outras sessões.';
REVOKE ALL ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) TO authenticated;

DROP FUNCTION public.brizu_situacao_do_numero();
CREATE FUNCTION public.brizu_situacao_do_numero(_segredo text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'sem_porta', private.brizu_conta_sem_porta(u.id),
    'numero_saiu', u.phone_confirmed_at IS NULL AND EXISTS (SELECT 1 FROM private.brizu_numeros_soltos s WHERE s.user_id = u.id),
    'pedido', (SELECT pg_catalog.jsonb_build_object('acao', p.acao, 'pedido_em', p.pedido_em, 'libera_em', p.libera_em,
                        'meu', p.aparelho_hash IS NOT DISTINCT FROM private.brizu_hash_do_aparelho(_segredo),
                        'posso_responder', private.brizu_responde_pelo_numero(u.id, _segredo))
                 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = u.id AND p.libera_em > pg_catalog.now()))
    FROM auth.users u WHERE u.id = auth.uid();
$$;
COMMENT ON FUNCTION public.brizu_situacao_do_numero(text) IS
  'Brizu 3447: se o número saiu da conta de quem chama, se ela ficou sem porta e se há pedido à espera.';
REVOKE ALL ON FUNCTION public.brizu_situacao_do_numero(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_situacao_do_numero(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_liberar_pelo_numero(_user_id uuid, _segredo text, _acao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash constant text := private.brizu_hash_do_aparelho(_segredo);
  v_so_whatsapp boolean;
  v_email text;
  v_provado boolean;
  v_libera timestamptz;
  v_novo boolean := false;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('email', 'exclusao') THEN
    RAISE EXCEPTION 'ação inválida' USING ERRCODE = '22023';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL FOR UPDATE;
  v_so_whatsapp := private.brizu_conta_so_de_whatsapp(_user_id);
  -- conta com e-mail não tem espera; a já excluída também não: a nova tentativa só fecha o pedido. A que ganhou e-mail e ainda tem o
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
  IF NOT v_so_whatsapp THEN RETURN NULL; END IF;

  -- sem o número, não há mais quem o herde: quem está dentro põe o e-mail na hora
  IF v_provado OR v_email ~* '^wa_guardada_' THEN
    v_libera := pg_catalog.now();
  ELSE
    -- o mesmo pedido, do mesmo aparelho, continua contando; outro recomeça
    SELECT p.libera_em INTO v_libera FROM private.brizu_pedidos_do_numero p
     WHERE p.user_id = _user_id AND p.acao = _acao AND p.aparelho_hash = v_hash AND p.libera_em > pg_catalog.now() - interval '7 days';
    v_novo := v_libera IS NULL;
    v_libera := coalesce(v_libera, pg_catalog.now() + interval '7 days');
  END IF;

  INSERT INTO private.brizu_pedidos_do_numero AS p (user_id, acao, aparelho_hash, libera_em, liberacao_ate)
  VALUES (_user_id, _acao, v_hash, v_libera, CASE WHEN v_libera <= pg_catalog.now() THEN pg_catalog.now() + interval '5 minutes' END)
  ON CONFLICT (user_id) DO UPDATE
    SET acao = EXCLUDED.acao, aparelho_hash = EXCLUDED.aparelho_hash, libera_em = EXCLUDED.libera_em, liberacao_ate = EXCLUDED.liberacao_ate,
        pedido_em = CASE WHEN p.acao = EXCLUDED.acao AND p.aparelho_hash = EXCLUDED.aparelho_hash THEN p.pedido_em ELSE pg_catalog.now() END;
  RETURN CASE WHEN v_libera > pg_catalog.now() THEN pg_catalog.jsonb_build_object('libera_em', v_libera, 'novo', v_novo) END;
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text) IS
  'Brizu 3447: libera por 5 minutos o primeiro e-mail ou a exclusão da conta só de WhatsApp, ou diz até quando esperar. Só o servidor.';

COMMIT;
