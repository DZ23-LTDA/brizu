-- O caminho da dona até assinar (V4), contado sem identificar ninguém.
--
-- Dois grupos que não se misturam:
--   * no site: passagens por dia, passo e origem. Sem cookie, IP, navegador, sessão ou texto digitado;
--   * no banco: das empresas criadas no período pela própria dona, quantas já têm serviço, agendamento e assinatura. Sai das
--     datas que o banco já guarda, sem evento novo.
-- A origem só vale se estiver na lista; o resto vira "sem_origem" e o que foi escrito no endereço não é guardado. Ela só
-- aparece do mês passado inteiro, com pelo menos 30 passagens no passo e 10 na origem, arredondada para baixo de dez em dez:
-- com pouca gente, o cruzamento poderia apontar alguém.
-- As contagens do site e as do agendamento (20261124002520), que não tinham prazo, ficam 13 meses.
-- Desfazer: docs/deploy/rollback/20261124003775-desfaz-caminho-ate-assinar.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE private.brizu_passos_do_site (
  dia date NOT NULL,
  passo text NOT NULL CHECK (passo IN ('negocios', 'planos', 'cadastro')),
  origem text NOT NULL CHECK (origem IN ('sem_origem', 'google', 'instagram', 'facebook', 'whatsapp', 'tiktok', 'youtube')),
  total bigint NOT NULL CHECK (total > 0),
  PRIMARY KEY (dia, passo, origem)
);
COMMENT ON TABLE private.brizu_passos_do_site IS
  'Passagens pelo site por dia, passo e origem da lista. Nada de pessoa. Apagadas depois de 13 meses.';
ALTER TABLE private.brizu_passos_do_site ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_passos_do_site FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_contar_passo_do_site(_passo text, _origem text) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path TO ''
  AS $$
  INSERT INTO private.brizu_passos_do_site AS p (dia, passo, origem, total)
  VALUES ((pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date, _passo,
          CASE WHEN _origem IN ('google', 'instagram', 'facebook', 'whatsapp', 'tiktok', 'youtube') THEN _origem ELSE 'sem_origem' END, 1)
  ON CONFLICT (dia, passo, origem) DO UPDATE SET total = p.total + 1;
$$;
COMMENT ON FUNCTION public.brizu_contar_passo_do_site(text, text) IS
  'Só o servidor: soma uma passagem no passo do site. Origem fora da lista vira "sem_origem".';

CREATE FUNCTION public.brizu_plataforma_caminho_ate_assinar(_ator uuid, _dias integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_hoje date := (pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_mes date := pg_catalog.date_trunc('month', v_hoje)::date;
  v_desde date := v_hoje - _dias + 1;
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.has_role(_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  -- períodos fixos: dois períodos vizinhos, um menos o outro, mostrariam um dia só
  IF _dias IS NULL OR _dias NOT IN (30, 90, 365) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'periodo_invalido';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'site', (
      SELECT coalesce(pg_catalog.jsonb_object_agg(passo, pg_catalog.jsonb_build_object('total', coalesce(t.total, 0), 'origens', coalesce(m.origens, '{}'::jsonb))), '{}'::jsonb)
        FROM (SELECT p.passo, pg_catalog.sum(p.total) AS total
                FROM private.brizu_passos_do_site AS p
               WHERE p.dia >= v_desde
               GROUP BY p.passo) AS t
        -- a origem é sempre a do mês passado inteiro, seja qual for o período: meses não se sobrepõem, e um período menos o
        -- outro não mostra um grupo pequeno. De dez em dez, para baixo, para a conta com o total também não mostrar
        -- FULL: no começo do mês, o passo pode ter tido visita só no mês passado, antes do período escolhido
        FULL JOIN (SELECT o.passo, pg_catalog.jsonb_object_agg(o.origem, o.total - o.total % 10)
                            FILTER (WHERE o.origem <> 'sem_origem' AND o.total >= 10 AND o.do_passo >= 30) AS origens
                     FROM (SELECT p.passo, p.origem, pg_catalog.sum(p.total) AS total,
                                  pg_catalog.sum(pg_catalog.sum(p.total)) OVER (PARTITION BY p.passo) AS do_passo
                             FROM private.brizu_passos_do_site AS p
                            WHERE p.dia >= (v_mes - interval '1 month')::date AND p.dia < v_mes
                            GROUP BY p.passo, p.origem) AS o
                    GROUP BY o.passo) AS m USING (passo)),
    'empresas', (
      SELECT pg_catalog.jsonb_build_object(
               'criadas', pg_catalog.count(*),
               'com_servico', pg_catalog.count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.services AS v WHERE v.shop_id = e.id)),
               'com_agendamento', pg_catalog.count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.shop_id = e.id)),
               -- pagou o plano por Pix ou assinou com cartão de verdade, mesmo que já tenha saído; concessão não conta
               'assinaram', pg_catalog.count(*) FILTER (WHERE
                 EXISTS (SELECT 1 FROM public.pix_charges AS x WHERE x.shop_id = e.id AND x.paid_at IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM public.stripe_subscriptions AS c WHERE c.shop_id = e.id AND c.environment = 'live'
                               AND c.status NOT IN ('incomplete', 'incomplete_expired'))))
        -- a primeira empresa de cada dona; a segunda não passou de novo por este caminho
        FROM (SELECT DISTINCT ON (s.owner_id) s.id, s.created_at, s.source, s.claim_status, s.claimed_at
                FROM public.shops AS s ORDER BY s.owner_id, s.created_at, s.id) AS e
       WHERE e.created_at >= (v_desde::timestamp AT TIME ZONE 'America/Sao_Paulo')
         -- criada pela plataforma ou vinda do catálogo não conta: não foi a dona que se cadastrou
         AND e.source IS NULL AND e.claimed_at IS NULL AND e.claim_status = 'claimed'
         AND NOT EXISTS (SELECT 1 FROM public.platform_shop_creations AS c WHERE c.shop_id = e.id))
  );
END;
$$;
COMMENT ON FUNCTION public.brizu_plataforma_caminho_ate_assinar(uuid, integer) IS
  'Só o servidor, para o super admin: passagens pelos passos do site e o que fizeram as empresas criadas em 30, 90 ou 365 dias.';

REVOKE ALL ON FUNCTION public.brizu_contar_passo_do_site(text, text), public.brizu_plataforma_caminho_ate_assinar(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contar_passo_do_site(text, text), public.brizu_plataforma_caminho_ate_assinar(uuid, integer)
  TO service_role;

CREATE FUNCTION private.brizu_apagar_contagens_antigas() RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path TO ''
  AS $$
  DELETE FROM private.brizu_passos_do_site
   WHERE dia < ((pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '13 months')::date;
  DELETE FROM private.brizu_passos_do_agendamento
   WHERE dia < ((pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '13 months')::date;
$$;
COMMENT ON FUNCTION private.brizu_apagar_contagens_antigas() IS
  'Rotina diária: apaga as contagens do site e do agendamento com mais de 13 meses.';
REVOKE ALL ON FUNCTION private.brizu_apagar_contagens_antigas() FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('brizu-retencao-contagens', '57 4 * * *',
      'SELECT private.brizu_apagar_contagens_antigas()');
  ELSE
    RAISE WARNING 'pg_cron ausente: brizu-retencao-contagens NÃO agendada';
  END IF;
  -- a vigia das rotinas (20261124003660) pode ainda não estar neste banco
  IF to_regclass('private.brizu_rotinas') IS NOT NULL THEN
    INSERT INTO private.brizu_rotinas (nome, prazo, pela_rota, perde, titulo) VALUES
      ('brizu-retencao-contagens', interval '26 hours', false, 'Contagens de visitas com mais de 13 meses continuam guardadas.', 'Prazo das contagens de visitas');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
