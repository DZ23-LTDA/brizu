-- O WhatsApp de contato do estabelecimento para quem tem horário marcado (R62, item 2).
--
-- A tela de Configurações grava shops.whatsapp, mas as telas do cliente montavam a conversa
-- ("Falar com a empresa" e "Avisar que vou atrasar") só com shops.phone: com telefone fixo e
-- WhatsApp preenchido, o botão sumia.
--   * brizu_horario_pelo_link (link do horário) passa a devolver também 'whatsapp'. O resto é a
--     definição da 20261124002550, sem mudança; 'telefone' segue sendo o número de ligar.
--   * brizu_contato_das_minhas_lojas() (nova) dá a "Próximos agendamentos" o endereço, o telefone e
--     o WhatsApp dos estabelecimentos em que o usuário logado tem horário marcado e ainda não
--     encerrado, inclusive os que estão fora da vitrine. Sem horário assim, não devolve nada. A
--     posse é a mesma da view client_booked_shops (20261124003261).
-- brizu_telefone_da_vitrine não muda: é o telefone que a página pública exibe e oferece para ligar.
-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.brizu_horario_pelo_link(_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'loja', s.name, 'slug', s.slug, 'telefone', s.phone, 'whatsapp', s.whatsapp,
    'endereco', s.address, 'bairro', s.neighborhood, 'cidade', s.city, 'uf', s.state,
    'fuso', coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo'),
    'servico', sv.name, 'profissional', p.name,
    'inicio', a.starts_at, 'fim', a.ends_at,
    'confirmado', a.client_confirmed_at IS NOT NULL,
    'pode_confirmar', a.client_confirmed_at IS NULL AND a.starts_at > now(),
    'nao_cancela', private.brizu_motivo_para_nao_cancelar(a.id),
    'nao_remarca', private.brizu_motivo_para_nao_remarcar(a.id)
  )
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id AND p.shop_id = a.shop_id
   -- (SELECT ...): a função roda uma vez e a busca usa a chave do horário
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash));
$$;

CREATE FUNCTION public.brizu_contato_das_minhas_lojas()
RETURNS TABLE(
  shop_id uuid,
  address text,
  neighborhood text,
  city text,
  state text,
  latitude double precision,
  longitude double precision,
  phone text,
  whatsapp text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'contato: entre na sua conta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id, s.address, s.neighborhood, s.city, s.state, s.latitude, s.longitude,
         s.phone, s.whatsapp
    FROM public.shops AS s
   WHERE s.id IN (
     SELECT a.shop_id
       FROM public.appointments AS a
       JOIN public.clients AS c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
        AND public.eh_cliente_do_usuario(c.id)
        AND a.status IN ('pending', 'confirmed') AND a.ends_at > pg_catalog.now()
     UNION ALL
     SELECT a.shop_id
       FROM public.appointments AS a
      WHERE a.agendado_por = auth.uid()
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por)
        AND a.status IN ('pending', 'confirmed') AND a.ends_at > pg_catalog.now());
END;
$$;

COMMENT ON FUNCTION public.brizu_contato_das_minhas_lojas() IS
  'Brizu: endereço, telefone e WhatsApp dos estabelecimentos em que o usuário logado tem horário marcado e não encerrado, mesmo fora da vitrine. Sem sessão: 42501. Só leitura (20261124003376).';

ALTER FUNCTION public.brizu_contato_das_minhas_lojas() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_contato_das_minhas_lojas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_contato_das_minhas_lojas() TO authenticated, service_role;

COMMIT;
