-- Telas de quem herdou o número (R62 F6, item 3278, parte B). Ligada só pelo telefone e sem a
-- confirmação do estabelecimento (003276), a conta não lê o que é anterior à ligação: o cadastro
-- (nome, e-mail, nascimento), pontos, pacotes, assinatura e o histórico. Horário em aberto marcado até
-- 90 dias antes aparece e pode ser remarcado ou cancelado. A regra mora nas políticas de leitura, para
-- valer também para quem chama a API direto.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- o que entrou na ficha a partir da ligação (ou tudo, sem restrição); _desde nulo = o cadastro inteiro
CREATE OR REPLACE FUNCTION public.brizu_ficha_mostra(_client uuid, _desde timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_ficha_ligada l
     WHERE l.client_id = _client AND l.user_id = auth.uid()
       AND l.so_telefone AND l.confirmada_em IS NULL
       AND (_desde IS NULL OR _desde < coalesce(l.ligada_em, 'infinity'::timestamptz))
  )
$$;
COMMENT ON FUNCTION public.brizu_ficha_mostra(uuid, timestamptz) IS
  'Brizu 3336: a conta de quem chama pode ler o que entrou nesta ficha nesta data.';
REVOKE ALL ON FUNCTION public.brizu_ficha_mostra(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_mostra(uuid, timestamptz) TO authenticated, service_role;

-- o horário em aberto tem 90 dias de folga; o encerrado só se vê de depois da ligação
CREATE OR REPLACE FUNCTION private.brizu_horario_a_conferir(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT CASE
             -- sem conta não há como saber da troca pelo histórico: só o em aberto
             WHEN x.conta IS NULL THEN x.aberto AND a.created_at < now() - interval '90 days'
             -- o que a própria conta marcou é dela
             WHEN a.agendado_por = x.conta THEN false
             ELSE x.corte <> '-infinity'
                  -- corte sem data ('infinity'): conta de hoje para trás
                  AND a.created_at < coalesce(nullif(x.corte, 'infinity'), now())
                                     - CASE WHEN x.aberto THEN interval '90 days' ELSE interval '0' END
           END
      FROM public.appointments a
      JOIN public.clients c ON c.id = a.client_id
     CROSS JOIN LATERAL (
       SELECT coalesce(c.auth_user_id, c.user_id) AS conta,
              private.brizu_ficha_corte(c.id, coalesce(c.auth_user_id, c.user_id)) AS corte,
              a.status IN ('pending', 'confirmed') AND a.ends_at > now() AS aberto
     ) x
     WHERE a.id = _appointment_id
  ), false)
$$;

-- a política de leitura roda como o cliente, que não alcança o esquema private
CREATE OR REPLACE FUNCTION public.brizu_horario_mostra(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT private.brizu_horario_a_conferir(_appointment_id)
$$;
COMMENT ON FUNCTION public.brizu_horario_mostra(uuid) IS
  'Brizu 3336: falso quando o horário pode ser de quem usava o número antes.';
REVOKE ALL ON FUNCTION public.brizu_horario_mostra(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_horario_mostra(uuid) TO authenticated, service_role;

-- as fichas da conta, inclusive as que ela ainda não lê: o app precisa do id para listar os horários
-- dela e do estabelecimento para pedir a confirmação
CREATE OR REPLACE FUNCTION public.brizu_minhas_fichas()
RETURNS TABLE (id uuid, shop_id uuid, aberta boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT c.id, c.shop_id, public.brizu_ficha_mostra(c.id, NULL)
    FROM public.clients c
   WHERE auth.uid() IS NOT NULL AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
   ORDER BY c.created_at DESC, c.id
$$;
COMMENT ON FUNCTION public.brizu_minhas_fichas() IS
  'Brizu 3336: fichas ligadas à conta de quem chama, sem dado de cadastro.';
REVOKE ALL ON FUNCTION public.brizu_minhas_fichas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_minhas_fichas() TO authenticated, service_role;

-- pelo WhatsApp não há conta na chamada: vale a conta ligada à ficha
CREATE OR REPLACE FUNCTION public.brizu_ficha_aberta_no_atendimento(_client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.clients c
      JOIN private.brizu_ficha_ligada l
        ON l.client_id = c.id AND l.user_id IN (c.auth_user_id, c.user_id)
     WHERE c.id = _client AND l.so_telefone AND l.confirmada_em IS NULL
  )
$$;
COMMENT ON FUNCTION public.brizu_ficha_aberta_no_atendimento(uuid) IS
  'Brizu 3336: a Sofia só conta saldo de ficha que não espera confirmação. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_ficha_aberta_no_atendimento(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_aberta_no_atendimento(uuid) TO service_role;

-- remarcar, cancelar e confirmar pela conta passam por funções que conferem só "é meu": aqui o horário
-- de antes não muda pela mão de quem herdou o número
CREATE OR REPLACE FUNCTION private.brizu_horario_de_antes_nao_muda()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND OLD.agendado_por IS DISTINCT FROM auth.uid()
     AND EXISTS (SELECT 1 FROM public.clients c
                  WHERE c.id = OLD.client_id AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid()))
     AND NOT public.is_shop_member(OLD.shop_id, auth.uid())
     AND private.brizu_horario_a_conferir(OLD.id) THEN
    RAISE EXCEPTION 'horario_a_conferir' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_horario_de_antes_nao_muda() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS brizu_horario_de_antes_nao_muda ON public.appointments;
CREATE TRIGGER brizu_horario_de_antes_nao_muda
  BEFORE UPDATE OF status, starts_at, client_confirmed_at ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_de_antes_nao_muda();

DROP POLICY IF EXISTS "customers read own appointments" ON public.appointments;
CREATE POLICY "customers read own appointments" ON public.appointments
  FOR SELECT TO authenticated
  USING (public.eh_agendamento_do_usuario(client_id, agendado_por)
     AND (agendado_por = (SELECT auth.uid()) OR public.brizu_horario_mostra(id)));
-- a política da equipe também deixava a conta ler a própria ficha (user_id), passando por cima do corte; a
-- leitura da própria pessoa fica só na política abaixo
ALTER POLICY "Cli: staff read" ON public.clients
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())));
ALTER POLICY "Cli: public booking self read" ON public.clients
  USING (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))) AND public.brizu_ficha_mostra(id, NULL));
ALTER POLICY "Cli: public booking self update" ON public.clients
  USING (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))) AND public.brizu_ficha_mostra(id, NULL))
  WITH CHECK (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))));
ALTER POLICY loyalty_accounts_visible_in_tenant ON public.loyalty_accounts
  USING (public.is_shop_member(shop_id, auth.uid()) OR (public.eh_cliente_do_usuario(client_id) AND public.brizu_ficha_mostra(client_id, NULL)));
ALTER POLICY loyalty_transactions_visible_in_tenant ON public.loyalty_transactions
  USING (public.is_shop_member(shop_id, auth.uid()) OR (public.eh_cliente_do_usuario(client_id) AND public.brizu_ficha_mostra(client_id, created_at)));
ALTER POLICY "club subscriptions visible in tenant" ON public.subscriptions
  USING (public.is_shop_manager(shop_id, auth.uid()) OR (public.eh_cliente_do_usuario(client_id) AND public.brizu_ficha_mostra(client_id, started_at)));

CREATE OR REPLACE FUNCTION public.brizu_meus_pacotes()
RETURNS TABLE(
  id uuid,
  status text,
  total_sessoes integer,
  sessoes_usadas integer,
  comprado_em timestamp with time zone,
  vence_em timestamp with time zone,
  pacote text,
  descricao text,
  servicos text[],
  loja text,
  loja_slug text,
  loja_fuso text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'pacotes: entre na sua conta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH minhas_fichas AS (
    SELECT c.id, c.shop_id
      FROM public.clients c
     WHERE (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
       AND public.eh_cliente_do_usuario(c.id)
  )
  SELECT cp.id,
         cp.status,
         cp.total_sessions,
         cp.sessions_used,
         cp.purchased_at,
         cp.expires_at,
         coalesce(sp.name, 'Pacote'),
         sp.description,
         coalesce(
           (SELECT array_agg(s.name ORDER BY s.name)
              FROM public.services s
             WHERE s.id = ANY (sp.service_ids)
               AND s.shop_id = cp.shop_id),
           '{}'::text[]),
         sh.name,
         sh.slug,
         sh.timezone
    FROM minhas_fichas f
    JOIN public.client_packages cp ON cp.client_id = f.id AND cp.shop_id = f.shop_id
                               -- ficha a confirmar: só o comprado depois da ligação (003336)
                               AND public.brizu_ficha_mostra(f.id, cp.purchased_at)
    LEFT JOIN public.service_packages sp ON sp.id = cp.package_id AND sp.shop_id = cp.shop_id
    JOIN public.shops sh ON sh.id = cp.shop_id
   ORDER BY cp.purchased_at DESC, cp.id DESC;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
