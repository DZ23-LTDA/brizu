-- R64: o limite de profissionais do plano vale em todo caminho, não só no cadastro.
--
-- Antes: a única trava era a política dz23_professional_limit, só FOR INSERT. Quem tem plano de 1 profissional cadastrava,
-- desativava, cadastrava outro e reativava todos por UPDATE pela API. save_professional_with_services, chamável por
-- qualquer dona, grava por cima da RLS e não conferia nada. No cadastro em lote e em dois pedidos ao mesmo tempo, a
-- política contava pela foto do começo do comando e deixava todos passarem. E plano sem linha em plan_entitlements
-- valia como sem limite.
-- Agora: um gatilho confere depois de cada ativação (cadastro ativo, reativação ou troca de estabelecimento), com uma
-- trava por estabelecimento, seja qual for o caminho. Quem já está acima do limite não perde ninguém e continua editando;
-- só não ativa mais. Plano não incluído ou desconhecido não permite ativar.
-- plan_entitlements continua a fonte única do número; nem ela nem shops.plan mudam aqui.
-- Rollback: docs/deploy/rollback/20261124003335-desfaz-teto-de-profissionais.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

-- NULL = sem limite. Plano não incluído, desconhecido ou estabelecimento inexistente = 0.
CREATE FUNCTION private.brizu_teto_de_profissionais(_shop_id uuid) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_teto integer;
BEGIN
  SELECT CASE WHEN e.included THEN e.limit_value ELSE 0 END
    INTO v_teto
    FROM private.brizu_plano_acesso(_shop_id) AS st
    LEFT JOIN public.plan_entitlements AS e
      ON e.vertical = st.vertical
     AND e.feature = 'profissionais_limite'
     AND e.tier = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  RETURN v_teto;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_teto_de_profissionais(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.brizu_conferir_teto_de_profissionais() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_teto integer;
BEGIN
  -- manutenção direta no banco; a API e o servidor entram como authenticator
  IF session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NULL;
  END IF;

  -- a contagem vem depois da trava, em outra instrução: enxerga quem acabou de gravar
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('brizu-teto-de-profissionais:' || NEW.shop_id::text, 0));
  v_teto := private.brizu_teto_de_profissionais(NEW.shop_id);
  IF v_teto IS NOT NULL
     AND (SELECT count(*) FROM public.professionals p WHERE p.shop_id = NEW.shop_id AND p.active) > v_teto THEN
    RAISE EXCEPTION 'limite_de_profissionais'
      USING ERRCODE = '23514', DETAIL = format('limite: %s', v_teto);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_conferir_teto_de_profissionais() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER teto_de_profissionais_ao_cadastrar
  AFTER INSERT ON public.professionals
  FOR EACH ROW WHEN (NEW.active)
  EXECUTE FUNCTION private.brizu_conferir_teto_de_profissionais();
CREATE TRIGGER teto_de_profissionais_ao_ativar
  AFTER UPDATE ON public.professionals
  FOR EACH ROW WHEN (NEW.active AND (NOT OLD.active OR NEW.shop_id <> OLD.shop_id))
  EXECUTE FUNCTION private.brizu_conferir_teto_de_profissionais();

-- a política contava pela foto do começo do comando e respondia "sem permissão"
DROP POLICY dz23_professional_limit ON public.professionals;

-- o assistente inicial pergunta antes de cadastrar cada pessoa: a mesma conta do gatilho
CREATE OR REPLACE FUNCTION public.dz23_within_professional_limit(_shop_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_teto integer;
BEGIN
  IF session_user IN ('supabase_admin', 'postgres') THEN
    RETURN true;
  END IF;
  IF coalesce(auth.role(), '') <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.is_shop_member(_shop_id, auth.uid())) THEN
    RETURN false;
  END IF;
  v_teto := private.brizu_teto_de_profissionais(_shop_id);
  RETURN v_teto IS NULL
      OR (SELECT count(*) FROM public.professionals p WHERE p.shop_id = _shop_id AND p.active) < v_teto;
END;
$$;
COMMENT ON FUNCTION public.dz23_within_professional_limit(uuid) IS
  'Cabe mais um profissional ativo no plano? Só para quem é do estabelecimento. Quem barra é o gatilho de professionals.';

-- ficou sem chamador: devolvia NULL tanto para "sem limite" quanto para "plano desconhecido"
DROP FUNCTION public.dz23_entitlement_limit(uuid, text);

-- Licenças e Planos: o mesmo limite que o gatilho aplica (teste e concessão inclusos), contado no banco
CREATE FUNCTION public.brizu_uso_das_licencas(_desde timestamptz)
  RETURNS TABLE(id uuid, name text, plan text, plan_status text, suspensa_em timestamptz,
                profissionais_ativos integer, profissionais_limite integer, agendamentos integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT s.id, s.name, s.plan, s.plan_status, s.suspensa_em,
         (SELECT count(*)::integer FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         private.brizu_teto_de_profissionais(s.id),
         (SELECT count(*)::integer FROM public.appointments a WHERE a.shop_id = s.id AND a.created_at >= _desde)
    FROM public.shops s
   ORDER BY s.created_at DESC, s.id
$$;
REVOKE ALL ON FUNCTION public.brizu_uso_das_licencas(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_uso_das_licencas(timestamptz) TO service_role;
COMMENT ON FUNCTION public.brizu_uso_das_licencas(timestamptz) IS
  'Uso de cada estabelecimento para a tela Licenças e Planos. profissionais_limite NULL = sem limite. Só service_role.';

COMMIT;
