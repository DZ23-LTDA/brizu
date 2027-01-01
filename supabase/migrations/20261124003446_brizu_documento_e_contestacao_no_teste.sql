-- R64: o documento informado depois do teste também conta, e quem perde uma contestação deixa rastro.
--
-- Antes: o CNPJ ou CPF só era registrado com o teste ainda correndo. Bastava informar o documento depois que o teste
-- acabasse para usar o mesmo documento, com outra conta, num teste inteiro. E quem contestava o pagamento do plano e
-- ficava com o dinheiro podia abrir outra conta e repetir, sem que ninguém percebesse.
-- Agora:
--   * documento informado a qualquer momento conta como teste usado (o de outro estabelecimento cai para 3 dias, como já era);
--   * a contestação perdida guarda o resumo do documento e do cartão; a assinatura nova com um dos dois avisa a
--     plataforma. Ninguém é bloqueado por isso.
-- Dados: só o resumo HMAC, com o mesmo segredo da 20261124003340, nunca o documento ou o cartão. Sobrevive à exclusão do
-- estabelecimento e da conta (senão bastaria apagar e voltar) e é apagado 24 meses depois do registro da perda, na rotina que já existe.
-- De quem apaga ou passa adiante o estabelecimento ficam o código da assinatura e o resumo do documento daquele momento, por
-- 400 dias: é até onde a conferência olha para trás. Assim, sair antes de perder a contestação não escapa do registro.
-- Rollback: docs/deploy/rollback/20261124003446-desfaz-documento-e-contestacao-no-teste.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

CREATE TABLE private.brizu_contestacoes_perdidas (
  contestacao text NOT NULL,
  assinatura text NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('documento', 'cartao')),
  resumo bytea NOT NULL,
  estabelecimento uuid,
  aberta_em timestamptz NOT NULL,
  perdida_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contestacao, tipo)
);
CREATE INDEX brizu_contestacoes_perdidas_resumo ON private.brizu_contestacoes_perdidas (resumo);
COMMENT ON TABLE private.brizu_contestacoes_perdidas IS
  'Contestação perdida do pagamento do plano: resumo com segredo do documento e do cartão. Apagado 24 meses depois do registro da perda.';
ALTER TABLE private.brizu_contestacoes_perdidas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_contestacoes_perdidas FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.brizu_assinaturas_de_quem_saiu (
  assinatura text PRIMARY KEY,
  estabelecimento uuid,
  documento bytea,
  saiu_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_assinaturas_de_quem_saiu IS
  'Assinatura do plano de quem apagou ou passou adiante o estabelecimento: só o resumo do documento de então, por 400 dias.';
ALTER TABLE private.brizu_assinaturas_de_quem_saiu ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_assinaturas_de_quem_saiu FROM PUBLIC, anon, authenticated, service_role;

-- antes da cascata e da troca de responsável: depois delas o documento de quem pagou já não está ali
CREATE FUNCTION private.brizu_guardar_assinatura_de_quem_saiu() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    INSERT INTO private.brizu_assinaturas_de_quem_saiu (assinatura, estabelecimento, documento)
    SELECT a.stripe_subscription_id, OLD.id,
           private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(OLD.cnpj))
      FROM public.stripe_subscriptions a WHERE a.shop_id = OLD.id AND a.user_id = OLD.owner_id
    ON CONFLICT (assinatura) DO NOTHING;
  ELSE
    INSERT INTO private.brizu_assinaturas_de_quem_saiu (assinatura, estabelecimento, documento)
    VALUES (OLD.stripe_subscription_id, OLD.shop_id,
      (SELECT private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(s.cnpj))
         FROM public.shops s WHERE s.id = OLD.shop_id AND s.owner_id = OLD.user_id))
    ON CONFLICT (assinatura) DO NOTHING;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_guardar_assinatura_de_quem_saiu() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_guardar_assinatura_de_quem_saiu BEFORE DELETE ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guardar_assinatura_de_quem_saiu();
CREATE TRIGGER zz_guardar_assinatura_de_quem_passou BEFORE UPDATE OF owner_id ON public.shops
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION private.brizu_guardar_assinatura_de_quem_saiu();
CREATE TRIGGER zz_guardar_assinatura_de_quem_saiu BEFORE DELETE ON public.stripe_subscriptions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guardar_assinatura_de_quem_saiu();

-- registra o documento e diz se ele já foi usado no teste, ou numa contestação perdida, de outro estabelecimento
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
  RETURN EXISTS (SELECT 1 FROM private.brizu_testes_gratis t
                  WHERE t.resumo = v_resumo AND t.estabelecimento IS DISTINCT FROM _shop_id)
      OR EXISTS (SELECT 1 FROM private.brizu_contestacoes_perdidas c
                  WHERE c.resumo = v_resumo AND c.estabelecimento IS DISTINCT FROM _shop_id);
END;
$$;

-- igual à da 20261124003340, menos num ponto: o documento é registrado também em quem nasce com plano pago
CREATE OR REPLACE FUNCTION private.brizu_registrar_teste_gratis() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin') OR NEW.claim_status IS DISTINCT FROM 'claimed' THEN
    RETURN NULL;
  END IF;
  -- a plataforma cria já com o documento; na tela ele chega depois (zz_teste_gratis_documento)
  PERFORM private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj);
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
  RETURN NULL;
END;
$$;

-- igual à da 20261124003340, menos num ponto: registra o documento mesmo sem teste correndo. O corte só alcança quem está
-- em teste, em 3 dias e não na hora: a pessoa pode ter errado o número ou comprado um estabelecimento que já existia.
CREATE OR REPLACE FUNCTION private.brizu_documento_no_teste_gratis() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin')
     OR NEW.cnpj IS NOT DISTINCT FROM OLD.cnpj
     OR NEW.claim_status IS DISTINCT FROM 'claimed' THEN
    RETURN NEW;
  END IF;
  IF NOT private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj)
     OR NEW.trial_ends_at IS NULL OR NEW.trial_ends_at <= now() OR NEW.plan_status = 'trialing'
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

-- igual à da 20261124003340, menos num ponto: o documento do importado é registrado mesmo que não haja teste a dar
CREATE OR REPLACE FUNCTION private.brizu_teste_gratis_ao_reivindicar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_documento_usado boolean;
BEGIN
  IF session_user IN ('postgres', 'supabase_admin')
     OR OLD.claim_status IS NOT DISTINCT FROM 'claimed' OR NEW.claim_status IS DISTINCT FROM 'claimed' THEN
    RETURN NEW;
  END IF;
  v_documento_usado := private.brizu_documento_de_outro_teste(NEW.id, NEW.cnpj);
  IF NEW.plan_status = 'trialing' OR NEW.trial_ends_at IS NULL OR NEW.trial_ends_at <= now() THEN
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
  IF v_documento_usado THEN
    NEW.trial_ends_at := least(NEW.trial_ends_at, now() + interval '3 days');
    INSERT INTO private.brizu_casos_do_teste_gratis (estabelecimento, motivo) VALUES (NEW.id, 'documento')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

-- os documentos que já estavam informados e a regra antiga não registrou
INSERT INTO private.brizu_testes_gratis (resumo, tipo, estabelecimento, usado_em)
SELECT DISTINCT ON (r.resumo) r.resumo, 'documento', s.id, s.created_at
  FROM public.shops s
 CROSS JOIN LATERAL (SELECT private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(s.cnpj))) AS r(resumo)
 WHERE s.claim_status = 'claimed' AND r.resumo IS NOT NULL AND s.created_at > now() - interval '24 months'
 ORDER BY r.resumo, s.created_at
ON CONFLICT (resumo) DO NOTHING;

-- a conferência diária com a Stripe traz as contestações perdidas, as que o banco emissor reverteu e as assinaturas novas;
-- volta a lista das que nasceram depois de uma contestação perdida com o mesmo documento ou cartão.
-- Estabelecimento e documento saem do banco, nunca do pedido. Contestação de assinatura desconhecida não entra; a que não
-- combina com o que já está registrado dá erro e nada é gravado. Repetir igual não muda nada nem empurra o prazo.
CREATE FUNCTION public.brizu_conferir_contestacoes_perdidas(_perdidas jsonb, _revertidas text[], _assinaturas jsonb)
  RETURNS TABLE(assinatura text, estabelecimento uuid, dado text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
#variable_conflict use_column
DECLARE
  p record;
  v_loja uuid;
  v_documento bytea;
  v_cartao bytea;
BEGIN
  FOR p IN SELECT * FROM jsonb_to_recordset(_perdidas)
             AS x(contestacao text, assinatura text, cartao text, aberta_em timestamptz) LOOP
    SELECT o.loja, o.documento INTO v_loja, v_documento
      FROM (SELECT g.estabelecimento, g.documento, 1
              FROM private.brizu_assinaturas_de_quem_saiu g WHERE g.assinatura = p.assinatura
            UNION ALL
            -- passado a outra pessoa, o documento de agora não é o de quem pagou
            SELECT a.shop_id, private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(s.cnpj)), 2
              FROM public.stripe_subscriptions a
              LEFT JOIN public.shops s ON s.id = a.shop_id AND s.owner_id = a.user_id
             WHERE a.stripe_subscription_id = p.assinatura
           ) AS o(loja, documento, ordem) ORDER BY o.ordem LIMIT 1;
    CONTINUE WHEN NOT FOUND;
    v_cartao := private.brizu_resumo_do_teste('cartao', p.cartao);
    IF p.contestacao = ANY (_revertidas)
       OR EXISTS (SELECT 1 FROM private.brizu_contestacoes_perdidas c WHERE c.contestacao = p.contestacao
                     AND (c.assinatura <> p.assinatura OR c.aberta_em <> p.aberta_em
                          OR (c.tipo = 'cartao' AND c.resumo <> v_cartao)))
       OR (EXISTS (SELECT 1 FROM public.payment_provider_events e
                    WHERE e.provider = 'plano_desfeito' AND split_part(e.event_id, ':', 2) = p.contestacao
                      AND e.event_type IN ('contestacao_aberta', 'contestacao_perdida', 'perda_de_periodo_anterior'))
           AND NOT EXISTS (SELECT 1 FROM public.payment_provider_events e
                            WHERE e.provider = 'plano_desfeito' AND e.event_id = p.assinatura || ':' || p.contestacao
                              AND (e.shop_id IS NULL OR e.shop_id = v_loja))) THEN
      RAISE EXCEPTION 'contestação % não combina com o que está registrado', p.contestacao USING ERRCODE = '22023';
    END IF;
    INSERT INTO private.brizu_contestacoes_perdidas (contestacao, assinatura, tipo, resumo, estabelecimento, aberta_em)
    SELECT p.contestacao, p.assinatura, r.tipo, r.resumo, v_loja, p.aberta_em
      FROM (VALUES ('documento', v_documento), ('cartao', v_cartao)) AS r(tipo, resumo) WHERE r.resumo IS NOT NULL
    ON CONFLICT DO NOTHING;
  END LOOP;

  DELETE FROM private.brizu_contestacoes_perdidas c WHERE c.contestacao = ANY (_revertidas);

  RETURN QUERY
  WITH novas AS MATERIALIZED (
    SELECT x.assinatura, x.cartao, x.criada_em, s.id AS loja, s.cnpj
      FROM jsonb_to_recordset(_assinaturas) AS x(assinatura text, cartao text, criada_em timestamptz)
      JOIN public.stripe_subscriptions a ON a.stripe_subscription_id = x.assinatura
      JOIN public.shops s ON s.id = a.shop_id
     WHERE x.criada_em > (SELECT min(c.aberta_em) FROM private.brizu_contestacoes_perdidas c)
  )
  SELECT DISTINCT ON (n.assinatura) n.assinatura, n.loja, c.tipo
    FROM novas n
   CROSS JOIN LATERAL (VALUES
     (private.brizu_resumo_do_teste('documento', private.brizu_documento_do_responsavel(n.cnpj))),
     (private.brizu_resumo_do_teste('cartao', n.cartao))
   ) AS r(resumo)
    JOIN private.brizu_contestacoes_perdidas c ON c.resumo = r.resumo AND c.aberta_em < n.criada_em
   ORDER BY n.assinatura, c.tipo DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_conferir_contestacoes_perdidas(jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_conferir_contestacoes_perdidas(jsonb, text[], jsonb) TO service_role;

CREATE OR REPLACE FUNCTION private.brizu_apagar_testes_gratis_antigos() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_testes integer;
  v_contestacoes integer;
BEGIN
  DELETE FROM private.brizu_testes_gratis
   WHERE tipo <> 'controle' AND usado_em < now() - interval '24 months';
  GET DIAGNOSTICS v_testes = ROW_COUNT;
  DELETE FROM private.brizu_contestacoes_perdidas WHERE perdida_em < now() - interval '24 months';
  GET DIAGNOSTICS v_contestacoes = ROW_COUNT;
  DELETE FROM private.brizu_assinaturas_de_quem_saiu WHERE saiu_em < now() - interval '400 days';
  RETURN v_testes + v_contestacoes;
END;
$$;

COMMIT;
