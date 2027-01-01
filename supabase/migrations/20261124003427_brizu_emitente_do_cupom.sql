-- Dados do estabelecimento no cupom não fiscal (R66, fatia 1; item 1.167).
--   * private.brizu_emitente: nome, razão social e CNPJ como podem sair num papel. Sem CPF de MEI (brizu_sem_cpf)
--     e CNPJ só no formato certo. É a fonte única: o recibo da equipe (aqui) e o do cliente (003430) a usam.
--   * public.brizu_emitente_da_comanda: só de comanda FECHADA, para dona, sócia, gerência e recepção. Aos demais, a
--     mesma resposta (NULL) de comanda que não existe.
-- Prova: tests/sql/emitente-do-cupom.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.brizu_emitente(_shop_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'estabelecimento', coalesce(private.brizu_sem_cpf(s.name), 'Estabelecimento'),
    'razao_social', private.brizu_sem_cpf(s.legal_name),
    'cnpj', CASE WHEN n.cnpj ~ '^[0-9A-Z]{12}[0-9]{2}$' THEN n.cnpj END)
    FROM public.shops s
   CROSS JOIN LATERAL (SELECT upper(regexp_replace(coalesce(s.cnpj, ''), '[^0-9A-Za-z]', '', 'g')) AS cnpj) n
   WHERE s.id = _shop_id
$$;
REVOKE ALL ON FUNCTION private.brizu_emitente(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_emitente_da_comanda(_comanda_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_emitente(c.shop_id)
    FROM public.comandas c
    JOIN public.shops s ON s.id = c.shop_id
   WHERE auth.uid() IS NOT NULL
     AND c.id = _comanda_id
     AND c.status = 'closed'
     AND (s.owner_id = auth.uid() OR EXISTS (
           SELECT 1 FROM public.shop_members m
            WHERE m.shop_id = s.id AND m.user_id = auth.uid()
              AND m.role IN ('owner', 'admin', 'manager', 'reception')))
$$;
COMMENT ON FUNCTION public.brizu_emitente_da_comanda(uuid) IS
  'Brizu 3427: nome, razão social e CNPJ para o cupom de uma comanda fechada; NULL para quem não pode.';
REVOKE ALL ON FUNCTION public.brizu_emitente_da_comanda(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_emitente_da_comanda(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
