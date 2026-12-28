-- Desfaz a 20261124003446. REABRE a falha: o documento informado depois que o teste acaba deixa de contar, e a plataforma
-- não é avisada de assinatura nova ligada a uma contestação perdida. Volte o app antes. APAGA o registro das contestações;
-- aplicar de novo recupera só as abertas nos últimos 400 dias, na conferência diária: as mais antigas se perdem, então copie
-- antes a private.brizu_contestacoes_perdidas. Os documentos já registrados ficam, e ninguém ganha nem perde período de teste.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_conferir_contestacoes_perdidas(jsonb, text[], jsonb);
DROP TRIGGER zz_guardar_assinatura_de_quem_saiu ON public.stripe_subscriptions;
DROP TRIGGER zz_guardar_assinatura_de_quem_passou ON public.shops;
DROP TRIGGER zz_guardar_assinatura_de_quem_saiu ON public.shops;
DROP FUNCTION private.brizu_guardar_assinatura_de_quem_saiu();

-- as cinco como na 20261124003340
CREATE OR REPLACE FUNCTION private.brizu_documento_de_outro_teste(_shop_id uuid, _documento text) RETURNS boolean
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

CREATE OR REPLACE FUNCTION private.brizu_registrar_teste_gratis() RETURNS trigger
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

CREATE OR REPLACE FUNCTION private.brizu_documento_no_teste_gratis() RETURNS trigger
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

CREATE OR REPLACE FUNCTION private.brizu_teste_gratis_ao_reivindicar() RETURNS trigger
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

CREATE OR REPLACE FUNCTION private.brizu_apagar_testes_gratis_antigos() RETURNS integer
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

DROP TABLE private.brizu_assinaturas_de_quem_saiu;
DROP TABLE private.brizu_contestacoes_perdidas;

COMMIT;
