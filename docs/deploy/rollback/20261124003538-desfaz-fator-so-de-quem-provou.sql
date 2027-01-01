-- Rollback da 20261124003538 (segundo fator só de quem provou). Volte o app ANTES: a tela de entrada e a do segundo fator chamam as
-- funções daqui. Desfaça antes da 20261124003513 e depois da 20261124003552.
-- Depois dele, quem herdou um número volta a poder ligar um autenticador e trancar a pessoa: não deixe assim. Quem esperava os 7 dias
-- para entrar sem o aplicativo perde o pedido. O que a migração apagou não volta: o fator de quem não provou a conta e o pedido de
-- e-mail de aparelho a confirmar. Pedido de exclusão feito por aparelho que perdeu a confirmação volta a poder ser atendido: antes de
-- desfazer, liste os abertos em private.brizu_pedidos_por_aparelho.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER aa_brizu_guarda_fator_novo ON auth.mfa_factors;
DROP TRIGGER ab_brizu_guarda_fator_novo ON public.user_passkeys;
DROP TRIGGER ab_brizu_guarda_fator_novo ON private.brizu_segundo_fator_email;
CREATE OR REPLACE FUNCTION private.brizu_primeiro_email_da_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_provado constant boolean :=
    EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
              JOIN private.brizu_aparelhos a ON a.user_id = p.user_id AND a.segredo_hash = p.aparelho_hash
             WHERE p.user_id = NEW.id AND p.acao = 'email' AND p.liberacao_ate > pg_catalog.now() AND a.provado_em IS NOT NULL)
    OR EXISTS (SELECT 1 FROM private.brizu_resgates r
                WHERE r.user_id = NEW.id AND r.estado = 'liberado' AND r.liberacao_ate > pg_catalog.now());
BEGIN
  INSERT INTO private.brizu_contas_por_aparelho AS c (user_id, livre_desde)
  VALUES (NEW.id, CASE WHEN v_provado THEN pg_catalog.clock_timestamp() END)
  ON CONFLICT (user_id) DO UPDATE SET livre_desde = EXCLUDED.livre_desde;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3538: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_saidas_do_segundo_fator'', ''libera_em < pg_catalog.now() - interval ''''7 days''''''),',
  '(''public.device_tokens'', ''NOT is_active''),');
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  '  -- quem pediu perdeu a confirmação do aparelho: a ficha pode ser de outra pessoa (20261124003538)
  IF EXISTS (SELECT 1 FROM private.brizu_pedidos_por_aparelho x
              WHERE x.pedido_id = _pedido_id AND NOT private.brizu_aparelho_vale_na_ficha(x.aparelho_id, v_ficha.id)) THEN
    RETURN pg_catalog.jsonb_build_object(''situacao'', ''aparelho_sem_confirmacao'');
  END IF;

  -- o pedido primeiro: limpar a conta da ficha',
  '  -- o pedido primeiro: limpar a conta da ficha');
SELECT pg_temp.trocar(
  'private.brizu_recusa_credencial(uuid,text)',
  ', private.brizu_recusa_por_saida(_usuario, _mudanca) /* [encaixe:motivo] */',
  ' /* [encaixe:motivo] */');
SELECT pg_temp.trocar(
  'public.brizu_abrir_pedido_de_resgate(uuid,text,text,text,text,text)',
  '  -- por caixa de e-mail. Por conta informada, não: os pedidos de um estranho calariam a pessoa
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(''brizu-resgate:'' || v_novo, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
          WHERE',
  '  -- por conta informada e por caixa de e-mail: conta o que foi escrito, nunca diz se existe
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(''brizu-resgate:'' || v_informado, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
       WHERE r.informado = v_informado AND r.criado_em > pg_catalog.now() - interval ''24 hours'') >= 5
     OR (SELECT count(*) FROM private.brizu_resgates r
          WHERE');
SELECT pg_temp.trocar(
  'public.brizu_liberar_pelo_numero(uuid,text,text)',
  '  IF NOT v_provado THEN',
  '  IF NOT v_provado AND (_acao = ''exclusao'' OR EXISTS (
       SELECT 1 FROM private.brizu_aparelhos o
         LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
         LEFT JOIN auth.sessions s ON s.id = x.session_id
        WHERE o.user_id = _user_id AND o.provado_em IS NOT NULL
          -- a sessão aberta há meses se renova sem apresentar o aparelho de novo
          AND greatest(o.visto_em, s.updated_at) > pg_catalog.now() - interval ''90 days'')) THEN');
SELECT pg_temp.trocar(
  'private.brizu_so_este_aparelho(uuid,text,text)',
  '  -- chave e segundo fator criados desde então podem ser de quem entrou: caem, e a tela avisa antes. Os de antes são da pessoa
  DELETE FROM public.user_passkeys WHERE user_id = _conta AND created_at >= v_desde;
  -- sem a confirmação, tirar o fator derrubaria também esta sessão (20261124003414)
  PERFORM private.brizu_gravar_confirmacao(_conta, _sessao::uuid, ''recuperacao'');
  -- o Auth guarda na sessão o fator que ela conferiu
  DELETE FROM auth.mfa_factors f WHERE f.user_id = _conta AND f.created_at >= v_desde
     AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = _conta AND s.factor_id = f.id
                        AND private.brizu_sessao_da_conta_ve_desde(_conta, s.id::text) = ''-infinity'');
  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = _conta AND ativado_em >= v_desde;
  DELETE FROM private.brizu_codigos_de_recuperacao WHERE user_id = _conta AND criado_em >= v_desde;',
  '  -- as chaves de acesso podem ser de quem entrou: caem, e a tela avisa antes
  DELETE FROM public.user_passkeys WHERE user_id = _conta;');
SELECT pg_temp.trocar(
  'private.brizu_so_este_aparelho(uuid,text,text)',
  '  v_fone text;
  -- quando chegou o primeiro que ninguém confirmou, tenha ele se apresentado ou só aberto sessão. Sem rastro dele, tudo cai
  v_desde constant timestamptz := coalesce(least(
    (SELECT min(a.estreia) FROM private.brizu_aparelhos a WHERE a.user_id = _conta AND a.provado_em IS NULL),
    (SELECT min(s.created_at) FROM auth.sessions s
      WHERE s.user_id = _conta AND private.brizu_sessao_da_conta_ve_desde(_conta, s.id::text) <> ''-infinity'')), ''-infinity'');
BEGIN',
  '  v_fone text;
BEGIN');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION public.brizu_cancelar_saida_do_segundo_fator(uuid, boolean);
DROP FUNCTION public.brizu_concluir_saida_do_segundo_fator(uuid, uuid);
DROP FUNCTION public.brizu_pedir_saida_do_segundo_fator(uuid, uuid);
DROP FUNCTION public.brizu_saida_do_segundo_fator(uuid);
DROP FUNCTION public.brizu_recusa_do_segundo_fator(uuid);
DROP FUNCTION private.brizu_saida_serve(uuid);
DROP FUNCTION private.brizu_guarda_fator_novo();
DROP FUNCTION private.brizu_recusa_fator_novo(uuid);
DROP FUNCTION private.brizu_recusa_por_saida(uuid, text);
DROP TABLE private.brizu_saidas_do_segundo_fator;
DROP FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid, text);
ALTER FUNCTION private.lgpd_pedir_exclusao_na_loja(uuid, uuid) SET SCHEMA public;
GRANT EXECUTE ON FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid) TO service_role;
DROP FUNCTION private.brizu_aparelho_vale_na_ficha(uuid, uuid);
DROP TABLE private.brizu_pedidos_por_aparelho;

COMMIT;
NOTIFY pgrst, 'reload schema';
