-- F27, fatia 2 (parte B1): ver, confirmar e cancelar o horário por um link, sem
-- conta.
--
-- Do token só se guarda o SHA-256 (quem lê o banco não consegue agir). O link
-- vale enquanto o horário está em aberto e até o fim do atendimento; cancelar
-- invalida todos os links daquele horário. Só o servidor chama as funções (a
-- página pública passa por /api/public/horario, com limite de frequência).
--
-- Pelo link NÃO se cancela: horário que já começou, loja sem plano para gravar,
-- pagamento online, ou dentro da janela em que a loja cobra taxa. A pessoa é
-- mandada falar com a loja.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS private.brizu_links_do_horario (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  criado_em timestamptz NOT NULL DEFAULT now(),
  revogado_em timestamptz
);
CREATE INDEX IF NOT EXISTS brizu_links_do_horario_por_horario
  ON private.brizu_links_do_horario (appointment_id);
REVOKE ALL ON private.brizu_links_do_horario FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.brizu_criar_link_do_horario(_appointment_id uuid, _hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF _hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'hash inválido' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id)
  SELECT decode(_hash, 'hex'), a.id
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.status IN ('pending', 'confirmed') AND a.ends_at > now();
  RETURN FOUND;
END $$;

-- o horário que o link ainda alcança, ou nulo (token errado, revogado, vencido
-- ou horário encerrado: quem pede não distingue um caso do outro)
CREATE OR REPLACE FUNCTION private.brizu_horario_do_hash(_hash text)
RETURNS uuid
LANGUAGE sql
-- VOLATILE de propósito: quem cancela confere de novo depois de prender o horário
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT a.id
    FROM private.brizu_links_do_horario l
    JOIN public.appointments a ON a.id = l.appointment_id
   WHERE l.token_hash = CASE WHEN _hash ~ '^[0-9a-f]{64}$' THEN decode(_hash, 'hex') END
     AND l.revogado_em IS NULL
     AND a.status IN ('pending', 'confirmed')
     AND a.ends_at > now();
$$;

-- nulo = pode cancelar pelo link
CREATE OR REPLACE FUNCTION private.brizu_motivo_para_nao_cancelar(_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _a record;
BEGIN
  SELECT a.shop_id, a.starts_at INTO _a FROM public.appointments a WHERE a.id = _appointment_id;
  IF _a.starts_at <= now() THEN
    RETURN 'iniciado';
  END IF;
  -- dz23_can_write libera o servidor: aqui vale o plano da loja
  IF coalesce((SELECT s.access IN ('FULL', 'TRIAL', 'GRACE')
                 FROM public.dz23_plan_state(_a.shop_id) s), false) IS NOT TRUE THEN
    RETURN 'loja_indisponivel';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_payments p
     WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
       AND p.status IN ('PENDING', 'PROCESSING', 'PAID', 'PARTIALLY_REFUNDED')
  ) THEN
    RETURN 'pago_online';
  END IF;
  -- a mesma conta que o app mostra ao cliente logado
  IF (SELECT c.cobra FROM public.politica_de_cancelamento_do_agendamento(_appointment_id) c) THEN
    RETURN 'janela';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.brizu_horario_pelo_link(_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'loja', s.name, 'slug', s.slug, 'telefone', s.phone,
    'endereco', s.address, 'bairro', s.neighborhood, 'cidade', s.city, 'uf', s.state,
    'fuso', coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo'),
    'servico', sv.name, 'profissional', p.name,
    'inicio', a.starts_at, 'fim', a.ends_at,
    'confirmado', a.client_confirmed_at IS NOT NULL,
    'pode_confirmar', a.client_confirmed_at IS NULL AND a.starts_at > now(),
    'nao_cancela', private.brizu_motivo_para_nao_cancelar(a.id)
  )
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id AND p.shop_id = a.shop_id
   -- (SELECT ...): a função roda uma vez e a busca usa a chave do horário
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash));
$$;

CREATE OR REPLACE FUNCTION public.brizu_link_confirmar_presenca(_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.appointments a
     SET client_confirmed_at = coalesce(a.client_confirmed_at, now())
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash))
     AND a.status IN ('pending', 'confirmed') AND a.starts_at > now();
  RETURN FOUND;
END $$;

-- 'cancelado', 'invalido' ou o motivo de private.brizu_motivo_para_nao_cancelar
CREATE OR REPLACE FUNCTION public.brizu_link_cancelar(_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _id uuid := private.brizu_horario_do_hash(_hash);
  _motivo text;
  _r record;
BEGIN
  IF _id IS NULL THEN
    RETURN 'invalido';
  END IF;
  -- com o horário preso, confere de novo: a equipe, o app ou outro toque podem
  -- ter mudado o horário entre a leitura e agora
  PERFORM 1 FROM public.appointments a WHERE a.id = _id FOR UPDATE;
  IF private.brizu_horario_do_hash(_hash) IS NULL THEN
    RETURN 'invalido';
  END IF;
  _motivo := private.brizu_motivo_para_nao_cancelar(_id);
  IF _motivo IS NOT NULL THEN
    RETURN _motivo;
  END IF;

  -- o mesmo cancelamento do app (pacote devolvido, eventos para a equipe e o Google)
  SELECT * INTO _r FROM public.cancel_appointment(_id, NULL);
  IF NOT coalesce(_r.ok, false) THEN
    RETURN 'invalido';
  END IF;
  UPDATE public.appointments SET cancellation_reason = 'cliente_link' WHERE id = _id;
  UPDATE private.brizu_links_do_horario SET revogado_em = now()
   WHERE appointment_id = _id AND revogado_em IS NULL;
  RETURN 'cancelado';
END $$;

-- Pagamento online não nasce no meio de um cancelamento: não há chave
-- estrangeira para o horário, então a inserção o prende com FOR SHARE (espera
-- tanto o FOR UPDATE de quem cancela quanto um UPDATE simples do status): ou o pagamento entra antes e o link
-- o enxerga, ou espera, lê o horário já cancelado e a cobrança online nova é
-- recusada (o app responde "tente de novo" e, na volta, vê o cancelamento).
CREATE OR REPLACE FUNCTION private.brizu_pagamento_espera_o_horario()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _status text;
BEGIN
  -- depois de esperar, esta leitura já traz o que o cancelamento gravou
  SELECT a.status::text INTO _status
    FROM public.appointments a WHERE a.id = NEW.appointment_id FOR SHARE;
  IF _status = 'canceled' AND NEW.provider <> 'LOCAL' AND NEW.status = 'PENDING' THEN
    RAISE EXCEPTION 'horário cancelado não recebe cobrança online' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_pagamento_espera_o_horario() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS brizu_pagamento_espera_o_horario ON public.customer_payments;
CREATE TRIGGER brizu_pagamento_espera_o_horario
  BEFORE INSERT ON public.customer_payments
  FOR EACH ROW WHEN (NEW.appointment_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_pagamento_espera_o_horario();

-- O lembrete volta para a caixa de mensagens (eco do WhatsApp, sincronização de
-- histórico, o cliente reenviando): o código não fica guardado em lugar nenhum,
-- por qualquer caminho que grave.
CREATE OR REPLACE FUNCTION private.brizu_esconder_codigo_do_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_TABLE_NAME = 'whatsapp_messages' THEN
    NEW.body := regexp_replace(NEW.body, '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g');
  ELSIF TG_TABLE_NAME = 'sofia_dispatch_outbox' THEN
    NEW.payload :=
      regexp_replace(NEW.payload::text, '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g')::jsonb;
  ELSE
    NEW.last_message_preview :=
      regexp_replace(NEW.last_message_preview, '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_esconder_codigo_do_link() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.whatsapp_messages;
CREATE TRIGGER brizu_esconder_codigo_do_link
  BEFORE INSERT OR UPDATE OF body ON public.whatsapp_messages
  FOR EACH ROW EXECUTE FUNCTION private.brizu_esconder_codigo_do_link();
DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.whatsapp_conversations;
CREATE TRIGGER brizu_esconder_codigo_do_link
  BEFORE INSERT OR UPDATE OF last_message_preview ON public.whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION private.brizu_esconder_codigo_do_link();

DROP TRIGGER IF EXISTS brizu_esconder_codigo_do_link ON public.sofia_dispatch_outbox;
CREATE TRIGGER brizu_esconder_codigo_do_link
  BEFORE INSERT OR UPDATE OF payload ON public.sofia_dispatch_outbox
  FOR EACH ROW EXECUTE FUNCTION private.brizu_esconder_codigo_do_link();

REVOKE ALL ON FUNCTION public.brizu_criar_link_do_horario(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_horario_pelo_link(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_link_confirmar_presenca(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_link_cancelar(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_horario_do_hash(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_motivo_para_nao_cancelar(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_criar_link_do_horario(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_horario_pelo_link(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_link_confirmar_presenca(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_link_cancelar(text) TO service_role;

-- a rota nova /horario é de primeiro nível: o link "horario" fica reservado
-- (mesma lista de src/lib/slugs-reservados.ts; tests/unit/link-curto.test.ts confere)
-- Espera curta pela trava; lojas e pré-cadastros presos ANTES da conferência.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.shops, public.pre_registered_businesses IN SHARE ROW EXCLUSIVE MODE;
DO $livre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shops WHERE lower(btrim(slug)) = 'horario')
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses WHERE lower(btrim(slug)) = 'horario') THEN
    RAISE EXCEPTION 'brizu_link_do_horario: há empresa ou pré-cadastro com o link "horario"; renomeie antes desta migração';
  END IF;
END $livre$;

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_slug_nao_reservado;
ALTER TABLE public.shops ADD CONSTRAINT shops_slug_nao_reservado CHECK (
  slug IS NULL OR NOT (lower(btrim(slug)) = ANY (ARRAY[
    'admin',
    'agendar',
    'agendamento',
    'ajuda',
    'api',
    'app',
    'ativar',
    'auth',
    'b',
    'barbearia',
    'blog',
    'buscar',
    'checkin',
    'checkout',
    'comecar',
    'configurar',
    'conta',
    'contato',
    'escolher-contexto',
    'esteticas',
    'excluir-conta',
    'faq',
    'funcionalidades',
    'horario',
    'index',
    'lgpd',
    'login',
    'planos',
    'platform',
    'politica',
    'privacidade',
    'professional',
    'reivindicar',
    'remover',
    'reset-password',
    'saloes',
    'sem-acesso',
    'sitemap',
    'sobre',
    'sou-cliente',
    'termos',
    'webhook',
    'assets',
    'brand',
    'defaults',
    'favicon',
    'fonts',
    'google015c84f9acd7245e',
    'images',
    'llms',
    'llms-full',
    'manifest',
    'manifest-admin',
    'manifest-app',
    'manifest-site',
    'marketing',
    'navigation-handler',
    'push-handler',
    'robots',
    'screenshots',
    'sw',
    'template-marketplace-import',
    'textures',
    'well-known',
    'brizu',
    'cadastro',
    'cliente',
    'dz23',
    'empresa',
    'entrar',
    'painel',
    'sofia',
    'status',
    'suporte',
    'www'
  ]::text[]))
) NOT VALID;
ALTER TABLE public.shops VALIDATE CONSTRAINT shops_slug_nao_reservado;

DO $slug$
DECLARE
  v_regra text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT v_regra
    FROM pg_constraint
   WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_slug_nao_reservado';
  ALTER TABLE public.pre_registered_businesses
    DROP CONSTRAINT IF EXISTS pre_registered_slug_nao_reservado;
  EXECUTE format(
    'ALTER TABLE public.pre_registered_businesses ADD CONSTRAINT pre_registered_slug_nao_reservado %s NOT VALID',
    regexp_replace(v_regra, ' NOT VALID$', '')
  );
END $slug$;

COMMIT;
