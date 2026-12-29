-- 3464 (item 1.204): "Ganhei hoje" em brizu_comissoes_minhas. O dia é o do estabelecimento, a conta é a do mês, e cada
-- papel só vê a própria. Via authenticator (npm run test:db-local). Roda numa transação e DESFAZ tudo.
-- Contraprova: sem a migração, hoje_centavos não existe e o primeiro caso reprova; com o dia em UTC, os fusos reprovam.
BEGIN;
-- há estabelecimento em fuso de fora do Brasil, para o dia de lá ser outro: a lista (shops_fuso_chk, 003548) sai só dentro desta
-- transação, que termina em ROLLBACK
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
CREATE TEMP TABLE p (k text PRIMARY KEY, v uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE plpgsql STABLE AS $f$
DECLARE r uuid;
BEGIN
  SELECT v INTO r FROM p WHERE k = _k;
  IF r IS NULL THEN RAISE EXCEPTION 'prova: % não existe', _k; END IF;
  RETURN r;
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

INSERT INTO p (k) SELECT unnest(ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'barbeiro', 'colega', 'cliente', 'estranho', 'ex',
  'loja', 'loja_kiritimati', 'loja_pago', 'prof', 'prof_colega', 'prof_dona', 'prof_ex', 'prof_kiritimati', 'prof_pago']);

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) SELECT v, k || '-3464-' || v || '@teste.invalid' FROM p
 WHERE k IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'barbeiro', 'colega', 'cliente', 'estranho', 'ex');
INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
SELECT pg_temp.v(l.k), ARRAY['barbearia'], pg_temp.v('dona'), 'Prova 3464', 'prova-3464-' || pg_temp.v(l.k), 'pro', 'active',
       now() + interval '10 days', now() + interval '10 days', l.fuso
  FROM (VALUES ('loja', 'America/Sao_Paulo'), ('loja_kiritimati', 'Pacific/Kiritimati'), ('loja_pago', 'Pacific/Pago_Pago')) l(k, fuso);
-- 'ex' já saiu da equipe: a ficha dele continua ligada à conta, o vínculo não
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.v(m.loja), pg_temp.v(m.k), m.papel::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'barbeiro', 'professional'), ('loja', 'colega', 'professional'),
               ('loja_kiritimati', 'barbeiro', 'professional'), ('loja_pago', 'barbeiro', 'professional')) m(loja, k, papel);
INSERT INTO public.professionals (id, shop_id, name, active, user_id, commission_pct)
SELECT pg_temp.v(f.k), pg_temp.v(f.loja), f.k, true, pg_temp.v(f.conta), 40
  FROM (VALUES ('prof', 'loja', 'barbeiro'), ('prof_colega', 'loja', 'colega'), ('prof_dona', 'loja', 'dona'), ('prof_ex', 'loja', 'ex'),
               ('prof_kiritimati', 'loja_kiritimati', 'barbeiro'), ('prof_pago', 'loja_pago', 'barbeiro')) f(k, loja, conta);
INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (pg_temp.v('loja'), 'Cliente', '5561990003464', pg_temp.v('cliente'));
-- em cada estabelecimento: a primeira do dia, a última da véspera, uma já paga e uma cancelada
INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
SELECT s.id, pg_temp.v(f.prof), c.valor, c.situacao, d.meia_noite + c.depois
  FROM (VALUES ('loja', 'prof'), ('loja_kiritimati', 'prof_kiritimati'), ('loja_pago', 'prof_pago')) f(loja, prof)
  JOIN public.shops s ON s.id = pg_temp.v(f.loja)
 CROSS JOIN LATERAL (SELECT date_trunc('day', now() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone AS meia_noite) d
 CROSS JOIN (VALUES (10.55, 'pending', interval '0'), (1000, 'pending', interval '-1 second'), (20.10, 'paid', interval '0'),
                    (5000, 'canceled', interval '0')) c(valor, situacao, depois);
INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
VALUES (pg_temp.v('loja'), pg_temp.v('prof_colega'), 7, 'pending', now()), (pg_temp.v('loja'), pg_temp.v('prof_dona'), 3, 'pending', now()),
       (pg_temp.v('loja'), pg_temp.v('prof_ex'), 9, 'pending', now()),
       -- com data à frente: não é de hoje nem do mês
       (pg_temp.v('loja'), pg_temp.v('prof'), 800, 'pending', now() + interval '1 hour');
SET LOCAL session_replication_role = origin;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $$
DECLARE c record; m jsonb;
BEGIN
  FOR c IN SELECT * FROM (VALUES
      ('barbeiro', 'loja', 3065, 2), ('barbeiro', 'loja_kiritimati', 3065, 2), ('barbeiro', 'loja_pago', 3065, 2),
      ('colega', 'loja', 700, 1), ('dona', 'loja', 300, 1),
      -- sem ficha, de fora ou já desligado: zero, nunca nulo nem o valor de alguém
      ('socia', 'loja', 0, 0), ('admin', 'loja', 0, 0), ('gerente', 'loja', 0, 0), ('recepcao', 'loja', 0, 0), ('cliente', 'loja', 0, 0),
      ('estranho', 'loja', 0, 0), ('ex', 'loja', 0, 0), ('colega', 'loja_pago', 0, 0)) t(quem, loja, centavos, quantas) LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.v(c.quem), 'role', 'authenticated')::text, true);
    m := public.brizu_comissoes_minhas(pg_temp.v(c.loja));
    PERFORM pg_temp.confere((m ->> 'hoje_centavos')::bigint = c.centavos AND (m ->> 'hoje_quantidade')::int = c.quantas,
      format('%s em %s: %s', c.quem, c.loja, m));
    PERFORM pg_temp.confere((m ->> 'hoje_centavos')::bigint <= (m ->> 'mes_centavos')::bigint, format('%s em %s: hoje maior que o mês', c.quem, c.loja));
    -- o período da Sofia não mexe no hoje
    PERFORM pg_temp.confere(public.brizu_comissoes_minhas(pg_temp.v(c.loja), 1) -> 'hoje_centavos' = m -> 'hoje_centavos',
      format('%s em %s: o período mexeu no hoje', c.quem, c.loja));
  END LOOP;

  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  BEGIN
    PERFORM public.brizu_comissoes_minhas(pg_temp.v('loja'));
    RAISE EXCEPTION 'FALHOU: sem conta, leu';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM public.brizu_comissoes_minhas(pg_temp.v('loja'));
    RAISE EXCEPTION 'FALHOU: visitante leu';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
