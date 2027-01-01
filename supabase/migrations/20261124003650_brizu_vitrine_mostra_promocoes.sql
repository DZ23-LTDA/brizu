-- A vitrine pública /<slug> mostra as PROMOÇÕES ativas da loja (PLANO-BRIZU: cupom e promoção da loja; ALTO da
-- homologação "promoções não aparecem"). shop_promotions (003625) tem RLS só de gerência, então o cliente/anon não
-- lê a tabela; a promoção aplicava no agendamento mas não aparecia em lugar nenhum. Aqui a vitrine passa a exibi-la.
-- brizu_vitrine_da_loja (001640) é SECURITY DEFINER exposta a anon: a chave 'promocoes' devolve SÓ dado público —
-- promoções ATIVAS e dentro da janela (relógio da loja), com nome, tipo, valor, dias e janela, e os nomes APENAS dos
-- serviços públicos (active e public_visible). Nada de id, shop_id ou serviço oculto. Promoção específica só aparece
-- se tiver ao menos um serviço público; "todos os serviços" (service_ids vazio) sempre aparece. Expirar/desativar some.
-- Troca por trecho a definição vigente (só a 001640 define; nunca alterada). Nenhuma função pública nova; grants iguais.
-- Desfazer: docs/deploy/rollback/20261124003650-desfaz-vitrine-mostra-promocoes.sql
-- Prova: tests/sql/vitrine-mostra-promocoes.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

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

-- acrescenta a chave 'promocoes' ao jsonb, logo após 'pacotes'
SELECT pg_temp.trocar('public.brizu_vitrine_da_loja(text, uuid)',
$de$      FROM public.service_packages pk
      WHERE pk.shop_id = loja.shop_id AND pk.active = true
    ), '[]'::jsonb)
  )
  FROM loja;$de$,
$para$      FROM public.service_packages pk
      WHERE pk.shop_id = loja.shop_id AND pk.active = true
    ), '[]'::jsonb),
    -- Promoções ATIVAS e dentro da janela (dia no relógio da loja). Só vitrine: nome, tipo, valor, dias e janela,
    -- e nomes APENAS de serviços públicos. 'todos_servicos' = vale para todos (service_ids vazio). Específica sem
    -- nenhum serviço público não aparece (não revela serviço oculto nem promoção que o cliente não pode usar).
    'promocoes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nome', pr.name,
               'tipo', pr.kind,
               'valor', pr.value,
               'dias', pr.weekdays,
               'inicio', pr.starts_on,
               'fim', pr.ends_on,
               'todos_servicos', cardinality(pr.service_ids) = 0,
               'servicos', CASE WHEN cardinality(pr.service_ids) = 0 THEN NULL
                                ELSE (SELECT jsonb_agg(svc.name ORDER BY svc.name)
                                        FROM public.services svc
                                       WHERE svc.id = ANY (pr.service_ids)
                                         AND svc.shop_id = loja.shop_id
                                         AND svc.active = true AND svc.public_visible = true) END
             ) ORDER BY pr.name, pr.id)
      FROM public.shop_promotions pr
      WHERE pr.shop_id = loja.shop_id AND pr.active = true
        AND (pr.starts_on IS NULL OR pr.starts_on <= private.brizu_dia_da_loja(loja.shop_id, now()))
        AND (pr.ends_on IS NULL OR pr.ends_on >= private.brizu_dia_da_loja(loja.shop_id, now()))
        AND (cardinality(pr.service_ids) = 0 OR EXISTS (
              SELECT 1 FROM public.services svc
               WHERE svc.id = ANY (pr.service_ids) AND svc.shop_id = loja.shop_id
                 AND svc.active = true AND svc.public_visible = true))
    ), '[]'::jsonb)
  )
  FROM loja;$para$);

COMMENT ON FUNCTION public.brizu_vitrine_da_loja(text, uuid) IS
  'Página pública /<slug>: recompensas de fidelidade, planos de assinatura, pacotes e PROMOÇÕES ativas da loja publicada. Só campos de vitrine (promoções: só dado público, serviços públicos); NULL para loja não publicada.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
