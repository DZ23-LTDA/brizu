-- Item 1.210 (migração 20261124003470): devolver mensalidade já paga.
--   * só o servidor reserva, e só em nome de quem é da super administração; nenhum papel da API lê, grava ou chama;
--   * uma devolução aberta por pagamento; o mesmo pedido repetido não reserva de novo; com outros dados, falha;
--   * a soma nunca passa do pago; leitura velha da Stripe é recusada; fatura de outro estabelecimento também;
--   * depois de reservado, o servidor só muda o andamento: valor, motivo, escolha e quem pediu não mudam nem somem;
--   * apagar o estabelecimento ou a conta de quem pediu não apaga o registro do dinheiro.
-- Cada pedido roda como a API roda (sessão authenticator), por isso o arquivo vai como supabase_admin
-- (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.pede(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel, 'aal', 'aal2'))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql INTO v_ret;
  EXCEPTION
    WHEN insufficient_privilege THEN v_ret := CASE WHEN SQLERRM = 'DEVOLUCAO_SEM_PERMISSAO' THEN SQLERRM ELSE 'negado' END;
    WHEN OTHERS THEN v_ret := SQLERRM;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE pessoas (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO pessoas (nome) SELECT unnest(ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional',
  'cliente', 'estranho', 'plataforma', 'outra']);
GRANT SELECT ON pessoas TO authenticator, anon, authenticated, service_role;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM pessoas WHERE nome = _nome $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', nome || '-3470@teste.invalid', now(), now(), now()
  FROM pessoas;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
INSERT INTO public.shops (id, owner_id, name, slug, plan, plan_status, claim_status, ramos) VALUES
  ('00000000-0000-4000-8000-000000034701', pg_temp.id('dona'), 'Prova 3470', 'prova-3470', 'pro', 'active', 'claimed', '{barbearia}'),
  ('00000000-0000-4000-8000-000000034702', pg_temp.id('outra'), 'Outra 3470', 'outra-3470', 'pro', 'active', 'claimed', '{barbearia}');
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT '00000000-0000-4000-8000-000000034701', pg_temp.id(m.nome), m.papel::public.member_role
  FROM (VALUES ('socia', 'owner'), ('administracao', 'admin'), ('gerencia', 'manager'), ('recepcao', 'reception'),
               ('profissional', 'professional')) AS m(nome, papel);
INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
VALUES ('00000000-0000-4000-8000-000000034701', 'Cliente', '61900003470', pg_temp.id('cliente'));
INSERT INTO public.stripe_subscriptions (shop_id, user_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
VALUES ('00000000-0000-4000-8000-000000034701', pg_temp.id('dona'), 'sub_3470', 'cus_3470', 'prod', 'price', 'active', 'sandbox');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.chamada(_pedido int, _valor int, _ja int DEFAULT 0, _escolha text DEFAULT 'manter',
  _pagamento text DEFAULT 'pi_1', _loja int DEFAULT 1, _por text DEFAULT 'plataforma', _ambiente text DEFAULT 'sandbox')
RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT format('SELECT public.brizu_reservar_devolucao_do_plano(%L, %L, %L, ''sub_3470'', ''in_1'', %L, ''card'', now(), now() + interval ''30 days'', 9900, %s, %s, ''  engano  '', %L, %L)::text',
    ('00000000-0000-4000-8000-' || lpad(_pedido::text, 12, '0'))::uuid,
    ('00000000-0000-4000-8000-00000003470' || _loja)::uuid, _ambiente, _pagamento, _ja, _valor, _escolha, pg_temp.id(_por))
$f$;
CREATE FUNCTION pg_temp.servidor(_sql text) RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.pede('service_role', NULL, _sql) $f$;
CREATE FUNCTION pg_temp.andamento(_pedido int, _situacao text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('UPDATE public.brizu_devolucoes_do_plano SET situacao = %L, id_na_stripe = %L WHERE id = %L RETURNING situacao',
    _situacao, 're_' || _pedido, '00000000-0000-4000-8000-' || lpad(_pedido::text, 12, '0')))
$f$;

SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_nome text;
BEGIN
  -- 1) todos os papéis, inclusive a super administração pela API: nem chama, nem lê, nem grava
  FOR v_nome IN SELECT nome FROM pessoas LOOP
    PERFORM pg_temp.confere(v_nome || ' reserva', pg_temp.pede('authenticated', pg_temp.id(v_nome), pg_temp.chamada(1, 100)), 'negado');
    PERFORM pg_temp.confere(v_nome || ' lê', pg_temp.pede('authenticated', pg_temp.id(v_nome),
      'SELECT count(*)::text FROM public.brizu_devolucoes_do_plano'), 'negado');
    PERFORM pg_temp.confere(v_nome || ' muda', pg_temp.pede('authenticated', pg_temp.id(v_nome),
      'UPDATE public.brizu_devolucoes_do_plano SET situacao = ''devolvida'' RETURNING id::text'), 'negado');
  END LOOP;
  PERFORM pg_temp.confere('visitante reserva', pg_temp.pede('anon', NULL, pg_temp.chamada(1, 100)), 'negado');
  PERFORM pg_temp.confere('visitante lê', pg_temp.pede('anon', NULL, 'SELECT count(*)::text FROM public.brizu_devolucoes_do_plano'), 'negado');

  -- 2) o servidor só reserva em nome de quem é da super administração
  FOR v_nome IN SELECT nome FROM pessoas WHERE nome <> 'plataforma' LOOP
    PERFORM pg_temp.confere('em nome de ' || v_nome, pg_temp.servidor(pg_temp.chamada(1, 100, _por => v_nome)), 'DEVOLUCAO_SEM_PERMISSAO');
  END LOOP;

  -- 3) valor, estabelecimento e ambiente
  PERFORM pg_temp.confere('acima do pago', pg_temp.servidor(pg_temp.chamada(1, 9901)), 'DEVOLUCAO_ACIMA_DO_SALDO');
  PERFORM pg_temp.confere('zero', pg_temp.servidor(pg_temp.chamada(1, 0)), 'DEVOLUCAO_ACIMA_DO_SALDO');
  PERFORM pg_temp.confere('negativo', pg_temp.servidor(pg_temp.chamada(1, -5)), 'DEVOLUCAO_ACIMA_DO_SALDO');
  PERFORM pg_temp.confere('já devolvido negativo', pg_temp.servidor(pg_temp.chamada(1, 100, -100)), 'DEVOLUCAO_SALDO_MUDOU');
  PERFORM pg_temp.confere('de outro estabelecimento', pg_temp.servidor(pg_temp.chamada(1, 100, _loja => 2)), 'DEVOLUCAO_DE_OUTRO_ESTABELECIMENTO');
  PERFORM pg_temp.confere('de outro ambiente', pg_temp.servidor(pg_temp.chamada(1, 100, _ambiente => 'live')), 'DEVOLUCAO_DE_OUTRO_ESTABELECIMENTO');

  -- 4) dois toques, duas abas, dados trocados
  PERFORM pg_temp.confere('reserva', pg_temp.servidor(pg_temp.chamada(1, 3000)), 'true');
  PERFORM pg_temp.confere('segundo toque', pg_temp.servidor(pg_temp.chamada(1, 3000)), 'false');
  PERFORM pg_temp.confere('mesmo pedido, outro valor', pg_temp.servidor(pg_temp.chamada(1, 4000)), 'DEVOLUCAO_PEDIDO_DIFERENTE');
  PERFORM pg_temp.confere('mesmo pedido, outra escolha', pg_temp.servidor(pg_temp.chamada(1, 3000, 0, 'encerrar')), 'DEVOLUCAO_PEDIDO_DIFERENTE');
  PERFORM pg_temp.confere('outra aba', pg_temp.servidor(pg_temp.chamada(2, 3000)), 'DEVOLUCAO_EM_ANDAMENTO');
  PERFORM pg_temp.confere('processando', pg_temp.andamento(1, 'pendente'), 'pendente');
  PERFORM pg_temp.confere('outra aba, processando', pg_temp.servidor(pg_temp.chamada(2, 3000)), 'DEVOLUCAO_EM_ANDAMENTO');
  PERFORM pg_temp.confere('outro pagamento não espera', pg_temp.servidor(pg_temp.chamada(3, 9900, _pagamento => 'pi_2')), 'true');

  -- 5) terminada: a leitura velha é recusada, e a soma para no pago
  PERFORM pg_temp.confere('devolvida', pg_temp.andamento(1, 'devolvida'), 'devolvida');
  PERFORM pg_temp.confere('leitura velha', pg_temp.servidor(pg_temp.chamada(2, 3000)), 'DEVOLUCAO_SALDO_MUDOU');
  PERFORM pg_temp.confere('passa do resto', pg_temp.servidor(pg_temp.chamada(2, 6901, 3000)), 'DEVOLUCAO_ACIMA_DO_SALDO');
  PERFORM pg_temp.confere('o resto', pg_temp.servidor(pg_temp.chamada(2, 6900, 3000)), 'true');
  PERFORM pg_temp.confere('falhou', pg_temp.andamento(2, 'falhou'), 'falhou');
  PERFORM pg_temp.confere('a que falhou libera outra', pg_temp.servidor(pg_temp.chamada(4, 6900, 3000)), 'true');
  PERFORM pg_temp.confere('um estorno, uma reserva', left(pg_temp.servidor(
    'UPDATE public.brizu_devolucoes_do_plano SET id_na_stripe = ''re_1'' WHERE valor_cents = 9900 RETURNING id::text'), 13), 'duplicate key');

  -- 6) o servidor não muda o que foi pedido, não grava por fora e não apaga
  FOR v_nome IN SELECT unnest(ARRAY['valor_cents = 1', 'motivo = ''outro''', 'escolha = ''encerrar''', 'pedida_por = NULL',
                                    'pagamento = ''pi_9''', 'shop_id = NULL']) LOOP
    PERFORM pg_temp.confere('servidor muda ' || v_nome, pg_temp.servidor(
      'UPDATE public.brizu_devolucoes_do_plano SET ' || v_nome || ' RETURNING id::text'), 'negado');
  END LOOP;
  PERFORM pg_temp.confere('servidor apaga', pg_temp.servidor('DELETE FROM public.brizu_devolucoes_do_plano RETURNING id::text'), 'negado');
  PERFORM pg_temp.confere('servidor grava por fora', pg_temp.servidor(
    'INSERT INTO public.brizu_devolucoes_do_plano (id) VALUES (gen_random_uuid()) RETURNING id::text'), 'negado');
END $$;
RESET SESSION AUTHORIZATION;

SELECT pg_temp.confere('motivo sem espaços nas pontas', string_agg(DISTINCT motivo, '|'), 'engano') FROM public.brizu_devolucoes_do_plano
 WHERE assinatura = 'sub_3470';

-- 7) o registro do dinheiro sobrevive ao estabelecimento e à conta de quem pediu
SET LOCAL session_replication_role = replica;
DELETE FROM public.user_roles WHERE user_id = pg_temp.id('plataforma');
SET LOCAL session_replication_role = origin;
DELETE FROM auth.users WHERE id = pg_temp.id('plataforma');
DELETE FROM public.shops WHERE id = '00000000-0000-4000-8000-000000034701';
SELECT pg_temp.confere('ficam as quatro, sem quem pediu e sem o estabelecimento',
         count(*)::text || ':' || count(shop_id) || ':' || count(pedida_por), '4:0:0')
  FROM public.brizu_devolucoes_do_plano WHERE assinatura = 'sub_3470';

ROLLBACK;
