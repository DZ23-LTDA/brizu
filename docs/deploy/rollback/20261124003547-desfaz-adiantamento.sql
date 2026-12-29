-- Desfaz 20261124003547 (adiantamento do profissional). Primeiro o app volta, depois este arquivo, ANTES do da 003539.
-- As telas e as funções do adiantamento somem sempre: sem elas ninguém vê, cancela nem desconta adiantamento até aplicar de novo.
-- Havendo adiantamento gravado, as duas tabelas e a conta da gaveta FICAM: sem elas, o caixa aberto passaria a cobrar de quem o fecha o
-- dinheiro que saiu, e o saldo do profissional se perderia. O nome também continua a ser apagado com a conta. De "Baixar meus dados"
-- os adiantamentos saem: até aplicar de novo, quem os pedir precisa recebê-los à parte. Antes de rodar, guarde o que falta descontar:
--   select v.shop_id, v.profissional_id, private.brizu_saldo_de_adiantamento(v.shop_id, v.profissional_id) from private.brizu_adiantamentos v group by 1, 2;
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

DROP FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]);
DROP FUNCTION public.brizu_dar_adiantamento(uuid, uuid, integer, text, uuid);
DROP FUNCTION public.brizu_cancelar_adiantamento(uuid, text);
DROP FUNCTION public.brizu_adiantamentos_da_equipe(uuid);
DROP FUNCTION public.brizu_meus_adiantamentos(uuid);
DROP FUNCTION public.brizu_adiantamentos_no_caixa(uuid);
DROP FUNCTION public.brizu_encerrar_adiantamento(uuid, uuid, text, bigint, bigint, text, text);
DROP FUNCTION private.brizu_situacao_dos_adiantamentos(uuid, uuid);
DROP FUNCTION private.brizu_saldo_de_adiantamento(uuid, uuid);
DROP FUNCTION private.brizu_travar_adiantamentos(uuid, uuid);

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$as suas comissões, os seus adiantamentos e as suas gorjetas que passaram pelo caixa.'$de$,
$para$as suas comissões e as suas gorjetas que passaram pelo caixa.'$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           -- os adiantamentos de comissão que a pessoa recebeu e o que já abateu deles (20261124003547)
           'adiantamentos_do_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'valor_centavos', x.valor_cents,
                      'tipo', x.tipo,
                      'em', x.em,
                      'cancelado_em', x.cancelado_em,
                      'motivo', x.motivo) ORDER BY x.em, x.id), '[]'::jsonb)
               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents, 'adiantamento' AS tipo, v.dado_em AS em, v.cancelado_em, v.cancelado_motivo AS motivo
                       FROM private.brizu_adiantamentos AS v
                     UNION ALL
                     SELECT d.id, d.shop_id, d.profissional_id, d.valor_cents,
                            CASE d.tipo WHEN 'comissao' THEN 'desconto' WHEN 'devolvido' THEN 'devolvido por você' ELSE 'encerrado sem receber' END,
                            d.feita_em, NULL, d.motivo
                       FROM private.brizu_baixas_de_adiantamento AS d) AS x
               JOIN public.professionals AS pr ON pr.id = x.profissional_id AND pr.shop_id = x.shop_id
               JOIN public.shops AS s ON s.id = x.shop_id
              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           'lojas_de_que_e_dono', ($de$,
$para$           'lojas_de_que_e_dono', ($para$);

CREATE FUNCTION pg_temp.sem_adiantamento() RETURNS void LANGUAGE sql AS $sem$
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_adiantamentos_na_gaveta(s.id)
         + private.brizu_diferenca_na_passagem(s.id)
$de$,
$para$         + private.brizu_diferenca_na_passagem(s.id)
$para$);
SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  UPDATE private.brizu_adiantamentos AS v
     SET profissional_nome = 'Profissional que saiu', cancelado_motivo = CASE WHEN v.cancelado_em IS NOT NULL THEN 'Apagado' END
    FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND v.profissional_id = pr.id;
  UPDATE private.brizu_baixas_de_adiantamento AS d SET motivo = 'Apagado'
    FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND d.profissional_id = pr.id AND d.motivo IS NOT NULL;
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$);
$sem$;
DO $volta$
BEGIN
  -- travadas antes da pergunta: um adiantamento em andamento ou já aparece aqui ou falha sem a função
  LOCK TABLE private.brizu_adiantamentos, private.brizu_baixas_de_adiantamento IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_adiantamentos) THEN
    RAISE WARNING 'há adiantamento gravado: as tabelas e a conta da gaveta ficam';
  ELSE
    PERFORM pg_temp.sem_adiantamento();
    DROP FUNCTION private.brizu_adiantamentos_na_gaveta(uuid);
    DROP TABLE private.brizu_baixas_de_adiantamento;
    DROP TABLE private.brizu_adiantamentos;
  END IF;
END;
$volta$;

DROP FUNCTION pg_temp.sem_adiantamento();
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
