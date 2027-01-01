-- Domínio próprio da vitrine (PLANO-BRIZU 1.232), parte de banco: cadastro, prova de posse e resolução.
--
--   * todo plano pago tem o recurso. Quem fica de fora está em private.brizu_planos_sem_dominio (a regra
--     comercial é da dona e muda sem migração); hoje, teste e gratuito.
--   * cadastrar e remover: só a dona PRINCIPAL (shops.owner_id); a sócia vê. Até 3 por estabelecimento.
--   * a posse é um TXT _brizu.<domínio>, conferido no SERVIDOR; só o service_role marca verificado.
--     O código de um domínio pendente vence em 7 dias. "www." e ponto final não fazem outro domínio.
--     Dois estabelecimentos podem ter o mesmo domínio pendente; quem prova por último fica com ele.
--   * a rotina brizu-reconferir-dominios relê o TXT todo dia: 3 falhas seguidas, ou 7 dias sem
--     conferência, e o domínio para de responder.
--   * a resolução devolve o apelido só de domínio ativo, com o plano valendo e a vitrine publicada
--     (a mesma projeção da página pública). Domínio já conferido e hoje inativo devolve ''.
--
-- Certificado, apontamento (CNAME/A) e o proxy são da fase de servidor.
-- Ordem: banco antes do app. Desfazer: docs/deploy/rollback/20261124003755-desfaz-dominio-proprio.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

-- em tabela própria: plan_entitlements só é gravada pela carga inicial, que a página de preços espelha
CREATE TABLE private.brizu_planos_sem_dominio (tier text PRIMARY KEY);
REVOKE ALL ON TABLE private.brizu_planos_sem_dominio FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_planos_sem_dominio (tier) VALUES ('free'), ('trial');

CREATE TABLE public.brizu_dominios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  dominio text NOT NULL CHECK (
    length(dominio) <= 253
    AND dominio ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(xn--[a-z0-9-]{2,59}|[a-z]{2,63})$'
    AND dominio !~ '^www\.'
    AND dominio !~ '(^|\.)(brizu\.com\.br|dz23\.com\.br|localhost|local|internal|invalid|arpa)$'),
  codigo text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
  codigo_expira_em timestamptz NOT NULL DEFAULT now() + interval '7 days',
  verificado_em timestamptz,
  conferido_em timestamptz,
  tentado_em timestamptz,
  falhas smallint NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, dominio)
);
-- um domínio verificado é de um estabelecimento só; pendente de outro não atrapalha o dono de verdade
CREATE UNIQUE INDEX brizu_dominios_verificado_unico ON public.brizu_dominios (dominio) WHERE verificado_em IS NOT NULL;
ALTER TABLE public.brizu_dominios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_dominios FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.brizu_dominios IS
  'Brizu: domínio próprio da vitrine (1.232). Sem acesso direto: só pelas rotinas brizu_dominio*.';

CREATE FUNCTION private.brizu_dominio_normal(_dominio text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT regexp_replace(rtrim(lower(btrim(_dominio)), '.'), '^www\.', '')
$$;

-- ativo: conferido há menos de 7 dias e sem 3 falhas seguidas
CREATE FUNCTION private.brizu_dominio_ativo(d public.brizu_dominios) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT d.verificado_em IS NOT NULL AND d.falhas < 3 AND d.conferido_em > pg_catalog.now() - interval '7 days'
$$;

CREATE FUNCTION private.brizu_dona_principal(_shop_id uuid, _user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT public.brizu_dona_da_loja(_shop_id, _user_id) IS TRUE
     AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = _user_id)
$$;
REVOKE ALL ON FUNCTION private.brizu_dominio_normal(text), private.brizu_dominio_ativo(public.brizu_dominios),
  private.brizu_dona_principal(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o plano do estabelecimento, sem o atalho de servidor do dz23_has_entitlement
CREATE FUNCTION private.brizu_plano_tem_dominio(_shop_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.dz23_plan_state(_shop_id) st
     WHERE st.access IN ('FULL', 'TRIAL', 'GRACE')
       AND NOT EXISTS (SELECT 1 FROM private.brizu_planos_sem_dominio x
                        WHERE x.tier = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END))
$$;
REVOKE ALL ON FUNCTION private.brizu_plano_tem_dominio(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_dominios_da_loja(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'dominio: restrito à dona' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'no_plano', private.brizu_plano_tem_dominio(_shop_id),
    'pode_mudar', private.brizu_dona_principal(_shop_id, auth.uid()),
    'dominios', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', d.id, 'dominio', d.dominio, 'codigo', d.codigo,
                   'vencido', d.verificado_em IS NULL AND d.codigo_expira_em <= pg_catalog.now(),
                   'estado', CASE WHEN d.verificado_em IS NULL THEN 'aguardando'
                                  WHEN private.brizu_dominio_ativo(d) THEN 'ativo' ELSE 'problema' END)
                   ORDER BY d.criado_em, d.id), '[]'::jsonb)
                   FROM public.brizu_dominios d WHERE d.shop_id = _shop_id));
END $$;

CREATE FUNCTION public.brizu_dominio_cadastrar(_shop_id uuid, _dominio text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_dominio text := private.brizu_dominio_normal(_dominio);
  v public.brizu_dominios;
BEGIN
  IF auth.uid() IS NULL OR NOT private.brizu_dona_principal(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'dominio: restrito à dona principal' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_plano_tem_dominio(_shop_id) THEN
    RAISE EXCEPTION 'dominio: não faz parte do plano' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-dominio:' || _shop_id::text, 0));
  SELECT * INTO v FROM public.brizu_dominios d WHERE d.shop_id = _shop_id AND d.dominio = v_dominio;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM public.brizu_dominios d WHERE d.shop_id = _shop_id) >= 3 THEN
      RAISE EXCEPTION 'dominio: até 3 por estabelecimento' USING ERRCODE = '54000';
    END IF;
    INSERT INTO public.brizu_dominios (shop_id, dominio) VALUES (_shop_id, v_dominio) RETURNING * INTO v;
  ELSIF v.verificado_em IS NULL AND v.codigo_expira_em <= pg_catalog.now() THEN
    -- o código vencido não serve mais: pedir de novo gera outro
    UPDATE public.brizu_dominios d
       SET codigo = pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
           codigo_expira_em = pg_catalog.now() + interval '7 days'
     WHERE d.id = v.id RETURNING * INTO v;
  END IF;
  RETURN jsonb_build_object('id', v.id, 'dominio', v.dominio, 'codigo', v.codigo, 'verificado_em', v.verificado_em);
END $$;

CREATE FUNCTION public.brizu_dominio_remover(_shop_id uuid, _id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT private.brizu_dona_principal(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'dominio: restrito à dona principal' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.brizu_dominios d WHERE d.id = _id AND d.shop_id = _shop_id;
  RETURN FOUND;
END $$;

-- chamada pelo servidor DEPOIS de ler o TXT; _ator é a pessoa que pediu a conferência
CREATE FUNCTION public.brizu_dominio_verificado(_ator uuid, _id uuid, _codigo text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v public.brizu_dominios;
BEGIN
  -- a fila pelo nome vem ANTES de travar a linha: duas lojas conferindo o mesmo domínio não se cruzam
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-dominio-nome:' || d.dominio, 0))
     FROM public.brizu_dominios d WHERE d.id = _id;
  SELECT * INTO v FROM public.brizu_dominios d WHERE d.id = _id AND d.codigo = _codigo FOR UPDATE;
  IF NOT FOUND OR NOT private.brizu_dona_principal(v.shop_id, _ator)
     OR NOT private.brizu_plano_tem_dominio(v.shop_id)
     OR (v.verificado_em IS NULL AND v.codigo_expira_em <= pg_catalog.now()) THEN
    RETURN false;
  END IF;
  UPDATE public.brizu_dominios d SET verificado_em = NULL WHERE d.dominio = v.dominio AND d.id <> v.id;
  UPDATE public.brizu_dominios d SET verificado_em = pg_catalog.now(), conferido_em = pg_catalog.now(), falhas = 0
   WHERE d.id = v.id;
  RETURN true;
END $$;

CREATE FUNCTION public.brizu_dominio_resolver(_dominio text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT CASE WHEN private.brizu_dominio_ativo(d) AND private.brizu_plano_tem_dominio(d.shop_id) THEN
           -- a regra da vitrine: o apelido tem de casar com exatamente um perfil publicado, e ser o dela
           coalesce((SELECT p.slug FROM dz23_public_projection.barber_catalog_profiles_scoped p
                      WHERE p.shop_id = d.shop_id AND p.published
                        AND (SELECT count(*) FROM dz23_public_projection.barber_catalog_profiles_scoped o
                              WHERE o.slug = p.slug AND o.published) = 1
                      LIMIT 1), '')
         ELSE '' END
    FROM public.brizu_dominios d
   WHERE d.dominio = private.brizu_dominio_normal(_dominio) AND d.verificado_em IS NOT NULL
$$;

-- o app guarda a lista por um minuto: nome que ninguém provou não vira consulta
CREATE FUNCTION public.brizu_dominios_conhecidos() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT coalesce(pg_catalog.array_agg(d.dominio), '{}') FROM public.brizu_dominios d WHERE d.verificado_em IS NOT NULL
$$;

CREATE FUNCTION public.brizu_dominios_a_reconferir(_limite integer) RETURNS TABLE (id uuid, dominio text, codigo text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT d.id, d.dominio, d.codigo FROM public.brizu_dominios d
   WHERE d.verificado_em IS NOT NULL AND (d.falhas > 0 OR d.conferido_em < pg_catalog.now() - interval '20 hours')
   ORDER BY d.tentado_em NULLS FIRST, d.conferido_em
   LIMIT greatest(0, least(_limite, 200))
$$;

-- _resultado: 'ok' (TXT certo), 'falhou' (o DNS respondeu e não está lá) ou 'sem_resposta' (não conta)
CREATE FUNCTION public.brizu_dominio_reconferido(_id uuid, _codigo text, _resultado text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF _resultado NOT IN ('ok', 'falhou', 'sem_resposta') THEN
    RAISE EXCEPTION 'dominio: resultado desconhecido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.brizu_dominios d
     SET tentado_em = pg_catalog.now(),
         conferido_em = CASE WHEN _resultado = 'ok' THEN pg_catalog.now() ELSE d.conferido_em END,
         -- duas execuções da rotina juntas não contam a mesma falha duas vezes
         falhas = CASE WHEN _resultado = 'ok' THEN 0
                       WHEN _resultado = 'falhou' AND (d.tentado_em IS NULL
                            OR d.tentado_em < pg_catalog.now() - interval '50 minutes') THEN least(d.falhas + 1, 100)
                       ELSE d.falhas END
   WHERE d.id = _id AND d.codigo = _codigo AND d.verificado_em IS NOT NULL;
END $$;

CREATE FUNCTION public.brizu_agendar_dominios() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-reconferir-dominios', '17 * * * *', 'reconferir-dominios');
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_dominios_da_loja(uuid), public.brizu_dominio_cadastrar(uuid, text),
  public.brizu_dominio_remover(uuid, uuid), public.brizu_dominio_verificado(uuid, uuid, text),
  public.brizu_dominio_resolver(text), public.brizu_dominios_conhecidos(), public.brizu_dominios_a_reconferir(integer),
  public.brizu_dominio_reconferido(uuid, text, text), public.brizu_agendar_dominios()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dominios_da_loja(uuid), public.brizu_dominio_cadastrar(uuid, text),
  public.brizu_dominio_remover(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_dominio_verificado(uuid, uuid, text), public.brizu_dominio_resolver(text),
  public.brizu_dominios_conhecidos(), public.brizu_dominios_a_reconferir(integer),
  public.brizu_dominio_reconferido(uuid, text, text), public.brizu_agendar_dominios() TO service_role;

SELECT public.brizu_agendar_dominios();

COMMIT;
