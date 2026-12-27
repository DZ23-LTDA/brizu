-- PLANO-BRIZU R64-A, commit 1 (migração 20261124003321): o convite de posse só vale para conta de e-mail
-- provado e para loja sem dona, e emitir ou revogar nunca reabre loja reivindicada. Roda numa transação e DESFAZ tudo.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- o resgate como o servidor faz; devolve 'ok' ou o código da recusa
CREATE FUNCTION pg_temp.resgatar(_convite text, _quem text, _ramos text[] DEFAULT ARRAY['tattoo']) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT CASE WHEN r.ok THEN 'ok' ELSE r.error END INTO v
    FROM public.redeem_shop_claim_invite(_convite, pg_temp.id(_quem), _ramos) r;
  RESET ROLE;
  RETURN v;
END $f$;
-- convite e loja depois: situação do convite, dona da loja e situação dela
CREATE FUNCTION pg_temp.estado(_convite text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT i.status || ' ' || coalesce((SELECT x.nome FROM ids x WHERE x.id = s.owner_id), 'ninguem') || ' ' || s.claim_status
    FROM public.shop_claim_invites i JOIN public.shops s ON s.id = i.shop_id WHERE i.token_hash = _convite
$f$;

INSERT INTO ids (nome) VALUES ('importador'), ('sem_prova'), ('fone_sim_email_nao'), ('banida'), ('excluida'),
  ('ana'), ('bia'), ('so_fone'), ('whatsapp'), ('loja'), ('loja_fone'), ('loja_removida'), ('loja_reaberta');
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, phone, email_confirmed_at, phone_confirmed_at, banned_until, deleted_at)
  SELECT i.id, CASE i.nome WHEN 'so_fone' THEN NULL WHEN 'whatsapp' THEN 'wa_5511900003321@dz23.local'
                          ELSE 'prova-posse-' || i.id || '@teste.invalid' END,
         CASE WHEN i.nome LIKE '%fone%' THEN '5511' || lpad((abs(hashtext(i.id::text)) % 1000000000)::text, 9, '9') END,
         CASE WHEN i.nome NOT IN ('sem_prova', 'fone_sim_email_nao', 'so_fone') THEN now() END,
         CASE WHEN i.nome LIKE '%fone%' THEN now() END,
         CASE WHEN i.nome = 'banida' THEN now() + interval '1 day' END,
         CASE WHEN i.nome = 'excluida' THEN now() END
    FROM ids i WHERE i.nome NOT LIKE 'loja%';
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, claim_status)
  SELECT ARRAY['barbearia'], i.id, pg_temp.id('importador'), 'Prova Posse', 'prova-posse-' || i.id,
         CASE WHEN i.nome = 'loja_removida' THEN 'removed' ELSE 'invited' END
    FROM ids i WHERE i.nome LIKE 'loja%';
  INSERT INTO ids (nome) VALUES ('fantasma'); -- um id que não está em auth.users
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at) VALUES
    (pg_temp.id('loja'), 'posse-1', 'active', now() + interval '1 day'),
    (pg_temp.id('loja'), 'posse-2', 'active', now() + interval '1 day'),
    (pg_temp.id('loja_fone'), 'posse-fone', 'active', now() + interval '1 day'),
    (pg_temp.id('loja_reaberta'), 'posse-reaberta', 'active', now() + interval '1 day'),
    (pg_temp.id('loja_removida'), 'posse-removida', 'active', now() + interval '1 day');
  -- já foi entregue, e a revogação antiga a devolveu ao catálogo
  UPDATE public.shops SET claimed_at = now() - interval '9 days' WHERE id = pg_temp.id('loja_reaberta');
END $$;

-- 1) ATAQUE: conta com o e-mail de outra pessoa, sem prova. Recusada, e o convite não é gasto
SELECT pg_temp.igual('e-mail não confirmado', pg_temp.resgatar('posse-1', 'sem_prova'), 'email_not_confirmed');
SELECT pg_temp.igual('telefone provado não prova o e-mail', pg_temp.resgatar('posse-1', 'fone_sim_email_nao'), 'email_not_confirmed');
SELECT pg_temp.igual('conta banida', pg_temp.resgatar('posse-1', 'banida'), 'email_not_confirmed');
SELECT pg_temp.igual('conta excluída', pg_temp.resgatar('posse-1', 'excluida'), 'email_not_confirmed');
SELECT pg_temp.igual('conta que não existe', pg_temp.resgatar('posse-1', 'fantasma'), 'email_not_confirmed');
SELECT pg_temp.igual('nada mudou', pg_temp.estado('posse-1'), 'active importador invited');
SELECT pg_temp.igual('ninguém entrou na equipe',
  (SELECT count(*)::text FROM public.shop_members m WHERE m.shop_id = pg_temp.id('loja')), '0');

SELECT pg_temp.igual('conta só de telefone', pg_temp.resgatar('posse-fone', 'so_fone'), 'email_not_confirmed');
SELECT pg_temp.igual('conta do WhatsApp (e-mail interno)', pg_temp.resgatar('posse-fone', 'whatsapp'), 'email_not_confirmed');
SELECT pg_temp.igual('o convite não foi gasto', pg_temp.estado('posse-fone'), 'active importador invited');

-- a massa entrou sem os gatilhos: a linha da prontidão, que toda loja de verdade tem, nasce aqui
SELECT private.brizu_recalcular_prontidao(ARRAY[pg_temp.id('loja')]);

-- 2) a mesma conta, depois de confirmar o e-mail, resgata com o mesmo convite
UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.id('sem_prova');
-- sem ramo (tela antiga, lista vazia, ramo que não existe) nada é entregue, e o convite não é gasto (20261124003451)
SELECT pg_temp.igual('ATAQUE: ' || c.caso, pg_temp.resgatar('posse-1', 'sem_prova', c.ramos), 'ramo_required')
  FROM (VALUES ('sem ramo', NULL::text[]), ('lista vazia', '{}'), ('ramo inexistente', ARRAY['padaria']),
               ('um bom e um inexistente', ARRAY['tattoo', 'padaria'])) AS c(caso, ramos);
SELECT pg_temp.igual('o convite sem ramo não foi gasto', pg_temp.estado('posse-1'), 'active importador invited');
UPDATE public.shops SET ramos_a_confirmar = true WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('depois da prova', pg_temp.resgatar('posse-1', 'sem_prova'), 'ok');
SELECT pg_temp.igual('loja entregue', pg_temp.estado('posse-1'), 'used sem_prova claimed');
SELECT pg_temp.igual('com o ramo de quem recebeu, já confirmado',
  (SELECT s.ramos::text || ' ' || s.ramos_a_confirmar FROM public.shops s WHERE s.id = pg_temp.id('loja')), '{tattoo} false');
-- os gatilhos da troca de dona: a equipe tem só a nova (3158) e a prontidão gravada é a que a regra dá (3150)
SELECT pg_temp.igual('equipe', (SELECT string_agg(coalesce(x.nome, '?') || ':' || m.role, ' ') FROM public.shop_members m
  LEFT JOIN ids x ON x.id = m.user_id WHERE m.shop_id = pg_temp.id('loja')), 'sem_prova:owner');
CREATE TEMP TABLE prontidao_antes ON COMMIT DROP AS
  SELECT p.pronta, p.reavaliar_em FROM private.brizu_prontidao_loja p WHERE p.shop_id = pg_temp.id('loja');
SELECT private.brizu_recalcular_prontidao(ARRAY[pg_temp.id('loja')]);
SELECT pg_temp.igual('prontidão gravada', (SELECT to_jsonb(a)::text FROM prontidao_antes a),
  (SELECT jsonb_build_object('pronta', p.pronta, 'reavaliar_em', p.reavaliar_em)::text
     FROM private.brizu_prontidao_loja p WHERE p.shop_id = pg_temp.id('loja')));

-- 3) ATAQUE: o segundo convite ativo da mesma loja não a toma de quem já reivindicou
SELECT pg_temp.igual('segundo convite', pg_temp.resgatar('posse-2', 'bia'), 'already_claimed');
SELECT pg_temp.igual('a dona continua', pg_temp.estado('posse-2'), 'revoked sem_prova claimed');
SELECT pg_temp.igual('convite usado de novo', pg_temp.resgatar('posse-1', 'ana'), 'already_claimed');

-- 4) loja removida do catálogo não é entregue
SELECT pg_temp.igual('loja removida', pg_temp.resgatar('posse-removida', 'ana'), 'invite_inactive');
SELECT pg_temp.igual('ATAQUE: loja já entregue e devolvida ao catálogo', pg_temp.resgatar('posse-reaberta', 'ana'), 'already_claimed');

-- 5) ATAQUE (V4): com a tela antiga aberta, revogar ou emitir em loja reivindicada não a reabre
CREATE FUNCTION pg_temp.tentar(_o_que text, _loja text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SET LOCAL ROLE service_role;
  IF _o_que = 'revogar' THEN
    v := public.brizu_revogar_convite_de_posse(pg_temp.id(_loja))::text;
  ELSE
    PERFORM public.brizu_emitir_convite_de_posse(pg_temp.id(_loja), _o_que, now() + interval '1 day', pg_temp.id('importador'));
    v := 'emitido';
  END IF;
  RESET ROLE;
  RETURN v;
EXCEPTION WHEN object_not_in_prerequisite_state THEN
  RETURN 'recusado';
END $f$;
SELECT pg_temp.igual('revogar em loja com dona', pg_temp.tentar('revogar', 'loja'), 'recusado');
SELECT pg_temp.igual('emitir em loja com dona', pg_temp.tentar('posse-novo', 'loja'), 'recusado');
SELECT pg_temp.igual('emitir para a loja já entregue', pg_temp.tentar('posse-reaberta-2', 'loja_reaberta'), 'recusado');
SELECT pg_temp.igual('nada mudou na loja com dona', pg_temp.estado('posse-1'), 'used sem_prova claimed');
SELECT pg_temp.igual('nenhum convite novo', (SELECT count(*)::text FROM public.shop_claim_invites WHERE token_hash = 'posse-novo'), '0');
SELECT pg_temp.igual('revogar em loja removida', pg_temp.tentar('revogar', 'loja_removida'), 'recusado');

-- 6) emitir encerra o anterior; revogar devolve a loja ao catálogo; o convite encerrado não entrega nada
SELECT pg_temp.igual('emitir', pg_temp.tentar('posse-fone-2', 'loja_fone'), 'emitido');
SELECT pg_temp.igual('o anterior caiu', pg_temp.resgatar('posse-fone', 'ana'), 'invite_inactive');
SELECT pg_temp.igual('o novo vale', pg_temp.estado('posse-fone-2'), 'active importador invited');
SELECT pg_temp.igual('revogar', pg_temp.tentar('revogar', 'loja_fone'), '1');
SELECT pg_temp.igual('revogado', pg_temp.estado('posse-fone-2'), 'revoked importador imported');
SELECT pg_temp.igual('convite revogado', pg_temp.resgatar('posse-fone-2', 'ana'), 'invite_inactive');

-- 7) pelo navegador ninguém chama as rotinas
DO $$
DECLARE v_papel text; v_rotina text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_rotina IN ARRAY ARRAY['public.redeem_shop_claim_invite(text,uuid,text[])',
      'public.brizu_emitir_convite_de_posse(uuid,text,timestamptz,uuid,text)',
      'public.brizu_revogar_convite_de_posse(uuid)', 'private.brizu_prender_loja_a_reivindicar(uuid)'] LOOP
      IF has_function_privilege(v_papel, v_rotina, 'EXECUTE') THEN
        RAISE EXCEPTION 'FALHOU: % executa %', v_papel, v_rotina;
      END IF;
    END LOOP;
  END LOOP;
END $$;

SELECT 'convite-de-posse: APROVADO' AS resultado;
ROLLBACK;
