-- Rollback da 20261124003179 (comissão por sessão de pacote). Volte o app ANTES: a tela de Comissões lê
-- shops.comissao_em_pacote. As comissões já criadas ficam, com valor e situação; somem a origem ("sessão 2 de 4"),
-- quem atendeu cada sessão, a marca de atendimento desfeito e a escolha de ligada ou desligada. Sessão de pacote volta
-- a não gerar comissão.
-- Depois, regere a ACL do corte (gerar-reconciliar-acl-funcoes.sql) ou volte o commit.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS professionals_06_sessao_de_pacote_nao_se_apaga ON public.professionals;
DROP FUNCTION IF EXISTS private.brizu_profissional_com_sessao_nao_se_apaga();
DROP TRIGGER IF EXISTS zz_comissao_da_sessao_de_pacote ON public.appointments;
DROP FUNCTION IF EXISTS private.brizu_comissao_segue_a_sessao_de_pacote();
DROP FUNCTION IF EXISTS private.brizu_comissao_da_sessao(uuid, integer, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_valor_da_sessao(uuid, integer);
DROP FUNCTION IF EXISTS private.brizu_numerar_sessao_do_pacote(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_definir_comissao_em_pacote(uuid, boolean);

CREATE OR REPLACE FUNCTION public.brizu_comissoes_lista(
  _shop_id uuid,
  _professional_id uuid DEFAULT NULL,
  _situacao text DEFAULT NULL,
  _antes_de timestamp with time zone DEFAULT NULL,
  _antes_id uuid DEFAULT NULL,
  _limite integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_de_quem uuid[];
  v_fuso text;
BEGIN
  IF _professional_id IS NULL THEN
    -- as próprias: sem ficha de profissional nesta loja, lista vazia
    SELECT coalesce(array_agg(m.id), '{}') INTO v_de_quem
      FROM public.my_professional_records() m
     WHERE m.shop_id = _shop_id;
  ELSIF public.brizu_dona_da_loja(_shop_id, auth.uid()) THEN
    v_de_quem := ARRAY[_professional_id];
  END IF;
  IF auth.uid() IS NULL OR v_de_quem IS NULL THEN
    RAISE EXCEPTION 'comissoes: leitura não autorizada' USING ERRCODE = '42501';
  END IF;
  IF _limite IS NULL OR _limite < 1 OR _limite > 100
     OR (_antes_de IS NULL) <> (_antes_id IS NULL)
     OR _situacao NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'comissoes: parâmetros da lista inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH pagina AS (
      -- uma linha a mais do que a página: diz se há próxima
      SELECT c.id, c.status, c.created_at, c.paid_at, c.appointment_id,
             round(c.amount * 100)::bigint AS centavos,
             row_number() OVER (ORDER BY c.created_at DESC, c.id DESC) AS n
        FROM public.commissions c
       WHERE c.shop_id = _shop_id
         AND c.professional_id = ANY (v_de_quem)
         AND c.created_at <= statement_timestamp()
         AND (_situacao IS NULL OR c.status = _situacao)
         AND (_antes_de IS NULL OR (c.created_at, c.id) < (_antes_de, _antes_id))
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT _limite + 1
    )
    SELECT jsonb_build_object(
             'itens', coalesce(
               jsonb_agg(jsonb_build_object(
                 'id', p.id,
                 'situacao', p.status,
                 'centavos', p.centavos,
                 'atendimento', p.appointment_id,
                 'criada_em', to_char(p.created_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'paga_em', to_char(p.paid_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI')
               ) ORDER BY p.n) FILTER (WHERE p.n <= _limite),
               '[]'::jsonb),
             'proximo', CASE WHEN count(*) > _limite THEN
               (SELECT jsonb_build_object('antes_de', u.created_at, 'antes_id', u.id)
                  FROM pagina u WHERE u.n = _limite)
             END)
      FROM pagina p
  );
END;
$$;

DROP TABLE IF EXISTS private.sessoes_atendidas_do_pacote;
DROP INDEX IF EXISTS public.commissions_client_package_idx;
ALTER TABLE public.commissions
  DROP COLUMN IF EXISTS client_package_id,
  DROP COLUMN IF EXISTS sessao_do_pacote,
  DROP COLUMN IF EXISTS base_centavos,
  DROP COLUMN IF EXISTS percentual,
  DROP COLUMN IF EXISTS desfeita_em;
ALTER TABLE public.shops DROP COLUMN IF EXISTS comissao_em_pacote;

COMMIT;
