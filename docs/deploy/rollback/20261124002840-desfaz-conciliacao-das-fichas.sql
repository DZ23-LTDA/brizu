-- Rollback da 20261124002840 (conciliação das fichas pelo painel, R40 fatia 1):
-- tira o gatilho que revê os grupos, as duas funções do painel, a revisão e o
-- índice novo.
-- Ordem OBRIGATÓRIA: primeiro volte o app para uma versão SEM a tela
-- "Possíveis duplicadas" e sem "Corrigir telefone"; só então rode este SQL.
-- O que NÃO volta: os grupos que a revisão fechou (resolvido_em) e as fichas
-- que perderam a marca ao virar titular continuam como ficaram. É o estado
-- certo (o problema já tinha sumido); reabrir à mão não traria nada de volta.
-- O roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql desta versão
-- cita as duas funções do painel: depois deste rollback, use o roteiro da versão
-- anterior (ou tire dele as 4 linhas de brizu_conciliacao_da_loja e
-- brizu_ficha_corrigir_telefone), senão ele falha com "function does not exist".
-- A regra "ao menos uma ficha no grupo" volta como na 2390: os grupos FECHADOS
-- sem nenhuma ficha (sobra da anonimização da LGPD; não guardam dado pessoal)
-- são apagados antes. Com a regra antiga de volta, anonimizar a única ficha de
-- um grupo aberto volta a falhar, como antes desta migração.
BEGIN;

DROP TRIGGER IF EXISTS z_brizu_ficha_rever_conciliacao ON public.clients;
DROP TRIGGER IF EXISTS z_brizu_grupo_rever_conciliacao ON public.clientes_telefone_conciliacao;
DROP TRIGGER IF EXISTS a00_brizu_grupo_sem_fichas_fecha ON public.clientes_telefone_conciliacao;
DROP FUNCTION IF EXISTS private.brizu_grupo_rever_conciliacao();
DROP FUNCTION IF EXISTS private.brizu_grupo_sem_fichas_fecha();
DROP FUNCTION IF EXISTS private.brizu_ficha_rever_conciliacao();
DROP FUNCTION IF EXISTS public.brizu_ficha_corrigir_telefone(uuid, text);
DROP FUNCTION IF EXISTS public.brizu_conciliacao_da_loja(uuid);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_rever(uuid, boolean, uuid);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_rever(uuid, boolean);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_rever(uuid);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_tirar_marca(uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_garantir_grupo(uuid, uuid, text);
DROP TABLE IF EXISTS private.brizu_conciliacao_revendo;
DROP INDEX IF EXISTS public.clientes_telefone_conciliacao_fichas_idx;
DELETE FROM public.clientes_telefone_conciliacao WHERE cardinality(client_ids) = 0;
ALTER TABLE public.clientes_telefone_conciliacao
  DROP CONSTRAINT IF EXISTS clientes_telefone_conciliacao_client_ids_check;
ALTER TABLE public.clientes_telefone_conciliacao
  ADD CONSTRAINT clientes_telefone_conciliacao_client_ids_check CHECK (cardinality(client_ids) >= 1);

COMMIT;
