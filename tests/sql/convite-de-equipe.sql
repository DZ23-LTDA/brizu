-- PLANO-BRIZU R64 (migração 20261124003370): ninguém entra na equipe sem aceitar, o papel global sai com o último
-- vínculo, e o convite só serve à conta do e-mail convidado. A gravação direta pela API, papel a papel, está em
-- matriz-de-papeis.sql. Roda numa transação e DESFAZ tudo.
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
-- como o servidor chama: a situação, ou o erro
CREATE FUNCTION pg_temp.emitir(_ator text, _email text, _papel text, _ficha text, _hash text, _vale interval DEFAULT '7 days')
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SET LOCAL ROLE service_role;
  v := public.brizu_emitir_convite_de_equipe(pg_temp.id('loja'), _email, _papel::public.member_role, pg_temp.id(_ficha),
                                             _hash, now() + _vale, pg_temp.id(_ator)) ->> 'situacao';
  RESET ROLE;
  RETURN v;
EXCEPTION WHEN insufficient_privilege OR check_violation THEN
  RETURN SQLSTATE;
END $f$;
CREATE FUNCTION pg_temp.aceitar(_hash text, _quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v := public.brizu_aceitar_convite_de_equipe(_hash, pg_temp.id(_quem));
  RESET ROLE;
  RETURN coalesce(v ->> 'erro', 'ok');
END $f$;
CREATE FUNCTION pg_temp.cancelar(_ator text, _hash text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v boolean; v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.convites_de_equipe WHERE token_hash = _hash;
  SET LOCAL ROLE service_role;
  v := public.brizu_cancelar_convite_de_equipe(pg_temp.id('loja'), coalesce(v_id, gen_random_uuid()), pg_temp.id(_ator));
  RESET ROLE;
  RETURN v::text;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN SQLSTATE;
END $f$;
CREATE FUNCTION pg_temp.papel(_quem text, _loja text DEFAULT 'loja') RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT m.role::text FROM public.shop_members m WHERE m.shop_id = pg_temp.id(_loja) AND m.user_id = pg_temp.id(_quem)
$f$;
CREATE FUNCTION pg_temp.globais(_quem text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT string_agg(r.role::text, ',' ORDER BY r.role::text) FROM public.user_roles r WHERE r.user_id = pg_temp.id(_quem)
$f$;
CREATE FUNCTION pg_temp.email(_quem text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT 'prova-equipe-' || _quem || '-' || pg_temp.id(_quem) || '@teste.invalid'
$f$;

INSERT INTO ids (nome) VALUES ('dona'), ('dona_b'), ('admin'), ('gerente'), ('ana'), ('bia'), ('caio'), ('sem_prova'),
  ('banida'), ('intrusa'), ('loja'), ('loja_b'), ('ficha'), ('ficha_2'), ('ficha_inativa');
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, banned_until)
  SELECT i.id, pg_temp.email(i.nome), CASE WHEN i.nome <> 'sem_prova' THEN now() END,
         CASE WHEN i.nome = 'banida' THEN now() + interval '1 day' END
    FROM ids i WHERE i.nome NOT LIKE 'loja%' AND i.nome NOT LIKE 'ficha%';
  INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id('ana'), 'Ana de Verdade') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) SELECT pg_temp.id('ana'), 'customer' ON CONFLICT DO NOTHING;
  INSERT INTO public.shops (ramos, id, owner_id, name, slug) VALUES
    (ARRAY['barbearia'], pg_temp.id('loja'), pg_temp.id('dona'), 'Prova Equipe', 'prova-equipe-' || pg_temp.id('loja')),
    (ARRAY['barbearia'], pg_temp.id('loja_b'), pg_temp.id('dona_b'), 'Prova Equipe B', 'prova-equipe-' || pg_temp.id('loja_b'));
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('admin'), 'admin'),
    (pg_temp.id('loja'), pg_temp.id('gerente'), 'manager'), (pg_temp.id('loja_b'), pg_temp.id('dona_b'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES
    (pg_temp.id('ficha'), pg_temp.id('loja'), 'Ficha 1', true), (pg_temp.id('ficha_2'), pg_temp.id('loja'), 'Ficha 2', true),
    (pg_temp.id('ficha_inativa'), pg_temp.id('loja'), 'Ficha 3', false);
END $$;

-- 1) quem convida
SELECT pg_temp.igual('dona convida para a equipe', pg_temp.emitir('dona', ' ' || upper(pg_temp.email('ana')), 'reception', NULL, 'h-ana'), 'emitido');
SELECT pg_temp.igual('admin não convida para a equipe', pg_temp.emitir('admin', 'x@teste.invalid', 'reception', NULL, 'h-x'), '42501');
SELECT pg_temp.igual('admin convida para uma ficha', pg_temp.emitir('admin', pg_temp.email('bia'), 'professional', 'ficha', 'h-bia'), 'emitido');
SELECT pg_temp.igual('gerente não convida', pg_temp.emitir('gerente', 'x@teste.invalid', 'professional', 'ficha_2', 'h-x'), '42501');
SELECT pg_temp.igual('dona de OUTRO estabelecimento não convida', pg_temp.emitir('dona_b', 'x@teste.invalid', 'professional', 'ficha_2', 'h-x'), '42501');
SELECT pg_temp.igual('papel de dona nunca por convite', pg_temp.emitir('dona', 'x@teste.invalid', 'owner', NULL, 'h-x'), '23514');
SELECT pg_temp.igual('convite de ficha só dá o papel de profissional',
  (SELECT papel::text FROM public.convites_de_equipe WHERE token_hash = 'h-bia'), 'professional');

-- 2) a resposta não diz quem tem conta; diz só quem já é da equipe daqui
SELECT pg_temp.igual('e-mail sem conta', pg_temp.emitir('dona', 'ninguem@teste.invalid', 'manager', NULL, 'h-ninguem'), 'emitido');
SELECT pg_temp.igual('quem é de outro estabelecimento', pg_temp.emitir('dona', pg_temp.email('dona_b'), 'manager', NULL, 'h-b'), 'emitido');
SELECT pg_temp.igual('quem já é daqui', pg_temp.emitir('dona', pg_temp.email('gerente'), 'reception', NULL, 'h-g'), 'ja_e_da_equipe');
SELECT pg_temp.igual('a própria conta', pg_temp.emitir('dona', pg_temp.email('dona'), 'professional', 'ficha_2', 'h-d'), 'propria_conta');
SELECT pg_temp.igual('ficha desativada', pg_temp.emitir('dona', 'x@teste.invalid', 'professional', 'ficha_inativa', 'h-x'), 'ficha_indisponivel');

-- 3) convidar não muda nada na pessoa convidada
SELECT pg_temp.igual('Ana não entrou', pg_temp.papel('ana'), NULL);
SELECT pg_temp.igual('Ana não ganhou papel', pg_temp.globais('ana'), 'customer');

-- 4) ataques ao aceite: nenhum gasta o convite
SELECT pg_temp.igual('com o link de outra pessoa', pg_temp.aceitar('h-ana', 'intrusa'), 'outra_conta');
SELECT pg_temp.igual('código inventado', pg_temp.aceitar('h-nada', 'ana'), 'convite_invalido');
SELECT pg_temp.emitir('dona', pg_temp.email('sem_prova'), 'admin', NULL, 'h-sem-prova');
SELECT pg_temp.igual('conta que não provou o e-mail', pg_temp.aceitar('h-sem-prova', 'sem_prova'), 'email_nao_confirmado');
SELECT pg_temp.emitir('dona', pg_temp.email('banida'), 'admin', NULL, 'h-banida');
SELECT pg_temp.igual('conta banida', pg_temp.aceitar('h-banida', 'banida'), 'email_nao_confirmado');
SELECT pg_temp.igual('ninguém entrou', (SELECT count(*)::text FROM public.shop_members WHERE shop_id = pg_temp.id('loja')), '3');

-- 5) o aceite: entra com o papel do convite, o nome do perfil fica, e o link não serve duas vezes
SELECT pg_temp.igual('Ana aceita', pg_temp.aceitar('h-ana', 'ana'), 'ok');
SELECT pg_temp.igual('papel da Ana', pg_temp.papel('ana'), 'reception');
SELECT pg_temp.igual('papel global da Ana', pg_temp.globais('ana'), 'customer,reception');
SELECT pg_temp.igual('nome da Ana', (SELECT full_name FROM public.profiles WHERE id = pg_temp.id('ana')), 'Ana de Verdade');
SELECT pg_temp.igual('de novo', pg_temp.aceitar('h-ana', 'ana'), 'convite_invalido');
SELECT pg_temp.igual('Bia aceita a ficha', pg_temp.aceitar('h-bia', 'bia'), 'ok');
SELECT pg_temp.igual('a ficha é da Bia', (SELECT user_id::text FROM public.professionals WHERE id = pg_temp.id('ficha')), pg_temp.id('bia')::text);
SELECT pg_temp.igual('Bia em duas fichas', pg_temp.emitir('dona', pg_temp.email('bia'), 'professional', 'ficha_2', 'h-bia-2'), 'conta_em_outra_ficha');
-- quem já é da equipe e recebe uma ficha fica com o papel que tem
SELECT pg_temp.igual('ficha para a gerente', pg_temp.emitir('dona', pg_temp.email('gerente'), 'professional', 'ficha_2', 'h-ger'), 'emitido');
SELECT pg_temp.igual('gerente aceita', pg_temp.aceitar('h-ger', 'gerente'), 'ok');
SELECT pg_temp.igual('gerente segue gerente', pg_temp.papel('gerente'), 'manager');

-- 6) o convite anterior só cai quando o e-mail do novo é aceito pelo provedor (20261124003375). 'outra_conta' = o link
--    vale, mas não para quem tentou; 'convite_invalido' = o link não vale mais
CREATE FUNCTION pg_temp.concluir(_hash text, _enviado boolean) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v boolean; v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.convites_de_equipe WHERE token_hash = _hash;
  SET LOCAL ROLE service_role;
  v := public.brizu_concluir_envio_do_convite(coalesce(v_id, gen_random_uuid()), _enviado);
  RESET ROLE;
  RETURN v::text;
END $f$;
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'manager', NULL, 'h-caio-0');
SELECT pg_temp.igual('primeiro convite, e-mail não saiu', pg_temp.concluir('h-caio-0', false), 'false');
SELECT pg_temp.igual('nada fica pendente', pg_temp.aceitar('h-caio-0', 'intrusa'), 'convite_invalido');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'manager', NULL, 'h-caio-1');
SELECT pg_temp.igual('enviado', pg_temp.concluir('h-caio-1', true), 'true');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-falha');
SELECT pg_temp.igual('o e-mail não saiu, e há anterior valendo', pg_temp.concluir('h-caio-falha', false), 'true');
SELECT pg_temp.igual('o e-mail não saiu: o link novo não vale', pg_temp.aceitar('h-caio-falha', 'intrusa'), 'convite_invalido');
SELECT pg_temp.igual('o e-mail não saiu: o antigo vale', pg_temp.aceitar('h-caio-1', 'intrusa'), 'outra_conta');
SELECT pg_temp.concluir('h-caio-1', false);
SELECT pg_temp.igual('a conclusão de falha não apaga convite enviado', pg_temp.aceitar('h-caio-1', 'intrusa'), 'outra_conta');
-- dois reenvios ao mesmo tempo: o primeiro conclui, o segundo falha
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-2');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-2b');
SELECT pg_temp.igual('antes de concluir, o antigo vale', pg_temp.aceitar('h-caio-1', 'intrusa'), 'outra_conta');
SELECT pg_temp.igual('o novo saiu', pg_temp.concluir('h-caio-2', true), 'true');
SELECT pg_temp.igual('o link antigo', pg_temp.aceitar('h-caio-1', 'caio'), 'convite_invalido');
SELECT pg_temp.concluir('h-caio-2b', false);
SELECT pg_temp.igual('o que saiu continua valendo', pg_temp.aceitar('h-caio-2', 'intrusa'), 'outra_conta');
-- um envio antigo que ficou sem conclusão não sobrevive ao reenvio seguinte; e os dois concluem: fica o último
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-orfao');
UPDATE public.convites_de_equipe SET criado_em = now() - interval '1 hour' WHERE token_hash = 'h-caio-orfao';
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-2c');
SELECT pg_temp.concluir('h-caio-2c', true);
SELECT pg_temp.igual('fica um convite enviado',
  (SELECT string_agg(token_hash, ',') FROM public.convites_de_equipe WHERE email = pg_temp.email('caio')), 'h-caio-2c');
UPDATE public.convites_de_equipe SET token_hash = 'h-caio-2' WHERE token_hash = 'h-caio-2c';
-- vencido não conta como anterior; a ficha segue a mesma regra, até com outro e-mail, sem tocar no convite da tela Acessos
UPDATE public.convites_de_equipe SET expira_em = now() - interval '1 day' WHERE token_hash = 'h-caio-2';
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-venc');
SELECT pg_temp.igual('anterior vencido não conta', pg_temp.concluir('h-caio-venc', false), 'false');
UPDATE public.convites_de_equipe SET expira_em = now() + interval '1 day' WHERE token_hash = 'h-caio-2';
UPDATE public.professionals SET user_id = NULL WHERE id = pg_temp.id('ficha_2');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'professional', 'ficha_2', 'h-ficha-1');
SELECT pg_temp.concluir('h-ficha-1', true);
SELECT pg_temp.emitir('dona', pg_temp.email('intrusa'), 'professional', 'ficha_2', 'h-ficha-2');
SELECT pg_temp.concluir('h-ficha-2', true);
SELECT pg_temp.igual('o anterior da ficha caiu', pg_temp.aceitar('h-ficha-1', 'caio'), 'convite_invalido');
SELECT pg_temp.igual('o da tela Acessos ficou', pg_temp.aceitar('h-caio-2', 'intrusa'), 'outra_conta');
-- aceitar encerra os dois links da pessoa, mesmo com um reenvio em curso
SELECT pg_temp.emitir('dona', pg_temp.email('intrusa'), 'professional', 'ficha_2', 'h-ficha-3');
SELECT pg_temp.igual('aceita com um reenvio em curso', pg_temp.aceitar('h-ficha-2', 'intrusa'), 'ok');
SELECT pg_temp.igual('o reenvio não conclui', pg_temp.concluir('h-ficha-3', true), 'false');
SELECT pg_temp.igual('e o link dele não vale', pg_temp.aceitar('h-ficha-3', 'intrusa'), 'convite_invalido');
UPDATE public.professionals SET user_id = NULL WHERE id = pg_temp.id('ficha_2');
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('intrusa');

-- cancelado e vencido não valem. O app anterior desfaz o reenvio que falhou cancelando só ele: o enviado fica.
-- Cancelar o enviado encerra também o reenvio em curso
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-antigo');
SELECT pg_temp.igual('app anterior desfaz o que falhou', pg_temp.cancelar('dona', 'h-caio-antigo'), 'true');
SELECT pg_temp.igual('o enviado ficou', pg_temp.aceitar('h-caio-2', 'intrusa'), 'outra_conta');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-curso');
SELECT pg_temp.igual('admin não cancela convite da dona', pg_temp.cancelar('admin', 'h-caio-2'), 'false');
SELECT pg_temp.igual('de fora não cancela', pg_temp.cancelar('dona_b', 'h-caio-2'), '42501');
SELECT pg_temp.igual('dona cancela', pg_temp.cancelar('dona', 'h-caio-2'), 'true');
SELECT pg_temp.igual('cancelado', pg_temp.aceitar('h-caio-2', 'caio'), 'convite_invalido');
SELECT pg_temp.igual('o reenvio em curso caiu junto', pg_temp.aceitar('h-caio-curso', 'caio'), 'convite_invalido');
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-caio-3', '-1 second');
SELECT pg_temp.igual('vencido', pg_temp.aceitar('h-caio-3', 'caio'), 'convite_vencido');
UPDATE public.convites_de_equipe SET expira_em = now() - interval '31 days' WHERE token_hash = 'h-caio-3';
SELECT pg_temp.emitir('dona', 'outra@teste.invalid', 'reception', NULL, 'h-outra');
SELECT pg_temp.igual('vencido há 31 dias é apagado',
  (SELECT count(*)::text FROM public.convites_de_equipe WHERE token_hash = 'h-caio-3'), '0');

-- 6b) estabelecimento suspenso pela plataforma (20261124003333): não convida nem recebe ninguém, e o convite não se gasta
SELECT pg_temp.emitir('dona', pg_temp.email('caio'), 'reception', NULL, 'h-susp');
SELECT pg_temp.concluir('h-susp', true);
SET LOCAL ROLE service_role;
SELECT public.brizu_tirar_do_ar(pg_temp.id('loja'), 'suspensao', 'prova');
RESET ROLE;
SELECT pg_temp.igual('suspenso não convida para a equipe', pg_temp.emitir('dona', 'nova@teste.invalid', 'manager', NULL, 'h-susp-2'), 'estabelecimento_suspenso');
SELECT pg_temp.igual('nem para uma ficha', pg_temp.emitir('admin', 'nova@teste.invalid', 'professional', 'ficha_2', 'h-susp-2'), 'estabelecimento_suspenso');
SELECT pg_temp.igual('quem não pode convidar não fica sabendo', pg_temp.emitir('gerente', 'nova@teste.invalid', 'manager', NULL, 'h-susp-2'), '42501');
SELECT pg_temp.igual('nada foi gravado', (SELECT count(*)::text FROM public.convites_de_equipe WHERE token_hash = 'h-susp-2'), '0');
SELECT pg_temp.igual('suspenso não aceita', pg_temp.aceitar('h-susp', 'caio'), 'indisponivel_agora');
SELECT pg_temp.igual('Caio ficou de fora', pg_temp.papel('caio'), NULL);
SELECT pg_temp.igual('outra conta não fica sabendo', pg_temp.aceitar('h-susp', 'intrusa'), 'outra_conta');
SET LOCAL ROLE service_role;
SELECT public.brizu_devolver_ao_ar(pg_temp.id('loja'), 'suspensao');
RESET ROLE;
SELECT pg_temp.igual('suspensão retirada: o mesmo convite aceita', pg_temp.aceitar('h-susp', 'caio'), 'ok');
SELECT pg_temp.igual('Caio entrou', pg_temp.papel('caio'), 'reception');
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('caio');

-- 6c) a tentativa devolvida some do limite, sem mexer nos outros nem passar de zero
SELECT public.rate_limit_check(c, 2, 86400) FROM unnest(ARRAY['prova-a', 'prova-a', 'prova-b', 'prova-c']) AS c;
SET LOCAL ROLE service_role;
SELECT public.brizu_devolver_tentativa(ARRAY['prova-a', 'prova-b']);
SELECT public.brizu_devolver_tentativa(ARRAY['prova-b']);
RESET ROLE;
SELECT pg_temp.igual('tentativa devolvida', (SELECT string_agg(key || '=' || count, ' ' ORDER BY key)
  FROM public.rate_limit_buckets WHERE key LIKE 'prova-_'), 'prova-a=1 prova-b=0 prova-c=1');
SELECT pg_temp.igual('a vez volta a valer', (SELECT allowed::text FROM public.rate_limit_check('prova-a', 2, 86400)), 'true');

-- 7) o convite de quem perdeu o cargo não vale (a administração rebaixada não deixa porta aberta)
UPDATE public.professionals SET user_id = NULL WHERE id = pg_temp.id('ficha_2');
SELECT pg_temp.igual('admin convida o Caio', pg_temp.emitir('admin', pg_temp.email('caio'), 'professional', 'ficha_2', 'h-adm'), 'emitido');
UPDATE public.shop_members SET role = 'reception' WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('admin');
SELECT pg_temp.igual('admin rebaixada', pg_temp.aceitar('h-adm', 'caio'), 'convite_invalido');
SELECT pg_temp.igual('papel global acompanha a troca', pg_temp.globais('admin'), 'reception');
UPDATE public.shop_members SET role = 'admin' WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('admin');
UPDATE public.professionals SET active = false WHERE id = pg_temp.id('ficha_2');
SELECT pg_temp.igual('ficha desativada depois do convite', pg_temp.aceitar('h-adm', 'caio'), 'ficha_indisponivel');
SELECT pg_temp.igual('Caio não entrou', pg_temp.papel('caio'), NULL);

-- 8) ataque: a dona grava direto pela API, até o papel de owner. Nada entra e nada muda
CREATE FUNCTION pg_temp.pela_api(_quem text, _comando text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE _comando;
  GET DIAGNOSTICS v = ROW_COUNT;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v::text;
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN SQLSTATE;
END $f$;
SELECT pg_temp.igual('owner direto para conta alheia', pg_temp.pela_api('dona', format(
  'INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (%L, %L, ''owner'')', pg_temp.id('loja'), pg_temp.id('intrusa'))), '42501');
SELECT pg_temp.igual('owner direto para quem já é da equipe', pg_temp.pela_api('dona', format(
  'UPDATE public.shop_members SET role = ''owner'' WHERE shop_id = %L AND user_id = %L', pg_temp.id('loja'), pg_temp.id('gerente'))), '42501');
SELECT pg_temp.igual('intrusa fora da equipe', pg_temp.papel('intrusa'), NULL);
SELECT pg_temp.igual('intrusa sem papel global', pg_temp.globais('intrusa'), NULL);
SELECT pg_temp.igual('gerente segue gerente depois do ataque', pg_temp.papel('gerente'), 'manager');

-- 9) o papel global sai com o último vínculo que o sustenta, por qualquer caminho, e a conta volta a poder ser excluída
CREATE FUNCTION pg_temp.excluir(_quem text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_pedido uuid;
BEGIN
  -- o pedido que recebeu "vinculo" segue pendente e vale na tentativa seguinte
  SELECT r.id INTO v_pedido FROM public.account_deletion_requests r
   WHERE r.user_id = pg_temp.id(_quem) AND r.status = 'pendente';
  IF v_pedido IS NULL THEN
    INSERT INTO public.account_deletion_requests (user_id, tipo, status) VALUES (pg_temp.id(_quem), 'imediata', 'pendente')
    RETURNING id INTO v_pedido;
  END IF;
  RETURN public.excluir_conta_de_cliente(pg_temp.id(_quem), v_pedido);
END $f$;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja_b'), pg_temp.id('ana'), 'reception');
-- a dona remove pela tela Acessos
SELECT pg_temp.igual('a dona remove a Ana', pg_temp.pela_api('dona', format(
  'DELETE FROM public.shop_members WHERE shop_id = %L AND user_id = %L', pg_temp.id('loja'), pg_temp.id('ana'))), '1');
SELECT pg_temp.igual('Ana ainda é da equipe B', pg_temp.globais('ana'), 'customer,reception');
SELECT pg_temp.igual('com vínculo, a conta não é excluída', pg_temp.excluir('ana'), 'vinculo');
-- a saída pedida pela própria pessoa é gravada pelo servidor
SET LOCAL ROLE service_role;
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja_b') AND user_id = pg_temp.id('ana');
RESET ROLE;
SELECT pg_temp.igual('Ana saiu das duas', pg_temp.globais('ana'), 'customer');
SELECT pg_temp.igual('exclusão da conta de quem saiu da equipe', pg_temp.excluir('ana'), 'excluida');
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('dona');
SELECT pg_temp.igual('a dona do estabelecimento segue dona', (coalesce(pg_temp.globais('dona'), '') LIKE '%owner%')::text, 'true');

-- quem já tinha saído antes desta migração: o papel sobrou sem vínculo, e a limpeza o retira
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('caio'), 'manager'), (pg_temp.id('caio'), 'customer');
SELECT pg_temp.igual('papel que sobrou trava a exclusão', pg_temp.excluir('caio'), 'vinculo');
SELECT private.brizu_retirar_papel_de_equipe(pg_temp.id(q)) FROM unnest(ARRAY['caio', 'gerente']) AS q;
SELECT pg_temp.igual('o papel que sobrou saiu', pg_temp.globais('caio'), 'customer');
SELECT pg_temp.igual('quem está na equipe não perde', pg_temp.globais('gerente'), 'manager');
SELECT pg_temp.igual('exclusão de quem já tinha saído', pg_temp.excluir('caio'), 'excluida');

-- troca de dona e estabelecimento excluído, com e sem a linha de owner em shop_members
INSERT INTO ids (nome) VALUES ('dona_c'), ('dona_d'), ('dona_e'), ('func'), ('loja_c'), ('loja_d'), ('loja_e');
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT i.id, pg_temp.email(i.nome), now() FROM ids i WHERE i.nome IN ('dona_c', 'dona_d', 'dona_e', 'func');
INSERT INTO public.shops (ramos, id, owner_id, name, slug)
SELECT ARRAY['barbearia'], pg_temp.id('loja_' || l), pg_temp.id('dona_' || l), 'Prova ' || l, 'prova-equipe-' || pg_temp.id('loja_' || l)
  FROM unnest(ARRAY['c', 'd', 'e']) AS l;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id('loja_c'), pg_temp.id('dona_c'), 'owner'), (pg_temp.id('loja_c'), pg_temp.id('func'), 'admin')
ON CONFLICT DO NOTHING;
DELETE FROM public.shop_members WHERE user_id IN (pg_temp.id('dona_d'), pg_temp.id('dona_e'));
SELECT pg_temp.igual('dona ' || q || ' tem o papel', (pg_temp.globais('dona_' || q) LIKE '%owner%')::text, 'true')
  FROM unnest(ARRAY['c', 'd', 'e']) AS q;
UPDATE public.shops SET owner_id = pg_temp.id('dona_e') WHERE id = pg_temp.id('loja_d');
SELECT pg_temp.igual('troca de dona, sem linha na equipe', (pg_temp.globais('dona_d') LIKE '%owner%')::text, 'false');
UPDATE public.shops SET owner_id = pg_temp.id('dona_e') WHERE id = pg_temp.id('loja_c');
SELECT pg_temp.igual('troca de dona, com linha na equipe', (pg_temp.globais('dona_c') LIKE '%owner%')::text, 'false');
DELETE FROM public.shops WHERE id = pg_temp.id('loja_e');
SELECT pg_temp.igual('dona de outros dois segue dona', (pg_temp.globais('dona_e') LIKE '%owner%')::text, 'true');
DELETE FROM public.shops WHERE id IN (pg_temp.id('loja_c'), pg_temp.id('loja_d'));
SELECT pg_temp.igual('estabelecimentos excluídos: ' || q, pg_temp.excluir(q), 'excluida')
  FROM unnest(ARRAY['dona_c', 'dona_d', 'dona_e', 'func']) AS q;

-- 10) super_admin nunca é retirado por aqui
SET LOCAL session_replication_role = replica;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('intrusa'), 'super_admin');
SET LOCAL session_replication_role = origin;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja_b'), pg_temp.id('intrusa'), 'admin');
DELETE FROM public.shop_members WHERE user_id = pg_temp.id('intrusa');
SELECT pg_temp.igual('super_admin fica', pg_temp.globais('intrusa'), 'super_admin');

-- 11) nenhuma rotina do convite é da API
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(p.proname, ', ') INTO v
    FROM pg_proc p CROSS JOIN unnest(ARRAY['anon', 'authenticated']) AS r(papel)
   WHERE p.proname IN ('brizu_emitir_convite_de_equipe', 'brizu_aceitar_convite_de_equipe', 'brizu_cancelar_convite_de_equipe',
                       'brizu_concluir_envio_do_convite', 'brizu_travar_convites_da_pessoa',
                       'brizu_pode_convidar', 'brizu_retirar_papel_de_equipe', 'brizu_saida_da_equipe',
                       'brizu_deixou_de_ser_dona')
     AND has_function_privilege(r.papel, p.oid, 'EXECUTE');
  PERFORM pg_temp.igual('rotinas abertas à API', v, NULL);
END $$;

ROLLBACK;
