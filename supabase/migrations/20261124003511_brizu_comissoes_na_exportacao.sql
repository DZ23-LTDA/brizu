-- As comissões do profissional em "Baixar meus dados" (PLANO-BRIZU, item 1.249, fatia A). As gorjetas já entram desde a 003483.
-- Muda só o arquivo que a própria pessoa baixa. Apagar os dados de quem saiu é a fatia B, à parte.
-- Desfazer: docs/deploy/rollback/20261124003511-desfaz-comissoes-na-exportacao.sql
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

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'lojas_de_que_e_dono', ($de$,
$para$           -- só as próprias (20261124003511). O cliente e o atendimento não saem: são dado de outra pessoa
           'comissoes', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'valor_centavos', pg_catalog.round(k.amount * 100)::bigint,
                      'situacao', CASE k.status WHEN 'paid' THEN 'paga' WHEN 'canceled' THEN 'cancelada' ELSE 'a pagar' END,
                      'criada_em', k.created_at,
                      'paga_em', k.paid_at,
                      'desfeita_em', k.desfeita_em,
                      'de_pacote', k.sessao_do_pacote IS NOT NULL) ORDER BY k.created_at, k.id), '[]'::jsonb)
               FROM public.commissions AS k
               JOIN public.professionals AS pr ON pr.id = k.professional_id AND pr.shop_id = k.shop_id
               JOIN public.shops AS s ON s.id = k.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', ($para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$(sem dados de clientes da loja), e as suas gorjetas que passaram pelo caixa.'$de$,
$para$(sem dados de clientes da loja), as suas comissões e as suas gorjetas que passaram pelo caixa.'$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
