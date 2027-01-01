-- Desfaz 20261124003589 (o texto das comissões some com a ficha). Primeiro o app volta, depois este arquivo.
-- O texto apagado não volta. ATENÇÃO: a anonimização volta a deixar para trás o texto das comissões e do histórico.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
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

SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  PERFORM private.brizu_tirar_textos_do_profissional(f) FROM private.brizu_fichas_da_conta(_user_id) AS f;
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$);
SELECT pg_temp.trocar('public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text)',
$de$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _comissao_id);
  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id FOR UPDATE;
$de$,
$para$  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id FOR UPDATE;
$para$);
SELECT pg_temp.trocar('public.brizu_corrigir_comissao(uuid, integer, text)',
$de$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _commission_id);
  -- a original e as diferenças dela, na ordem em que$de$,
$para$  -- a original e as diferenças dela, na ordem em que$para$);
SELECT pg_temp.trocar('public.brizu_manter_comissao(bigint, text)',
$de$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, q.commission_id)
     FROM private.brizu_questionamentos_de_comissao q WHERE q.id = _questionamento_id;
  UPDATE private.brizu_questionamentos_de_comissao q
$de$,
$para$  UPDATE private.brizu_questionamentos_de_comissao q
$para$);
SELECT pg_temp.trocar('public.brizu_questionar_comissao(uuid, text, text)',
$de$  PERFORM private.brizu_ficha_ja_anonimizada(NULL, _commission_id);
  PERFORM 1 FROM public.commissions c WHERE c.id = _commission_id FOR NO KEY UPDATE;
$de$,
$para$  PERFORM 1 FROM public.commissions c WHERE c.id = _commission_id FOR NO KEY UPDATE;
$para$);
SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
$de$    PERFORM 1 FROM public.comandas AS k WHERE k.client_id = v_ficha.id ORDER BY k.id FOR UPDATE;
    PERFORM 1 FROM public.client_packages AS cp WHERE cp.client_id = v_ficha.id ORDER BY cp.id FOR UPDATE;
    PERFORM 1 FROM public.subscriptions AS s WHERE s.client_id = v_ficha.id ORDER BY s.id FOR UPDATE;
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$de$,
$para$    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$para$);
-- só a trava que esta migração pôs: a da 003524 vem com um comentário em cima
SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
$de$    PERFORM 1 FROM public.appointments AS a WHERE a.client_id = v_ficha.id ORDER BY a.id FOR UPDATE;
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$de$,
$para$    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);
$para$)
 WHERE strpos(pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid, uuid)'::regprocedure),
              '-- os atendimentos por ordem de id') = 0;
SELECT pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  PERFORM private.brizu_tirar_textos_da_ficha(NEW.id);
  RETURN NULL;
$de$,
$para$  RETURN NULL;
$para$);

DROP TRIGGER brizu_texto_sem_ficha ON public.appointment_status_history;
DROP TRIGGER brizu_texto_sem_ficha ON private.brizu_pedidos_de_comissao;
DROP TRIGGER brizu_texto_sem_ficha ON private.brizu_questionamentos_de_comissao;
DROP TRIGGER brizu_texto_sem_ficha ON private.brizu_comissoes_devolvidas;
DROP FUNCTION private.brizu_texto_sem_ficha();
DROP FUNCTION private.brizu_ficha_ja_anonimizada(uuid, uuid);
DROP FUNCTION private.brizu_tirar_textos_do_profissional(uuid);
DROP FUNCTION private.brizu_tirar_textos_da_ficha(uuid);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
