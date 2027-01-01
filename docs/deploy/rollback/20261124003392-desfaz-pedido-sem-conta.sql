-- Rollback da 20261124003392 (pedido de quem não tem conta). Volte o app ANTES.
-- Se já há pedido feito no balcão ou pela página, este arquivo PARA e diz quantos: a versão anterior não os reconhece, e
-- apagá-los sem cópia perderia a prova do atendimento. Para cada um, nesta ordem:
--   1. em aberto: responda no app novo, em Pedidos LGPD, ANTES de voltar o app;
--   2. guarde a cópia: SELECT * FROM public.lgpd_pedidos_titular WHERE origem IN ('balcao', 'telefone');
--   3. só com a cópia guardada, apague essas linhas e rode este arquivo de novo.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.lgpd_pedidos_titular IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_total bigint;
  v_abertos bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'aberto') INTO v_total, v_abertos
    FROM public.lgpd_pedidos_titular WHERE origem IN ('balcao', 'telefone');
  IF v_total > 0 THEN
    RAISE EXCEPTION 'desfazer 20261124003392: pedidos do balcão ou da página: %, em aberto: %', v_total, v_abertos
      USING HINT = 'Responda os abertos no app novo, guarde uma cópia de todos e só então apague essas linhas. Passos no começo deste arquivo.';
  END IF;
END
$$;

DROP FUNCTION IF EXISTS public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.lgpd_pedir_pelo_telefone(text, text);
DROP FUNCTION IF EXISTS public.lgpd_registrar_conferencia(uuid, uuid, text);

-- tira de lgpd_anonimizar_ficha só a trava do tipo
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid, uuid)'::regprocedure);
  v_de constant text := $n$  IF (SELECT p.tipo FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id) IS DISTINCT FROM 'exclusao_na_loja' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_nao_e_de_exclusao';
  END IF;
$n$;
  v_depois constant text := '  IF v_pedido.status <> ''aberto'' OR v_ficha.id IS NULL';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de || v_depois, ''))) / length(v_de || v_depois) <> 1 THEN
    RAISE EXCEPTION 'desfazer 20261124003392: lgpd_anonimizar_ficha não tem a trava do tipo como ela a deixou';
  END IF;
  EXECUTE replace(v_def, v_de || v_depois, v_depois);
END
$$;

-- a da 20261124002620
CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_da_loja(_ator_id uuid, _shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NOT private.lgpd_gerencia_loja(_shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  -- abertos primeiro, o de prazo mais curto antes; depois os respondidos,
  -- do mais recente; até 500, com o total para a tela avisar se cortou
  RETURN pg_catalog.jsonb_build_object(
    'total', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.shop_id = _shop_id),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'situacao', x.status, 'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'respondido_em', x.respondido_em, 'motivo_recusa', x.motivo_recusa,
               'ficha_id', x.client_id, 'cliente', x.nome, 'origem', x.origem)
               ORDER BY x.ordem), '[]'::jsonb)
        FROM (SELECT p.*, c.name AS nome,
                     pg_catalog.row_number() OVER (
                       ORDER BY (p.status = 'aberto') DESC,
                                CASE WHEN p.status = 'aberto' THEN p.prazo_em END ASC,
                                p.criado_em DESC, p.id) AS ordem
                FROM public.lgpd_pedidos_titular AS p
                LEFT JOIN public.clients AS c ON c.id = p.client_id AND c.shop_id = p.shop_id
               WHERE p.shop_id = _shop_id
               ORDER BY ordem
               LIMIT 500) AS x));
END;
$$;

ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_conferencia_check;
ALTER TABLE public.lgpd_pedidos_titular DROP COLUMN IF EXISTS conferencia;
ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_origem_check;
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_origem_check
  CHECK (origem IN ('titular', 'conta_excluida'));

-- sem a coluna, o login leria um código daqui como se fosse dele (e recusaria o certo)
LOCK TABLE public.wa_otp_codes IN ACCESS EXCLUSIVE MODE;
DELETE FROM public.wa_otp_codes WHERE finalidade <> 'login';
ALTER TABLE public.wa_otp_codes DROP COLUMN IF EXISTS finalidade;

COMMIT;
