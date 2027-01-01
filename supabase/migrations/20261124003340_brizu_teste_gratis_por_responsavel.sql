-- R64: o teste grátis é um só por responsável.
--
-- Antes: todo estabelecimento novo ganhava 7 dias, sem limite de quantos a mesma pessoa cria. Bastava criar outro, ou
-- apagar a conta e voltar com o mesmo e-mail.
-- Agora, em qualquer caminho que não seja a criação pela plataforma:
--   * quem já usou o teste (mesma conta ou mesma caixa de e-mail confirmada) cria sem período grátis;
--   * só o telefone igual não nega, porque número é reciclado: vira caso para a plataforma olhar;
--   * CNPJ (pela raiz) ou CPF já usado em outro teste encerra o deste em 3 dias, e vira caso.
-- A plataforma continua dando teste: na criação por ela e pela concessão, as duas registradas.
-- Dados: só o resumo HMAC com segredo do Vault, nunca o e-mail, o telefone ou o documento. O registro sobrevive à
-- exclusão do estabelecimento e da conta e é apagado 24 meses depois.
-- Rollback: docs/deploy/rollback/20261124003340-desfaz-teste-gratis-por-responsavel.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BRIZU_TESTE_GRATIS_SEGREDO') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'BRIZU_TESTE_GRATIS_SEGREDO',
      'Resumo de quem já usou o teste grátis (20261124003340). Trocar ou perder libera o teste para todos de novo.');
  END IF;
END $$;

CREATE TABLE private.brizu_testes_gratis (
  resumo bytea PRIMARY KEY,
  tipo text NOT NULL CHECK (tipo IN ('conta', 'email', 'telefone', 'documento', 'controle')),
  estabelecimento uuid,
  usado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_testes_gratis IS
  'Quem já usou o teste grátis, só pelo resumo com segredo. Apagado 24 meses depois. A linha "controle" prova que o segredo é o mesmo.';
ALTER TABLE private.brizu_testes_gratis ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_testes_gratis FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.brizu_casos_do_teste_gratis (
  estabelecimento uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  motivo text NOT NULL CHECK (motivo IN ('sem_teste', 'telefone', 'documento')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (estabelecimento, motivo)
);
COMMENT ON TABLE private.brizu_casos_do_teste_gratis IS
  'Estabelecimentos em que o teste grátis foi negado, encurtado ou merece conferência da plataforma. Sem dado pessoal.';
ALTER TABLE private.brizu_casos_do_teste_gratis ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_casos_do_teste_gratis FROM PUBLIC, anon, authenticated, service_role;

-- NULL quando não há o que resumir ou o segredo sumiu: a criação do estabelecimento nunca para por causa disto
CREATE FUNCTION private.brizu_resumo_do_teste(_tipo text, _valor text) RETURNS bytea
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_segredo text;
BEGIN
  IF _valor IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT s.decrypted_secret INTO v_segredo
    FROM vault.decrypted_secrets s WHERE s.name = 'BRIZU_TESTE_GRATIS_SEGREDO';
  IF v_segredo IS NULL THEN
    RAISE WARNING 'teste grátis por responsável: segredo ausente no Vault, nada é conferido';
    RETURN NULL;
  END IF;
  RETURN extensions.hmac(convert_to(_tipo || ':' || _valor, 'UTF8'), convert_to(v_segredo, 'UTF8'), 'sha256');
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_resumo_do_teste(text, text) FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.brizu_testes_gratis (resumo, tipo) VALUES (private.brizu_resumo_do_teste('controle', 'v1'), 'controle');

-- a caixa em que o e-mail cai: "+qualquer" não muda o destino, e o Gmail também ignora os pontos.
-- Mesma regra de caixaDe (src/lib/loja/limite-de-convites.server.ts).
CREATE FUNCTION private.brizu_caixa_do_email(_email text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path TO 'pg_catalog'
  AS $$
  SELECT CASE WHEN p.nome = '' OR p.casa = '' THEN NULL
              WHEN p.casa IN ('gmail.com', 'googlemail.com') THEN replace(p.nome, '.', '') || '@gmail.com'
              ELSE p.nome || '@' || p.casa END
    FROM (SELECT regexp_replace(split_part(e, '@', 1), '\+.*$', '') AS nome,
                 regexp_replace(split_part(e, '@', 2), '\.$', '') AS casa
            FROM (SELECT lower(btrim(coalesce(_email, ''))) AS e) AS x) AS p
$$;
REVOKE ALL ON FUNCTION private.brizu_caixa_do_email(text) FROM PUBLIC, anon, authenticated, service_role;

-- 'cnpj:' + raiz (a filial é do mesmo responsável) ou 'cpf:' + número; NULL se não for válido.
-- Dígitos do CNPJ como em src/lib/comum/cnpj.ts (vale para o alfanumérico).
CREATE FUNCTION private.brizu_documento_do_responsavel(_documento text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path TO 'pg_catalog'
  AS $$
DECLARE
  d text := regexp_replace(upper(coalesce(_documento, '')), '[^0-9A-Z]', '', 'g');
  v_base integer;
  v_soma integer;
  v_peso integer;
BEGIN
  IF d ~ '^(.)\1*$' OR NOT (d ~ '^[0-9A-Z]{12}[0-9]{2}$' OR d ~ '^[0-9]{11}$') THEN
    RETURN NULL;
  END IF;
  FOR v_base IN length(d) - 2 .. length(d) - 1 LOOP
    v_soma := 0;
    FOR i IN 1 .. v_base LOOP
      v_peso := v_base + 1 - i;
      v_peso := CASE WHEN length(d) = 14 THEN v_peso - 1 - 8 * ((v_peso - 1) / 8) ELSE v_peso - 1 END + 2;
      v_soma := v_soma + (ascii(substr(d, i, 1)) - 48) * v_peso;
    END LOOP;
    IF substr(d, v_base + 1, 1) <> (CASE WHEN v_soma % 11 < 2 THEN 0 ELSE 11 - v_soma % 11 END)::text THEN
      RETURN NULL;
    END IF;
  END LOOP;
  RETURN CASE length(d) WHEN 14 THEN 'cnpj:' || left(d, 8) ELSE 'cpf:' || d END;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_documento_do_responsavel(text) FROM PUBLIC, anon, authenticated, service_role;

-- só contam e-mail e telefone confirmados
CREATE FUNCTION private.brizu_resumos_do_responsavel(_uid uuid) RETURNS TABLE(resumo bytea, tipo text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT r.resumo, r.tipo
    FROM auth.users u
   CROSS JOIN LATERAL (VALUES
     (private.brizu_resumo_do_teste('conta', u.id::text), 'conta'),
     (private.brizu_resumo_do_teste('email',
        CASE WHEN u.email_confirmed_at IS NOT NULL THEN private.brizu_caixa_do_email(u.email) END), 'email'),
     (private.brizu_resumo_do_teste('telefone',
        CASE WHEN u.phone_confirmed_at IS NOT NULL THEN private.brizu_cadastro_fone_da_conta(u.phone) END), 'telefone')
   ) AS r(resumo, tipo)
   WHERE u.id = _uid AND r.resumo IS NOT NULL
$$;
REVOKE ALL ON FUNCTION private.brizu_resumos_do_responsavel(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_ja_usou_o_teste(_uid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_resumos_do_responsavel(_uid) r
      JOIN private.brizu_testes_gratis t ON t.resumo = r.resumo
     WHERE r.tipo IN ('conta', 'email'))
$$;
REVOKE ALL ON FUNCTION private.brizu_ja_usou_o_teste(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a barreira de shops (shops_00_tenant_mutation_barrier) deixa uma criação por vez: a segunda já vê a primeira
CREATE FUNCTION private.brizu_teste_gratis_ao_criar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  -- manutenção direta no banco; a API e o servidor entram como authenticator. 'trialing' é a criação pela plataforma
  -- e 'imported' ainda não tem responsável: a regra vale quando alguém reivindica
  IF session_user IN ('postgres', 'supabase_admin') OR NEW.plan_status = 'trialing'
     OR NEW.claim_status IS DISTINCT FROM 'claimed' THEN
    RETURN NEW;
  END IF;
  IF NEW.trial_ends_at > now() AND private.brizu_ja_usou_o_teste(NEW.owner_id) THEN
    NEW.trial_ends_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_teste_gratis_ao_criar() FROM PUBLIC, anon, authenticated, service_role;

-- registra o documento e diz se ele já foi usado no teste de outro estabelecimento
CREATE FUNCTION private.brizu_documento_de_outro_teste(_shop_id uuid, _documento text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_resumo bytea := private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(_documento));
BEGIN
  IF v_resumo IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_testes_gratis (resumo, tipo, estabelecimento) VALUES (v_resumo, 'documento', _shop_id)
  ON CONFLICT (resumo) DO NOTHING;
  RETURN (SELECT t.estabelecimento IS DISTINCT FROM _shop_id FROM private.brizu_testes_gratis t WHERE t.resumo = v_resumo);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_documento_de_outro_teste(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- depois da gravação de verdade: o INSERT que perde o endereço (ON CONFLICT DO NOTHING) não registra nada
CREATE FUNCTION private.brizu_registrar_teste_gratis() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin') OR NEW.claim_status IS DISTINCT FROM 'claimed' THEN
    RETURN NULL;
  END IF;
  IF NEW.trial_ends_at IS NULL AND NEW.plan = 'free' THEN
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'sem_teste');
  ELSIF EXISTS (SELECT 1 FROM private.brizu_resumos_do_responsavel(NEW.owner_id) r
                  JOIN private.brizu_testes_gratis t ON t.resumo = r.resumo WHERE r.tipo = 'telefone') THEN
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'telefone');
  END IF;
  -- criado já com plano pago, sem teste: a pessoa ainda não usou o dela
  IF NEW.trial_ends_at IS NULL AND NEW.plan <> 'free' THEN
    RETURN NULL;
  END IF;
  INSERT INTO private.brizu_testes_gratis (resumo, tipo, estabelecimento)
  SELECT r.resumo, r.tipo, NEW.id FROM private.brizu_resumos_do_responsavel(NEW.owner_id) r
  ON CONFLICT (resumo) DO NOTHING;
  -- a plataforma cria já com o documento; na tela ele chega depois (zz_teste_gratis_documento)
  IF NEW.trial_ends_at IS NOT NULL THEN
    PERFORM private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_registrar_teste_gratis() FROM PUBLIC, anon, authenticated, service_role;

-- o CNPJ chega depois da criação. Corta para 3 dias, e não na hora: a pessoa já pode ter cadastrado clientes. Quem já
-- tinha usado o documento não perde nada. Teste dado pela plataforma ('trialing' ou concessão vigente) não é cortado.
CREATE FUNCTION private.brizu_documento_no_teste_gratis() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin')
     OR NEW.cnpj IS NOT DISTINCT FROM OLD.cnpj
     OR NEW.claim_status IS DISTINCT FROM 'claimed'
     OR NEW.trial_ends_at IS NULL OR NEW.trial_ends_at <= now() THEN
    RETURN NEW;
  END IF;
  IF NOT private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj) OR NEW.plan_status = 'trialing'
     OR EXISTS (SELECT 1 FROM public.subscription_overrides o
                 WHERE o.shop_id = NEW.id AND o.active AND (o.expires_at IS NULL OR o.expires_at > now())) THEN
    RETURN NEW;
  END IF;
  NEW.trial_ends_at := least(NEW.trial_ends_at, now() + interval '3 days');
  INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'documento')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_documento_no_teste_gratis() FROM PUBLIC, anon, authenticated, service_role;

-- estabelecimento importado que ganha responsável (redeem_shop_claim_invite): já existe, então não passa pela criação
CREATE FUNCTION private.brizu_teste_gratis_ao_reivindicar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin') OR NEW.plan_status = 'trialing'
     OR OLD.claim_status IS NOT DISTINCT FROM 'claimed' OR NEW.claim_status IS DISTINCT FROM 'claimed'
     OR NEW.trial_ends_at IS NULL OR NEW.trial_ends_at <= now() THEN
    RETURN NEW;
  END IF;
  IF private.brizu_ja_usou_o_teste(NEW.owner_id) THEN
    NEW.trial_ends_at := NULL;
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'sem_teste')
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_resumos_do_responsavel(NEW.owner_id) r
               JOIN private.brizu_testes_gratis t ON t.resumo = r.resumo WHERE r.tipo = 'telefone') THEN
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'telefone')
    ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO private.brizu_testes_gratis (resumo, tipo, estabelecimento)
  SELECT r.resumo, r.tipo, NEW.id FROM private.brizu_resumos_do_responsavel(NEW.owner_id) r
  ON CONFLICT (resumo) DO NOTHING;
  IF private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj) THEN
    NEW.trial_ends_at := least(NEW.trial_ends_at, now() + interval '3 days');
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'documento')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_teste_gratis_ao_reivindicar() FROM PUBLIC, anon, authenticated, service_role;

-- quem já usou, antes de os gatilhos existirem: donos e documentos de hoje
INSERT INTO private.brizu_testes_gratis (resumo, tipo, estabelecimento, usado_em)
SELECT DISTINCT ON (r.resumo) r.resumo, r.tipo, s.id, s.created_at
  FROM public.shops s
 CROSS JOIN LATERAL (
   SELECT x.resumo, x.tipo FROM private.brizu_resumos_do_responsavel(s.owner_id) x
   UNION ALL
   SELECT private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(s.cnpj)), 'documento'
 ) AS r
 WHERE s.claim_status = 'claimed' AND s.trial_ends_at IS NOT NULL AND r.resumo IS NOT NULL
   AND s.created_at > now() - interval '24 months'
 ORDER BY r.resumo, s.created_at
ON CONFLICT (resumo) DO NOTHING;

-- "zz": depois das guardas de coluna, que recusam trial_ends_at trocado por quem edita
CREATE TRIGGER zz_teste_gratis_ao_criar BEFORE INSERT ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_teste_gratis_ao_criar();
CREATE TRIGGER zz_teste_gratis_registrado AFTER INSERT ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_registrar_teste_gratis();
CREATE TRIGGER zz_teste_gratis_reivindicado BEFORE UPDATE OF owner_id ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_teste_gratis_ao_reivindicar();
CREATE TRIGGER zz_teste_gratis_documento BEFORE UPDATE OF cnpj ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_documento_no_teste_gratis();

-- a tela de criação pergunta sobre a própria pessoa, nunca sobre um e-mail, telefone ou documento digitado
CREATE FUNCTION public.brizu_ja_usei_o_teste_gratis() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$ SELECT auth.uid() IS NOT NULL AND private.brizu_ja_usou_o_teste(auth.uid()) $$;
REVOKE ALL ON FUNCTION public.brizu_ja_usei_o_teste_gratis() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ja_usei_o_teste_gratis() TO authenticated;

-- o aviso do painel: 'sem_teste', 'encurtado' ou NULL. O caso do telefone é só da plataforma, e o que ela concedeu depois
-- apaga o aviso
CREATE FUNCTION public.brizu_situacao_do_teste_gratis(_shop_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT CASE c.motivo WHEN 'documento' THEN 'encurtado' ELSE 'sem_teste' END
    FROM private.brizu_casos_do_teste_gratis c JOIN public.shops s ON s.id = c.estabelecimento
   WHERE c.estabelecimento = _shop_id AND auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())
     AND ((c.motivo = 'sem_teste' AND s.trial_ends_at IS NULL)
          OR (c.motivo = 'documento' AND s.trial_ends_at <= c.criado_em + interval '3 days'))
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.brizu_situacao_do_teste_gratis(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_situacao_do_teste_gratis(uuid) TO authenticated;

CREATE FUNCTION public.brizu_casos_do_teste_gratis()
  RETURNS TABLE(id uuid, name text, motivo text, criado_em timestamptz, trial_ends_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT s.id, s.name, c.motivo, c.criado_em, s.trial_ends_at
    FROM private.brizu_casos_do_teste_gratis c JOIN public.shops s ON s.id = c.estabelecimento
   ORDER BY c.criado_em DESC, s.id LIMIT 200
$$;
REVOKE ALL ON FUNCTION public.brizu_casos_do_teste_gratis() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_casos_do_teste_gratis() TO service_role;

-- LGPD: a exportação diz que o registro existe, sem o resumo, e só o que esta conta registrou: o mesmo e-mail ou telefone
-- (número reciclado) registrado por outra conta não aparece
CREATE FUNCTION public.brizu_registro_do_teste_gratis(_user_id uuid)
  RETURNS TABLE(dado text, usado_em timestamptz, guardado_ate timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT t.tipo, t.usado_em, t.usado_em + interval '24 months'
    FROM private.brizu_resumos_do_responsavel(_user_id) r
    JOIN private.brizu_testes_gratis t ON t.resumo = r.resumo
   WHERE r.tipo = 'conta'
      OR t.estabelecimento IN (SELECT s.id FROM public.shops s WHERE s.owner_id = _user_id
                               UNION ALL
                               SELECT c.estabelecimento FROM private.brizu_resumos_do_responsavel(_user_id) x
                                 JOIN private.brizu_testes_gratis c ON c.resumo = x.resumo WHERE x.tipo = 'conta')
   ORDER BY t.tipo
$$;
REVOKE ALL ON FUNCTION public.brizu_registro_do_teste_gratis(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_registro_do_teste_gratis(uuid) TO service_role;

CREATE FUNCTION private.brizu_apagar_testes_gratis_antigos() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_total integer;
BEGIN
  DELETE FROM private.brizu_testes_gratis
   WHERE tipo <> 'controle' AND usado_em < now() - interval '24 months';
  GET DIAGNOSTICS v_total = ROW_COUNT;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_apagar_testes_gratis_antigos() FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('brizu-retencao-teste-gratis', '41 6 * * *',
      'SELECT private.brizu_apagar_testes_gratis_antigos()');
  ELSE
    RAISE WARNING 'pg_cron ausente: brizu-retencao-teste-gratis NÃO agendada';
  END IF;
END $$;

-- Licenças e Planos mostra o plano que vale, e não o gravado: com uma concessão vigente, uma cobrança posterior regrava o
-- plano pago, e a tela oferecia como "maior" um plano menor que o concedido. O resto é igual à 20261124003335.
CREATE OR REPLACE FUNCTION public.brizu_uso_das_licencas(_desde timestamptz)
  RETURNS TABLE(id uuid, name text, plan text, plan_status text, suspensa_em timestamptz,
                profissionais_ativos integer, profissionais_limite integer, agendamentos integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT s.id, s.name, (SELECT e.plan FROM public.get_effective_plan(s.id) e), s.plan_status, s.suspensa_em,
         (SELECT count(*)::integer FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         private.brizu_teto_de_profissionais(s.id),
         (SELECT count(*)::integer FROM public.appointments a WHERE a.shop_id = s.id AND a.created_at >= _desde)
    FROM public.shops s
   ORDER BY s.created_at DESC, s.id
$$;

-- iguais às da 20261124001360, menos num ponto: sem período grátis, os profissionais do pré-cadastro entram inativos.
-- Ativos, o limite do plano (20261124003335) recusaria a reivindicação inteira.
CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim(_token_hash text, _user_id uuid) RETURNS TABLE(ok boolean, shop_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
BEGIN
  SELECT * INTO v_inv FROM public.pre_registration_claim_invites
   WHERE token_hash=_token_hash FOR UPDATE;
  IF v_inv.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'invite_not_found'; RETURN; END IF;
  IF v_inv.status <> 'ACTIVE' THEN RETURN QUERY SELECT false,NULL::uuid,'invite_inactive'; RETURN; END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.pre_registration_claim_invites SET status='EXPIRED' WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'invite_expired'; RETURN;
  END IF;

  SELECT * INTO v_pre FROM public.pre_registered_businesses
   WHERE id=v_inv.pre_registration_id FOR UPDATE;
  IF v_pre.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'pre_registration_not_found'; RETURN; END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED','ONBOARDING','ACTIVE','PUBLISHED') THEN
    RETURN QUERY SELECT false,v_pre.claimed_shop_id,'already_claimed'; RETURN;
  END IF;
  IF v_pre.status IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED') THEN
    RETURN QUERY SELECT false,NULL::uuid,'pre_registration_ineligible'; RETURN;
  END IF;
  IF v_pre.ownership_verified_at IS NULL THEN
    UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED' WHERE id=v_pre.id;
    UPDATE public.pre_registration_claim_invites
       SET claim_started_at=coalesce(claim_started_at,now()) WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'ownership_verification_required'; RETURN;
  END IF;

  UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED'
   WHERE id=v_pre.id AND status IN ('INVITED','LINK_OPENED');

  IF NOT public.reserve_pre_registration_slug(v_pre.id) THEN
    RETURN QUERY SELECT false,NULL::uuid,'slug_conflict'; RETURN;
  END IF;

  INSERT INTO public.shops(
    owner_id,name,slug,phone,whatsapp,email,address,city,state,zip,description,
    latitude,longitude,plan,plan_status,trial_ends_at,marketplace_visible,
    source,import_id,source_platform,source_url,claim_status,claimed_at,
    needs_owner_review,payment_methods,amenities,bookings_enabled
  ) VALUES (
    _user_id,v_pre.name,v_pre.slug,v_pre.phone,v_pre.whatsapp_candidate,v_pre.email,
    v_pre.address,v_pre.city,v_pre.state,v_pre.zip,v_pre.description,
    v_pre.latitude,v_pre.longitude,'free','active',now()+interval '7 days',false,
    'pre_registration',v_pre.import_id,v_pre.source,v_pre.source_url,'claimed',now(),
    true,
    ARRAY(SELECT jsonb_array_elements_text(v_pre.payment_methods)),
    v_pre.amenities,false
  ) RETURNING id INTO v_shop_id;

  INSERT INTO public.shop_members(shop_id,user_id,role)
  VALUES(v_shop_id,_user_id,'owner')
  ON CONFLICT ON CONSTRAINT shop_members_shop_id_user_id_key DO NOTHING;

  INSERT INTO public.services(shop_id,name,category,price,duration_minutes,active,public_visible)
  SELECT v_shop_id,
    left(trim(s.item->>'nome'),120),
    nullif(left(trim(coalesce(s.item->>'categoria','')),120),''),
    greatest(0,coalesce((s.item->>'valor_centavos')::numeric/100,0)),
    CASE WHEN coalesce((s.item->>'duracao_min')::integer,0)>0
         THEN (s.item->>'duracao_min')::integer ELSE 30 END,
    true,false
  FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY AS s(item,ord)
  WHERE nullif(trim(s.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY p(item,ord)
      WHERE p.ord<s.ord AND lower(trim(p.item->>'nome'))=lower(trim(s.item->>'nome'))
    );

  INSERT INTO public.professionals(shop_id,name,photo_url,active)
  SELECT v_shop_id,left(trim(p.item->>'nome'),120),nullif(p.item->>'storage_path',''),
    private.brizu_teto_de_profissionais(v_shop_id) IS NULL
  FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY AS p(item,ord)
  WHERE nullif(trim(p.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY q(item,ord)
      WHERE q.ord<p.ord AND lower(trim(q.item->>'nome'))=lower(trim(p.item->>'nome'))
    );

  UPDATE public.pre_registered_businesses
     SET status='CLAIMED',claimed_shop_id=v_shop_id,claimed_by=_user_id,claimed_at=now()
   WHERE id=v_pre.id;
  UPDATE public.pre_registration_claim_invites
     SET status='USED',used_at=now(),used_by=_user_id WHERE id=v_inv.id;
  UPDATE public.pre_registration_claim_requests
     SET status='COMPLETED',reviewed_at=coalesce(reviewed_at,now())
   WHERE pre_registration_id=v_pre.id AND requester_id=_user_id
     AND status IN ('PENDING','IN_REVIEW','VERIFIED');
  INSERT INTO public.pre_registration_events(pre_registration_id,event_type,actor_id,metadata)
  VALUES(v_pre.id,'CLAIM_COMPLETED',_user_id,
    jsonb_build_object('shop_id',v_shop_id,'slug',v_pre.slug));

  RETURN QUERY SELECT true,v_shop_id,NULL::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim_scoped(_token_hash text, _user_id uuid, _vertical text) RETURNS TABLE(ok boolean, shop_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
  v_business_type text;
BEGIN
  -- identidade nunca vem por parâmetro para um chamador autenticado
  IF auth.uid() IS NOT NULL AND _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN QUERY SELECT false, NULL::uuid, 'forbidden_identity';
    RETURN;
  END IF;
  IF _vertical NOT IN ('BARBER', 'BEAUTY') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_vertical';
    RETURN;
  END IF;

  SELECT invite.* INTO v_inv
  FROM public.pre_registration_claim_invites invite
  JOIN public.pre_registered_businesses preregistration
    ON preregistration.id = invite.pre_registration_id
  WHERE invite.token_hash = _token_hash
    AND preregistration.vertical = _vertical
  FOR UPDATE OF invite;

  IF v_inv.id IS NULL THEN RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN; END IF;
  IF v_inv.status <> 'ACTIVE' THEN RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN; END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.pre_registration_claim_invites SET status = 'EXPIRED' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  SELECT * INTO v_pre
  FROM public.pre_registered_businesses
  WHERE id = v_inv.pre_registration_id AND vertical = _vertical
  FOR UPDATE;

  IF v_pre.id IS NULL THEN RETURN QUERY SELECT false, NULL::uuid, 'pre_registration_not_found'; RETURN; END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED', 'ONBOARDING', 'ACTIVE', 'PUBLISHED') THEN
    RETURN QUERY SELECT false, v_pre.claimed_shop_id, 'already_claimed'; RETURN;
  END IF;
  IF v_pre.status IN ('INVALID', 'DUPLICATE', 'OPTED_OUT', 'SUSPENDED') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'pre_registration_ineligible'; RETURN;
  END IF;
  IF v_pre.ownership_verified_at IS NULL THEN
    UPDATE public.pre_registered_businesses SET status = 'CLAIM_STARTED'
    WHERE id = v_pre.id AND vertical = _vertical;
    UPDATE public.pre_registration_claim_invites
    SET claim_started_at = coalesce(claim_started_at, now()) WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'ownership_verification_required'; RETURN;
  END IF;

  IF NOT public.reserve_pre_registration_slug(v_pre.id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slug_conflict'; RETURN;
  END IF;

  -- Brizu: um motor só (constraint shops_motor_brizu, migração 20261124000400).
  -- Antes, BEAUTY gravava 'salao' e a reivindicação falhava na constraint. O
  -- pré-cadastro não traz ramos; o dono escolhe no assistente /configurar.
  v_business_type := 'barbearia';

  INSERT INTO public.shops(
    owner_id, business_type, name, slug, phone, whatsapp, email, address, city, state, zip,
    description, latitude, longitude, plan, plan_status, trial_ends_at, marketplace_visible,
    source, import_id, source_platform, source_url, claim_status, claimed_at,
    needs_owner_review, payment_methods, amenities, bookings_enabled
  ) VALUES (
    _user_id, v_business_type, v_pre.name, v_pre.slug, v_pre.phone,
    v_pre.whatsapp_candidate, v_pre.email, v_pre.address, v_pre.city, v_pre.state, v_pre.zip,
    v_pre.description, v_pre.latitude, v_pre.longitude, 'free', 'active', now() + interval '7 days',
    false, 'pre_registration', v_pre.import_id, v_pre.source, v_pre.source_url, 'claimed', now(),
    true, ARRAY(SELECT jsonb_array_elements_text(v_pre.payment_methods)), v_pre.amenities, false
  ) RETURNING id INTO v_shop_id;

  INSERT INTO public.shop_members(shop_id, user_id, role)
  VALUES(v_shop_id, _user_id, 'owner')
  ON CONFLICT ON CONSTRAINT shop_members_shop_id_user_id_key DO NOTHING;

  INSERT INTO public.services(shop_id, name, category, price, duration_minutes, active, public_visible)
  SELECT v_shop_id,
    left(trim(service.item->>'nome'), 120),
    nullif(left(trim(coalesce(service.item->>'categoria', '')), 120), ''),
    greatest(0, coalesce((service.item->>'valor_centavos')::numeric / 100, 0)),
    CASE WHEN coalesce((service.item->>'duracao_min')::integer, 0) > 0
      THEN (service.item->>'duracao_min')::integer ELSE 30 END,
    true,
    false
  FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY AS service(item, ord)
  WHERE nullif(trim(service.item->>'nome'), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY previous(item, ord)
      WHERE previous.ord < service.ord
        AND lower(trim(previous.item->>'nome')) = lower(trim(service.item->>'nome'))
    );

  INSERT INTO public.professionals(shop_id, name, photo_url, active)
  SELECT v_shop_id,
    left(trim(professional.item->>'nome'), 120),
    nullif(professional.item->>'storage_path', ''),
    private.brizu_teto_de_profissionais(v_shop_id) IS NULL
  FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY AS professional(item, ord)
  WHERE nullif(trim(professional.item->>'nome'), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY previous(item, ord)
      WHERE previous.ord < professional.ord
        AND lower(trim(previous.item->>'nome')) = lower(trim(professional.item->>'nome'))
    );

  -- Caminha a máquina de estados: INVITED|LINK_OPENED -> CLAIM_STARTED -> CLAIMED.
  -- Sem este passo o trigger validate_pre_registration_transition aborta o resgate.
  UPDATE public.pre_registered_businesses
     SET status = 'CLAIM_STARTED'
   WHERE id = v_pre.id AND vertical = _vertical
     AND status IN ('INVITED','LINK_OPENED');

  UPDATE public.pre_registered_businesses
  SET status = 'CLAIMED', claimed_shop_id = v_shop_id, claimed_by = _user_id, claimed_at = now()
  WHERE id = v_pre.id AND vertical = _vertical;
  UPDATE public.pre_registration_claim_invites
  SET status = 'USED', used_at = now(), used_by = _user_id WHERE id = v_inv.id;
  UPDATE public.pre_registration_claim_requests
  SET status = 'COMPLETED', reviewed_at = coalesce(reviewed_at, now())
  WHERE pre_registration_id = v_pre.id AND requester_id = _user_id
    AND status IN ('PENDING', 'IN_REVIEW', 'VERIFIED');
  INSERT INTO public.pre_registration_events(pre_registration_id, event_type, actor_id, metadata)
  VALUES(
    v_pre.id,
    'CLAIM_COMPLETED',
    _user_id,
    jsonb_build_object('shop_id', v_shop_id, 'slug', v_pre.slug, 'vertical', _vertical)
  );

  RETURN QUERY SELECT true, v_shop_id, NULL::text;
END
$$;

COMMIT;
