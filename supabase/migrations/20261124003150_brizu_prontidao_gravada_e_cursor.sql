-- =============================================================================
-- BRIZU — PRONTIDÃO GRAVADA, CURSOR NAS BUSCAS E CIDADES DA VITRINE (20261124003150)
--
-- A vitrine chamava public.dz23_shop_ready_for_booking por loja, em toda busca: com 10 mil lojas, a
-- busca por UF levava 4,7 s (p50), a por cidade 1,7 s e o sitemap 55 s. O custo é o de
-- private.brizu_recurso_liberado (cerca de 5 ms por chamada, replanejada a cada vez). Medido em banco
-- descartável (R58, F1): reescrever a função não basta; gravar o resultado resolve.
--
-- 1) private.brizu_prontidao_loja: uma linha por loja com o resultado de dz23_shop_ready_for_booking
--    (pronta) e o instante em que ele pode virar sozinho (reavaliar_em): o próximo fim de teste, de
--    plano pago, da carência de 3 dias ou de concessão manual; no máximo 1 dia e meio depois (rede de
--    segurança, espalhada por loja). Tabela à parte, e não colunas em shops: o recálculo não toca a
--    linha da loja (os gatilhos de shops gravariam updated_at e passariam pelas guardas de colunas).
-- 2) Quem lê usa a MESMA expressão nas duas pontas da view do catálogo, em marketplace_shops e na
--    conferência do dia:
--      CASE WHEN pr.reavaliar_em > now() THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END
--    Linha ausente ou prazo vencido caem na função, que dá o valor exato: o resultado é sempre o de
--    antes; só o custo muda.
-- 3) O que muda a prontidão recalcula na hora, por gatilho de comando (AFTER ... FOR EACH STATEMENT,
--    com as linhas tocadas): shops (inserção; mudança de nome, slug, endereço, cidade, plano, situação,
--    vencimentos, teste, agendamento, visibilidade e ramo), services, professionals,
--    professional_services, business_hours e subscription_overrides (as três operações; a troca de
--    loja recalcula as duas). plan_entitlements invalida todas (cai na função até a rotina regravar).
--    O recálculo trava a linha da loja (FOR UPDATE) antes de calcular: duas transações que mexem na
--    mesma loja calculam uma depois da outra, e a segunda já vê o que a primeira gravou.
-- 4) Rotina pg_cron brizu-reavaliar-prontidao a cada 15 min: regrava até 500 lojas vencidas (e cria a
--    linha das que não têm). Sem pg_cron, só avisa (verificação de deploy:
--    supabase/verificacoes/deploy-rotinas-agendadas.sql); a leitura continua exata pela função.
-- 5) Preenchimento: até 2.000 lojas, aqui; acima disso, pelo roteiro de deploy (item 1.49), em lotes.
-- 6) Buscas: search_barber_catalog e search_barber_catalog_nearby ganham _cursor (por último, com
--    padrão NULL) e devolvem tem_mais e proximo_cursor, com total mantido. DROP e CREATE (assinatura
--    nova), com os mesmos GRANT de hoje. Ver o comentário de cada uma para a convivência com _page.
-- 7) public.brizu_cidades_do_catalogo(): cidades com perfis publicados, para a tela.
--
-- QUEM MUDAR A REGRA DA PRONTIDÃO (dz23_shop_ready_for_booking, shop_ready_for_bookings,
-- private.brizu_plano_acesso, private.brizu_recurso_liberado, get_effective_plan ou
-- dz23_vertical_for_business_type) chama private.brizu_invalidar_prontidao() NA MESMA MIGRAÇÃO
-- (tests/unit/prontidao-gravada.test.ts confere).
-- Rollback: docs/deploy/rollback/20261124003150-desfaz-prontidao-gravada-e-cursor.sql.
-- =============================================================================
BEGIN;
-- lock_timeout limita a ESPERA pelas travas dos gatilhos novos (SHARE ROW EXCLUSIVE nas tabelas) e das
-- views; statement_timeout limita cada comando, o preenchimento inclusive (até 2.000 lojas)
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '180s';

-- ---------------------------------------------------------------------------
-- 1) A tabela
-- ---------------------------------------------------------------------------
CREATE TABLE private.brizu_prontidao_loja (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  pronta boolean NOT NULL,
  reavaliar_em timestamptz NOT NULL,
  calculado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_prontidao_loja IS
  'Prontidão gravada da loja (20261124003150): pronta = dz23_shop_ready_for_booking(shop_id) e reavaliar_em = quando ela pode virar sozinha. Quem lê usa pronta só antes de reavaliar_em; depois, ou sem linha, chama a função. Só as funções private.brizu_*prontidao* gravam.';
COMMENT ON COLUMN private.brizu_prontidao_loja.reavaliar_em IS
  'Próximo instante em que a prontidão pode mudar sem escrita (fim de teste, de plano, da carência, de concessão), no máximo 1 dia e meio depois do cálculo. -infinity = invalidada (cai na função até a rotina regravar).';
REVOKE ALL ON TABLE private.brizu_prontidao_loja FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE private.brizu_prontidao_loja ENABLE ROW LEVEL SECURITY;
CREATE INDEX idx_brizu_prontidao_loja_reavaliar ON private.brizu_prontidao_loja (reavaliar_em, shop_id);

-- ---------------------------------------------------------------------------
-- 2) Prazo: quando a prontidão pode virar sem escrita nenhuma
-- ---------------------------------------------------------------------------
-- Os instantes que a regra compara com now(): fim do teste (trial_ends_at), fim do período pago
-- (plan_expires_at), fim da carência de 3 dias (plan_expires_at + 3 dias, brizu_plano_acesso) e fim das
-- concessões manuais ativas (subscription_overrides.expires_at, em get_effective_plan e no cancelamento).
-- O menor que ainda não passou; sem nenhum, ou acima do teto, o teto: 1 dia mais até 12 h espalhadas
-- pelo id da loja (as lojas preenchidas juntas não vencem juntas).
CREATE FUNCTION private.brizu_prontidao_prazo(_shop_id uuid)
  RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path TO ''
  AS $$
  SELECT LEAST(
    (SELECT pg_catalog.min(x.instante)
       FROM (SELECT s.trial_ends_at AS instante FROM public.shops AS s WHERE s.id = _shop_id
             UNION ALL
             SELECT s.plan_expires_at FROM public.shops AS s WHERE s.id = _shop_id
             UNION ALL
             SELECT s.plan_expires_at + interval '3 days' FROM public.shops AS s WHERE s.id = _shop_id
             UNION ALL
             SELECT o.expires_at FROM public.subscription_overrides AS o
              WHERE o.shop_id = _shop_id AND o.active = true) AS x
      WHERE x.instante > pg_catalog.now()),
    pg_catalog.now() + interval '1 day'
      + pg_catalog.make_interval(secs => (pg_catalog.abs(pg_catalog.hashtext(_shop_id::text)::bigint) % 43200)::double precision)
  );
$$;
COMMENT ON FUNCTION private.brizu_prontidao_prazo(uuid) IS
  'Próximo instante em que dz23_shop_ready_for_booking(_shop_id) pode mudar sem escrita (20261124003150).';
REVOKE ALL ON FUNCTION private.brizu_prontidao_prazo(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3) Gravar e recalcular
-- ---------------------------------------------------------------------------
-- Regrava UMA loja cuja linha o chamador já travou (FOR UPDATE). Comando próprio: o cálculo vê o que
-- estava confirmado quando a trava saiu. Só escreve se o valor ou o prazo mudou.
CREATE FUNCTION private.brizu_prontidao_gravar(_shop_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
BEGIN
  UPDATE private.brizu_prontidao_loja AS pr
     SET pronta = c.pronta, reavaliar_em = c.prazo, calculado_em = pg_catalog.now()
    FROM (SELECT public.dz23_shop_ready_for_booking(_shop_id) AS pronta,
                 private.brizu_prontidao_prazo(_shop_id) AS prazo) AS c
   WHERE pr.shop_id = _shop_id
     AND (pr.pronta, pr.reavaliar_em) IS DISTINCT FROM (c.pronta, c.prazo);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_prontidao_gravar(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Recalcula as lojas pedidas (as que existem). Cria a linha das que não têm (invalidada: quem ler antes
-- do fim cai na função) e trava as linhas em ordem de id, uma transação por vez por loja; depois grava.
CREATE FUNCTION private.brizu_recalcular_prontidao(_lojas uuid[])
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
DECLARE
  v_id uuid;
  v_n integer := 0;
BEGIN
  IF _lojas IS NULL OR pg_catalog.cardinality(_lojas) = 0 THEN
    RETURN 0;
  END IF;
  INSERT INTO private.brizu_prontidao_loja (shop_id, pronta, reavaliar_em)
  SELECT s.id, false, '-infinity'
    FROM public.shops AS s
   WHERE s.id = ANY (_lojas)
   ORDER BY s.id -- a mesma ordem das travas: dois lotes com lojas ainda sem linha não se esperam em cruz
  ON CONFLICT (shop_id) DO NOTHING;
  FOR v_id IN
    SELECT pr.shop_id
      FROM private.brizu_prontidao_loja AS pr
     WHERE pr.shop_id = ANY (_lojas)
     ORDER BY pr.shop_id
       FOR UPDATE
  LOOP
    PERFORM private.brizu_prontidao_gravar(v_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION private.brizu_recalcular_prontidao(uuid[]) IS
  'Recalcula a prontidão gravada das lojas pedidas, travando cada linha antes (20261124003150).';
REVOKE ALL ON FUNCTION private.brizu_recalcular_prontidao(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Invalida todas as linhas: a leitura cai na função (exata) até a rotina regravar. Para mudança de
-- regra (migração) e de plan_entitlements.
-- A trava da tabela (só contra escrita; a leitura segue) espera os recálculos em andamento e segura os
-- novos até o commit: sem ela, a linha que outra transação acabou de criar, ainda sem commit, com a regra
-- antiga, não seria vista por este UPDATE e ficaria valendo até o prazo.
CREATE FUNCTION private.brizu_invalidar_prontidao()
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
DECLARE
  v_n integer;
BEGIN
  LOCK TABLE private.brizu_prontidao_loja IN SHARE ROW EXCLUSIVE MODE;
  UPDATE private.brizu_prontidao_loja SET reavaliar_em = '-infinity' WHERE reavaliar_em > '-infinity';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION private.brizu_invalidar_prontidao() IS
  'Invalida toda a prontidão gravada (20261124003150). Toda migração que mudar a regra da prontidão chama esta função.';
REVOKE ALL ON FUNCTION private.brizu_invalidar_prontidao() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) Gatilhos (de comando, com as linhas tocadas)
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.brizu_prontidao_apos_inserir_loja()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_recalcular_prontidao(ARRAY(SELECT n.id FROM nova AS n));
  RETURN NULL;
END;
$$;

-- só as colunas que a regra lê
CREATE FUNCTION private.brizu_prontidao_apos_mudar_loja()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_recalcular_prontidao(ARRAY(
    SELECT n.id
      FROM nova AS n
      JOIN velha AS v ON v.id = n.id
     WHERE (n.name, n.slug, n.address, n.city, n.plan, n.plan_status, n.plan_expires_at, n.trial_ends_at,
            n.bookings_enabled, n.marketplace_visible, n.business_type)
           IS DISTINCT FROM
           (v.name, v.slug, v.address, v.city, v.plan, v.plan_status, v.plan_expires_at, v.trial_ends_at,
            v.bookings_enabled, v.marketplace_visible, v.business_type)));
  RETURN NULL;
END;
$$;

-- services, professionals, professional_services, business_hours, subscription_overrides (shop_id)
CREATE FUNCTION private.brizu_prontidao_apos_inserir()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_recalcular_prontidao(ARRAY(SELECT DISTINCT n.shop_id FROM nova AS n));
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_prontidao_apos_mudar()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  -- a loja de antes e a de depois (troca de shop_id recalcula as duas)
  PERFORM private.brizu_recalcular_prontidao(ARRAY(
    SELECT n.shop_id FROM nova AS n UNION SELECT v.shop_id FROM velha AS v));
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_prontidao_apos_apagar()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  -- loja apagada (cascata) não está mais em shops: recalcular a ignora
  PERFORM private.brizu_recalcular_prontidao(ARRAY(SELECT DISTINCT v.shop_id FROM velha AS v));
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_prontidao_apos_mudar_direitos()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  -- comando que não tocou linha nenhuma não invalida: a API dá UPDATE a authenticated, e a política (só
  -- super_admin) o faz casar com zero linhas; sem isto, qualquer conta logada invalidaria tudo e pegaria
  -- a trava da tabela. Regravar com os mesmos valores também não invalida. Um IF por comando: só o
  -- UPDATE tem as duas tabelas de transição
  IF TG_OP = 'UPDATE' THEN
    IF NOT EXISTS (SELECT v.vertical, v.tier, v.feature, v.included, v.limit_value FROM velha AS v
                   EXCEPT
                   SELECT t.vertical, t.tier, t.feature, t.included, t.limit_value FROM tocadas AS t) THEN
      RETURN NULL;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM tocadas) THEN
    RETURN NULL;
  END IF;
  -- direitos por plano valem para todas as lojas do ramo: invalida tudo (rara; a leitura fica exata)
  PERFORM private.brizu_invalidar_prontidao();
  RETURN NULL;
END;
$$;

-- TRUNCATE não dispara os gatilhos de DELETE nem diz que lojas perderam linhas: invalida tudo. (Em shops
-- ele só passa com CASCADE, que esvazia junto a tabela da prontidão.)
CREATE FUNCTION private.brizu_prontidao_apos_esvaziar()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_invalidar_prontidao();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_inserir_loja() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_mudar_loja() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_inserir() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_mudar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_apagar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_mudar_direitos() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_prontidao_apos_esvaziar() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.shops
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir_loja();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.shops
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar_loja();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.services
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.services
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.services
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_apagar();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.professionals
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.professionals
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.professionals
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_apagar();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.professional_services
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.professional_services
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.professional_services
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_apagar();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.business_hours
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.business_hours
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.business_hours
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_apagar();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.subscription_overrides
  REFERENCING NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_inserir();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.subscription_overrides
  REFERENCING OLD TABLE AS velha NEW TABLE AS nova FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.subscription_overrides
  REFERENCING OLD TABLE AS velha FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_apagar();

CREATE TRIGGER zz_prontidao_inserir AFTER INSERT ON public.plan_entitlements
  REFERENCING NEW TABLE AS tocadas FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar_direitos();
CREATE TRIGGER zz_prontidao_mudar AFTER UPDATE ON public.plan_entitlements
  REFERENCING OLD TABLE AS velha NEW TABLE AS tocadas FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar_direitos();
CREATE TRIGGER zz_prontidao_apagar AFTER DELETE ON public.plan_entitlements
  REFERENCING OLD TABLE AS tocadas FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_mudar_direitos();

CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.services
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();
CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.professionals
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();
CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.professional_services
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();
CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.business_hours
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();
CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.subscription_overrides
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();
CREATE TRIGGER zz_prontidao_esvaziar AFTER TRUNCATE ON public.plan_entitlements
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_prontidao_apos_esvaziar();

-- ---------------------------------------------------------------------------
-- 5) Rotina: regrava as vencidas
-- ---------------------------------------------------------------------------
-- Até _limite lojas por vez (padrão 500, teto 5.000): cria a linha das que não têm e regrava as de prazo
-- vencido, as mais antigas primeiro. Pula a linha que outra transação estiver regravando (SKIP LOCKED).
-- As linhas ficam travadas até o fim da chamada: o lote pequeno limita a espera de quem mexer na loja
-- ao mesmo tempo. Devolve quantas regravou (0: nada vencido). O roteiro de deploy chama em laço.
CREATE FUNCTION public.brizu_reavaliar_prontidao(_limite integer DEFAULT 500)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_limite integer := LEAST(5000, GREATEST(1, coalesce(_limite, 500)));
  v_id uuid;
  v_n integer := 0;
BEGIN
  INSERT INTO private.brizu_prontidao_loja (shop_id, pronta, reavaliar_em)
  SELECT s.id, false, '-infinity'
    FROM public.shops AS s
   WHERE NOT EXISTS (SELECT 1 FROM private.brizu_prontidao_loja AS pr WHERE pr.shop_id = s.id)
   ORDER BY s.id
   LIMIT v_limite
  ON CONFLICT (shop_id) DO NOTHING;
  FOR v_id IN
    SELECT pr.shop_id
      FROM private.brizu_prontidao_loja AS pr
     WHERE pr.reavaliar_em <= pg_catalog.now()
     ORDER BY pr.reavaliar_em, pr.shop_id
     LIMIT v_limite
       FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM private.brizu_prontidao_gravar(v_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION public.brizu_reavaliar_prontidao(integer) IS
  'Regrava a prontidão gravada vencida ou ausente, até _limite lojas (20261124003150). Rotina brizu-reavaliar-prontidao.';
REVOKE ALL ON FUNCTION public.brizu_reavaliar_prontidao(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reavaliar_prontidao(integer) TO service_role;

-- A cada 15 min (só SQL, sem segredo). Sem pg_cron, só avisa (passo do checklist de deploy:
-- supabase/verificacoes/deploy-rotinas-agendadas.sql); a leitura continua exata pela função.
CREATE FUNCTION public.brizu_agendar_reavaliacao_prontidao()
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_reavaliacao_prontidao: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-reavaliar-prontidao') THEN
    PERFORM cron.unschedule('brizu-reavaliar-prontidao');
  END IF;

  PERFORM cron.schedule(
    'brizu-reavaliar-prontidao',
    '*/15 * * * *',
    'SELECT public.brizu_reavaliar_prontidao();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_reavaliacao_prontidao() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_reavaliacao_prontidao() TO service_role;

DO $agenda$
BEGIN
  IF public.brizu_agendar_reavaliacao_prontidao() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-reavaliar-prontidao não ficou agendada';
  END IF;
END $agenda$;

-- ---------------------------------------------------------------------------
-- 6) Preenchimento
-- ---------------------------------------------------------------------------
-- Até 2.000 lojas, aqui (cerca de 10 ms por loja). Acima disso a migração não preenche: o roteiro de
-- deploy (item 1.49) chama public.brizu_reavaliar_prontidao(2000) em laço até devolver 0. Enquanto isso
-- a leitura cai na função (exata, com o custo de antes).
DO $preenche$
DECLARE
  v_lojas integer;
BEGIN
  SELECT count(*) INTO v_lojas FROM public.shops;
  IF v_lojas <= 2000 THEN
    PERFORM private.brizu_recalcular_prontidao(ARRAY(SELECT s.id FROM public.shops AS s ORDER BY s.id));
  ELSE
    RAISE NOTICE 'prontidão gravada: % lojas, acima de 2.000; preencha pelo roteiro de deploy (item 1.49)', v_lojas;
  END IF;
END $preenche$;

-- ---------------------------------------------------------------------------
-- 7) Quem lê: a mesma expressão nas views e na conferência do dia
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE COALESCE(s.description, p.description)
        END AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '{}'::jsonb
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE ( SELECT (item.value ->> 'storage_path'::text)
                   FROM jsonb_array_elements(p.media) item(value)
                  WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
                 LIMIT 1)
        END AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.latitude, p.latitude)
        END AS latitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.longitude, p.longitude)
        END AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
    '[]'::jsonb AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos,
        CASE
            WHEN (s.city IS NOT NULL) THEN s.cidade_busca
            ELSE p.cidade_busca
        END AS cidade_busca,
    p.bairro_busca
   FROM ((public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
UNION ALL
 SELECT s.id AS profile_id,
    NULL::uuid AS pre_registration_id,
    s.id AS shop_id,
    s.slug,
    s.name,
    s.description,
    s.address,
    NULL::text AS neighborhood,
    s.city,
    s.state,
    s.phone,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos,
    s.cidade_busca,
    NULL::text AS bairro_busca
   FROM (public.shops s
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((s.marketplace_visible = true) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops WITH (security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    NULL::jsonb AS branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    phone,
    NULL::text AS whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    NULL::timestamp with time zone AS created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    public.brizu_slug_cidade(city) AS city_slug,
    booking_start_with_professional
   FROM (public.shops shop
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = shop.id)))
  WHERE ((shop.marketplace_visible = true) AND (shop.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(shop.id) END);

CREATE OR REPLACE FUNCTION public.brizu_catalogo_atende_no_dia(_shop_id uuid, _data date, _servico text DEFAULT NULL::text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  COST 500
  SET search_path TO ''
  AS $$
  WITH loja AS (
    SELECT s.id, nullif(pg_catalog.btrim(s.timezone), '') AS tz
      FROM public.shops AS s
      LEFT JOIN private.brizu_prontidao_loja AS pr ON pr.shop_id = s.id
     WHERE s.id = _shop_id AND _data IS NOT NULL
       -- só loja que a vitrine mostra com agendamento: o que o booking_enabled da view exige em CADA
       -- ramo (visível, agendamento ligado, pronta; o ramo do pré-cadastro pede plano ativo e o da loja
       -- pede loja reivindicada, daí o OU, que não tira da busca nenhuma loja com booking_enabled).
       -- Chamada direta pelo anônimo com o id de uma loja oculta, sem agendamento ou sem plano e não
       -- reivindicada devolve falso e não revela expediente nem serviço dela.
       AND s.marketplace_visible = true
       AND s.bookings_enabled = true
       AND (s.plan_status = 'active' OR s.claim_status = 'claimed')
       -- prontidão gravada (20261124003150), a mesma expressão das views; prazo vencido ou linha
       -- ausente: a função, que dá o valor exato
       AND CASE WHEN (pr.reavaliar_em > pg_catalog.now()) THEN pr.pronta
                ELSE public.dz23_shop_ready_for_booking(s.id) END
  ), dia AS (
    SELECT loja.id, loja.tz,
           (pg_catalog.now() AT TIME ZONE loja.tz)::date AS hoje
      FROM loja
     WHERE loja.tz IS NOT NULL
       -- o fuso é único (shops_timezone_unico_chk, 1480): a comparação barata vem antes; só a loja
       -- antiga divergente paga a consulta a pg_timezone_names (fuso inválido nunca vira erro na busca)
       AND (loja.tz = 'America/Sao_Paulo'
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = loja.tz))
  )
  SELECT coalesce((
    SELECT _data >= dia.hoje AND _data <= dia.hoje + 30
       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035)
       AND EXISTS (
         SELECT 1 FROM public.business_hours AS h
          WHERE h.shop_id = dia.id
            AND h.weekday = extract(dow FROM _data)::int
            AND h.closed = false
            AND h.opens_at IS NOT NULL
            AND h.closes_at IS NOT NULL
            AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
                 AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
       )
       -- a loja inteira fechada o dia local todo (feriado, "outro dia fechado")
       AND NOT EXISTS (
         SELECT 1 FROM public.barber_schedule_blocks AS b
          WHERE b.shop_id = dia.id
            AND b.professional_id IS NULL
            AND b.starts_at <= (_data::timestamp AT TIME ZONE dia.tz)
            AND b.ends_at >= ((_data + 1)::timestamp AT TIME ZONE dia.tz)
       )
       -- um serviço (o pedido, quando houver) ativo, visível e feito por alguém ativo
       AND EXISTS (
         SELECT 1
           FROM public.services AS sv
           JOIN public.professional_services AS ps
             ON ps.shop_id = sv.shop_id AND ps.service_id = sv.id
           JOIN public.professionals AS p
             ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
          WHERE sv.shop_id = dia.id
            AND sv.active = true
            AND sv.public_visible = true
            AND p.active = true
            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR private.brizu_normalizar_busca(sv.name)
                    LIKE '%' || private.brizu_normalizar_busca(_servico) || '%')
       )
      FROM dia
  ), false);
$$;

REVOKE ALL ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8) Buscas com cursor
-- ---------------------------------------------------------------------------
-- Assinatura nova (_cursor no fim, com padrão): DROP e CREATE, para não sobrar a antiga ao lado.
DROP FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date);
DROP FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date);

-- Convivência de _cursor com _page (até a tela nova, F0.3, a tela pagina por número):
--  * sem _cursor: como antes, OFFSET _page * _page_size; a resposta passa a trazer também tem_mais e
--    proximo_cursor (da última linha da página), e a tela nova pode seguir por cursor da página 1;
--  * com _cursor: _page é ignorado; a página começa depois da linha do cursor pela chave da ordem
--    (agendamento ligado, reivindicada, nome, id), sem OFFSET. Loja que muda de lugar entre um pedido e
--    o seguinte não faz outra repetir nem sumir: só ela pode faltar (se passou para antes do cursor) ou
--    aparecer de novo (se passou para depois);
--  * total é o do filtro inteiro nos dois modos (não o que falta);
--  * cursor malformado, de outra busca (tipo ou filtros diferentes) ou com mais de 1.000 caracteres: erro 22023 (cursor_invalido).
-- A ordem é a de antes: agendamento ligado primeiro, reivindicadas antes das não reivindicadas, nome e
-- id (o nome nulo, que o esquema não deixa acontecer, iria para o início em vez do fim).
CREATE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _data date DEFAULT NULL::date, _cursor text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
  v_tamanho integer;
  v_salto integer;
  v_c jsonb;
  -- os filtros desta busca (o cursor só serve para a busca que o gerou)
  v_filtros text := md5(jsonb_build_array(_query, _state, _city, _neighborhood, _service, _availability, _data)::text);
  v_c_b boolean;
  v_c_u boolean;
  v_c_n text;
  v_c_id uuid;
BEGIN
  -- Pré-filtro de UF que DESCE pela barreira da view (security_barrier): igualdade de texto
  -- (operador leakproof) contra um valor pronto. Lista as grafias cuja maiúscula é a UF pedida (só
  -- letras A-Z: "DF" -> DF, Df, dF, df); o filtro original upper(state) = UF continua valendo depois.
  -- UF fora de A-Z: sem pré-filtro (fica só o filtro original, mais lento, mesmo resultado).
  v_uf := nullif(upper(btrim(left(coalesce(_state, ''), 2))), '');
  IF v_uf ~ '^[A-Z]{1,2}$' THEN
    SELECT array_agg(DISTINCT g) INTO v_ufs
      FROM (SELECT a || b AS g
              FROM unnest(ARRAY[substr(v_uf, 1, 1), lower(substr(v_uf, 1, 1))]) a
             CROSS JOIN unnest(CASE WHEN length(v_uf) = 2
                                    THEN ARRAY[substr(v_uf, 2, 1), lower(substr(v_uf, 2, 1))]
                                    ELSE ARRAY[''] END) b) x;
  END IF;
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  v_tamanho := least(48, greatest(1, coalesce(_page_size, 24)));
  v_salto := greatest(0, coalesce(_page, 0)) * v_tamanho;
  -- Cursor (20261124003150): base64url de ["t1", agendamento desligado, não reivindicada, nome, id, filtros]
  IF _cursor IS NOT NULL THEN
    BEGIN
      IF length(_cursor) > 1000 THEN
        RAISE EXCEPTION 'cursor longo';
      END IF;
      v_c := convert_from(decode(translate(_cursor, '-_', '+/') || repeat('=', (4 - length(_cursor) % 4) % 4),
                                 'base64'), 'UTF8')::jsonb;
      IF jsonb_typeof(v_c) IS DISTINCT FROM 'array' OR jsonb_array_length(v_c) <> 6
         OR v_c->>0 IS DISTINCT FROM 't1' OR v_c->>5 IS DISTINCT FROM v_filtros THEN
        RAISE EXCEPTION 'cursor de outra forma';
      END IF;
      v_c_b := (v_c->>1)::boolean;
      v_c_u := (v_c->>2)::boolean;
      v_c_n := v_c->>3;
      v_c_id := (v_c->>4)::uuid;
      IF v_c_b IS NULL OR v_c_u IS NULL OR v_c_n IS NULL OR v_c_id IS NULL THEN
        RAISE EXCEPTION 'cursor incompleto';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'cursor_invalido' USING ERRCODE = '22023';
    END;
    v_salto := 0;
  END IF;
  RETURN (
  WITH args AS (
    SELECT
      private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
      greatest(0, coalesce(_page, 0)) AS page
  ), filtered AS (
    SELECT profile.*
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      -- texto livre sem acento nem caixa dos dois lados (nome, endereço, bairro, cidade, UF,
      -- serviços e ramos); não desce pela barreira: o custo é o de antes (R58)
      to_tsvector(
        'simple',
        coalesce(private.brizu_normalizar_busca(
          coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
          coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
          coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
          public.brizu_ramos_texto(profile.ramos)
        ), '')
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (args.service IS NULL
           OR private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), keyed AS (
    -- a chave da ordem, a mesma da paginação por número e do cursor
    SELECT filtered.*,
      NOT coalesce(filtered.booking_enabled, false) AS k_b,
      coalesce(filtered.claim_state = 'UNCLAIMED', false) AS k_u,
      coalesce(filtered.name, '') AS k_n
    FROM filtered
  ), paged AS (
    SELECT fatia.*,
      row_number() OVER (ORDER BY fatia.k_b, fatia.k_u, fatia.k_n, fatia.profile_id) AS k_pos
    FROM (
      SELECT keyed.*
      FROM keyed
      WHERE v_c_id IS NULL
         OR (keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id) > (v_c_b, v_c_u, v_c_n, v_c_id)
      ORDER BY keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id
      OFFSET v_salto
      -- uma linha a mais diz se há página seguinte
      LIMIT v_tamanho + 1
    ) fatia
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)
                                          - ARRAY['cidade_busca', 'bairro_busca', 'k_b', 'k_u', 'k_n', 'k_pos']
                                        ORDER BY paged.k_pos)
                         FROM paged WHERE paged.k_pos <= v_tamanho), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', v_tamanho,
    'tem_mais', EXISTS (SELECT 1 FROM paged WHERE paged.k_pos > v_tamanho),
    'proximo_cursor', (
      SELECT rtrim(translate(encode(convert_to(
               jsonb_build_array('t1', paged.k_b, paged.k_u, paged.k_n, paged.profile_id, v_filtros)::text, 'UTF8'),
               'base64'), E'+/\n', '-_'), '=')
        FROM paged
       WHERE paged.k_pos = v_tamanho
         AND EXISTS (SELECT 1 FROM paged AS seguinte WHERE seguinte.k_pos > v_tamanho))
  ));
END;
$$;

CREATE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer, _data date DEFAULT NULL::date, _cursor text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
  v_lat double precision;
  v_lon double precision;
  v_raio integer;
  v_lat_min double precision;
  v_lat_max double precision;
  v_lon_min double precision;
  v_lon_max double precision;
  v_tamanho integer;
  v_salto integer;
  v_c jsonb;
  -- os filtros desta busca (o cursor só serve para a busca que o gerou)
  v_filtros text := md5(jsonb_build_array(_query, _state, _city, _neighborhood, _service, _availability,
                                           _latitude, _longitude, _radius_km, _data)::text);
  v_c_d double precision;
  v_c_b boolean;
  v_c_u boolean;
  v_c_n text;
  v_c_id uuid;
BEGIN
  -- Pré-filtro de UF que DESCE pela barreira da view (security_barrier): igualdade de texto
  -- (operador leakproof) contra um valor pronto. Lista as grafias cuja maiúscula é a UF pedida (só
  -- letras A-Z: "DF" -> DF, Df, dF, df); o filtro original upper(state) = UF continua valendo depois.
  -- UF fora de A-Z: sem pré-filtro (fica só o filtro original, mais lento, mesmo resultado).
  v_uf := nullif(upper(btrim(left(coalesce(_state, ''), 2))), '');
  IF v_uf ~ '^[A-Z]{1,2}$' THEN
    SELECT array_agg(DISTINCT g) INTO v_ufs
      FROM (SELECT a || b AS g
              FROM unnest(ARRAY[substr(v_uf, 1, 1), lower(substr(v_uf, 1, 1))]) a
             CROSS JOIN unnest(CASE WHEN length(v_uf) = 2
                                    THEN ARRAY[substr(v_uf, 2, 1), lower(substr(v_uf, 2, 1))]
                                    ELSE ARRAY[''] END) b) x;
  END IF;
  -- Caixa (lat/lon) que CONTÉM o círculo do raio, calculada AQUI em variáveis: a comparação de coluna
  -- com valor pronto usa operador leakproof e desce pela barreira da view até as tabelas (com os
  -- limites calculados dentro da consulta, a divisão e o cos não são leakproof e o filtro só rodava
  -- depois de montar o catálogo inteiro). 111.195 km por grau no raio 6371 km; a largura em longitude
  -- usa a latitude mais longe do equador da caixa, para nunca cortar um ponto que o haversine aceita.
  -- O haversine continua decidindo quem fica.
  v_lat := CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END;
  v_lon := CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END;
  v_raio := least(100, greatest(1, coalesce(_radius_km, 100)));
  IF v_lat IS NOT NULL AND v_lon IS NOT NULL THEN
    v_lat_min := v_lat - v_raio / 111.195;
    v_lat_max := v_lat + v_raio / 111.195;
    v_lon_min := v_lon - v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    v_lon_max := v_lon + v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    -- o círculo cruza ±180° ou chega perto do polo (ali o cos de 89° já não cobre o círculo): sem
    -- limite de longitude, só o de latitude
    IF v_lon_min < -180 OR v_lon_max > 180 OR abs(v_lat) + v_raio / 111.195 >= 89 THEN
      v_lon_min := -180;
      v_lon_max := 180;
    END IF;
  END IF;
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  v_tamanho := least(48, greatest(1, coalesce(_page_size, 24)));
  v_salto := greatest(0, coalesce(_page, 0)) * v_tamanho;
  -- Cursor (20261124003150): base64url de ["p1", distância (texto; Infinity sem coordenadas),
  -- agendamento desligado, não reivindicada, nome, id]
  IF _cursor IS NOT NULL THEN
    BEGIN
      IF length(_cursor) > 1000 THEN
        RAISE EXCEPTION 'cursor longo';
      END IF;
      v_c := convert_from(decode(translate(_cursor, '-_', '+/') || repeat('=', (4 - length(_cursor) % 4) % 4),
                                 'base64'), 'UTF8')::jsonb;
      IF jsonb_typeof(v_c) IS DISTINCT FROM 'array' OR jsonb_array_length(v_c) <> 7
         OR v_c->>0 IS DISTINCT FROM 'p1' OR v_c->>6 IS DISTINCT FROM v_filtros THEN
        RAISE EXCEPTION 'cursor de outra forma';
      END IF;
      v_c_d := (v_c->>1)::double precision;
      v_c_b := (v_c->>2)::boolean;
      v_c_u := (v_c->>3)::boolean;
      v_c_n := v_c->>4;
      v_c_id := (v_c->>5)::uuid;
      IF v_c_d IS NULL OR v_c_d = 'NaN'::double precision OR v_c_b IS NULL OR v_c_u IS NULL
         OR v_c_n IS NULL OR v_c_id IS NULL THEN
        RAISE EXCEPTION 'cursor incompleto';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'cursor_invalido' USING ERRCODE = '22023';
    END;
    v_salto := 0;
  END IF;
  RETURN (
  WITH args AS (
    SELECT
      private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END AS latitude,
      CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END AS longitude,
      least(100, greatest(1, coalesce(_radius_km, 100))) AS radius_km
  ), with_distance AS (
    SELECT profile.*,
      CASE
        WHEN args.latitude IS NULL OR args.longitude IS NULL
          OR profile.latitude IS NULL OR profile.longitude IS NULL THEN NULL::double precision
        ELSE 6371 * acos(least(1, greatest(-1,
          cos(radians(args.latitude)) * cos(radians(profile.latitude)) *
          cos(radians(profile.longitude) - radians(args.longitude)) +
          sin(radians(args.latitude)) * sin(radians(profile.latitude))
        )))
      END AS distance_km
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (v_lat_min IS NULL OR (
      profile.latitude BETWEEN v_lat_min AND v_lat_max
      AND profile.longitude BETWEEN v_lon_min AND v_lon_max
    ))
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
  ), filtered AS (
    SELECT profile.*
    FROM with_distance profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      -- texto livre sem acento nem caixa dos dois lados (nome, endereço, bairro, cidade, UF,
      -- serviços e ramos); não desce pela barreira: o custo é o de antes (R58)
      to_tsvector(
        'simple',
        coalesce(private.brizu_normalizar_busca(
          coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
          coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
          coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
          public.brizu_ramos_texto(profile.ramos)
        ), '')
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (args.service IS NULL
           OR private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (args.latitude IS NULL OR args.longitude IS NULL OR profile.distance_km <= args.radius_km)
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), keyed AS (
    -- a chave da ordem, a mesma da paginação por número e do cursor: com coordenadas, a distância
    -- primeiro (o filtro do raio já tirou quem não tem); sem, Infinity para todos (não ordena)
    SELECT filtered.*,
      coalesce(CASE WHEN args.latitude IS NOT NULL AND args.longitude IS NOT NULL
                    THEN filtered.distance_km END, 'Infinity'::double precision) AS k_d,
      NOT coalesce(filtered.booking_enabled, false) AS k_b,
      coalesce(filtered.claim_state = 'UNCLAIMED', false) AS k_u,
      coalesce(filtered.name, '') AS k_n
    FROM filtered
    CROSS JOIN args
  ), paged AS (
    SELECT fatia.*,
      row_number() OVER (ORDER BY fatia.k_d, fatia.k_b, fatia.k_u, fatia.k_n, fatia.profile_id) AS k_pos
    FROM (
      SELECT keyed.*
      FROM keyed
      WHERE v_c_id IS NULL
         OR (keyed.k_d, keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id) > (v_c_d, v_c_b, v_c_u, v_c_n, v_c_id)
      ORDER BY keyed.k_d, keyed.k_b, keyed.k_u, keyed.k_n, keyed.profile_id
      OFFSET v_salto
      -- uma linha a mais diz se há página seguinte
      LIMIT v_tamanho + 1
    ) fatia
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)
                                          - ARRAY['cidade_busca', 'bairro_busca', 'k_d', 'k_b', 'k_u', 'k_n', 'k_pos']
                                        ORDER BY paged.k_pos)
                         FROM paged WHERE paged.k_pos <= v_tamanho), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', v_tamanho,
    'tem_mais', EXISTS (SELECT 1 FROM paged WHERE paged.k_pos > v_tamanho),
    'proximo_cursor', (
      SELECT rtrim(translate(encode(convert_to(
               jsonb_build_array('p1', paged.k_d::text, paged.k_b, paged.k_u, paged.k_n, paged.profile_id,
                                 v_filtros)::text,
               'UTF8'), 'base64'), E'+/\n', '-_'), '=')
        FROM paged
       WHERE paged.k_pos = v_tamanho
         AND EXISTS (SELECT 1 FROM paged AS seguinte WHERE seguinte.k_pos > v_tamanho))
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date, text) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 9) Cidades da vitrine
-- ---------------------------------------------------------------------------
-- Cidades com perfis publicados, para a tela (F0): UF em maiúsculas e a cidade como gravada, com a
-- contagem. Roda como quem chama (SECURITY INVOKER): lê só o que o anônimo já lê pela view do catálogo.
-- Sem UF ou sem cidade (vazias inclusive) fica de fora.
CREATE FUNCTION public.brizu_cidades_do_catalogo()
  RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path TO ''
  AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('uf', c.uf, 'cidade', c.cidade, 'perfis', c.perfis) ORDER BY c.uf, c.cidade), '[]')
    FROM (
      SELECT pg_catalog.upper(p.state) AS uf, p.city AS cidade, pg_catalog.count(*) AS perfis
        FROM public.barber_catalog_profiles_scoped AS p
       WHERE p.published = true
         AND pg_catalog.btrim(coalesce(p.state, '')) <> ''
         AND pg_catalog.btrim(coalesce(p.city, '')) <> ''
       GROUP BY pg_catalog.upper(p.state), p.city
    ) AS c;
$$;
COMMENT ON FUNCTION public.brizu_cidades_do_catalogo() IS
  'Cidades com perfis publicados na vitrine: [{uf, cidade, perfis}] num valor só, porque a API corta em 1.000 linhas sem avisar (20261124003150). Roda como quem chama.';
REVOKE ALL ON FUNCTION public.brizu_cidades_do_catalogo() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cidades_do_catalogo() TO anon, authenticated, service_role;

COMMIT;
