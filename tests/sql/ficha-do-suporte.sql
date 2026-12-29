-- Item 1.139 (migração 20261124003401): ficha do estabelecimento para o suporte.
--   * sem abertura válida a ficha não abre, nem para super_admin; vencida, de outro estabelecimento, de outra pessoa da equipe ou de quem
--     perdeu o papel também não. A abertura e a auditoria andam juntas: sem uma, não há a outra;
--   * abrir de novo em 30 minutos não cria outro registro;
--   * a ficha traz só os campos combinados: nada de cliente, conversa nem texto de erro (marcador CLIENTE-);
--   * quem é responsável vê a data e o motivo, também em "Baixar meus dados", e nunca quem abriu. O resto da equipe não vê.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
CREATE FUNCTION pg_temp.id(_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-4000-8000-00000341' || lpad(_n::text, 4, '0'))::uuid
$f$;
-- o código do erro que a chamada deu; nulo = passou
CREATE FUNCTION pg_temp.recusa(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.como(_n integer) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_n), 'role', 'authenticated')::text, true)
$f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at, last_sign_in_at) VALUES
  (pg_temp.id(1), 'dona-3401@teste.invalid', now(), now() - interval '2 days'),
  (pg_temp.id(2), 'suporte-3401@teste.invalid', now(), now()),
  (pg_temp.id(3), 'suporte2-3401@teste.invalid', now(), now()),
  (pg_temp.id(4), 'gerente-3401@teste.invalid', now(), now()),
  (pg_temp.id(5), 'dona2-3401@teste.invalid', now(), now()),
  (pg_temp.id(6), 'socia-3401@teste.invalid', now(), now() - interval '3 days');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id(2), 'super_admin'), (pg_temp.id(3), 'super_admin');
INSERT INTO public.shops (ramos, id, owner_id, name, slug) VALUES
  ('{barbearia}', pg_temp.id(10), pg_temp.id(1), 'Prova 3401', 'prova-3401'),
  ('{barbearia}', pg_temp.id(11), pg_temp.id(5), 'Outra 3401', 'outra-3401');
INSERT INTO public.shop_members (shop_id, user_id, role, created_at) VALUES
  (pg_temp.id(10), pg_temp.id(4), 'manager', now() - interval '10 days'), (pg_temp.id(10), pg_temp.id(6), 'owner', now());
INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id(12), pg_temp.id(10), 'P', true);
INSERT INTO public.tenant_payment_accounts (shop_id, stripe_status) VALUES (pg_temp.id(10), 'ACTIVE');
INSERT INTO public.whatsapp_delivery_outbox (shop_id, conversation_id, message_id, phone, body, status, last_error) VALUES
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(21), '5561981110000', 'CLIENTE-CORPO', 'dead', 'CLIENTE-ERRO'),
  (pg_temp.id(10), pg_temp.id(20), pg_temp.id(22), '5561981110000', 'CLIENTE-CORPO', 'retry', 'CLIENTE-ERRO'),
  (pg_temp.id(11), pg_temp.id(20), pg_temp.id(23), '5561981110000', 'CLIENTE-CORPO', 'dead', 'CLIENTE-ERRO');
INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(1), 'Dona 3401') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, prazo_em) VALUES
  (pg_temp.id(5), pg_temp.id(10), 'Prova 3401', now() + interval '3 days');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_abrir constant text := 'SELECT public.brizu_suporte_abrir(%L, %L, %L, NULL, NULL)';
  v_ler constant text := 'SELECT public.brizu_suporte_ficha(%L, %L)';
  v_ficha jsonb;
  v_ate timestamptz;
BEGIN
  -- sem abertura, ninguém lê
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_ler, pg_temp.id(10), pg_temp.id(2))) ~ 'SUPORTE_SEM_ABERTURA', 'sem abertura não abre');
  -- abrir é só de super_admin, com motivo da lista e estabelecimento que existe
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_abrir, pg_temp.id(10), pg_temp.id(1), 'outro')) ~ '^42501', 'quem não é da plataforma não abre');
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_abrir, pg_temp.id(10), pg_temp.id(2), 'curiosidade')) ~ '^22023', 'motivo fora da lista');
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_abrir, pg_temp.id(10), pg_temp.id(2), NULL)) ~ '^22023', 'sem motivo');
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_abrir, pg_temp.id(99), pg_temp.id(2), 'outro')) ~ '^P0002', 'estabelecimento que não existe');

  v_ate := public.brizu_suporte_abrir(pg_temp.id(10), pg_temp.id(2), 'cobranca', '203.0.113.9', 'n');
  PERFORM pg_temp.confere(public.brizu_suporte_abrir(pg_temp.id(10), pg_temp.id(2), 'outro', NULL, NULL) = v_ate, 'recarregar mantém o prazo');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log
    WHERE target_shop_id = pg_temp.id(10) AND action = 'shop.support_open') = 1, 'recarregar não cria outro registro');

  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_aberturas_da_ficha WHERE shop_id = pg_temp.id(10) AND motivo = 'cobranca') = 1, 'nem outra abertura');

  -- a abertura é daquela pessoa e daquele estabelecimento
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_ler, pg_temp.id(11), pg_temp.id(2))) ~ 'SUPORTE_SEM_ABERTURA', 'outro estabelecimento pede motivo de novo');
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_ler, pg_temp.id(10), pg_temp.id(3))) ~ 'SUPORTE_SEM_ABERTURA', 'a abertura de uma pessoa não serve a outra');

  v_ficha := public.brizu_suporte_ficha(pg_temp.id(10), pg_temp.id(2));
  PERFORM pg_temp.confere(v_ficha -> 'falhou' = '[]'::jsonb, 'nenhum bloco falhou: ' || (v_ficha -> 'falhou')::text);
  PERFORM pg_temp.confere(ARRAY(SELECT jsonb_object_keys(v_ficha) ORDER BY 1)
    = ARRAY['atividade', 'cobranca', 'envios', 'estabelecimento', 'falhou', 'lgpd', 'responsavel', 'segundos_restantes', 'uso'], 'só os blocos combinados');
  -- campo novo reprova aqui: a lista é fechada
  PERFORM pg_temp.confere((SELECT string_agg(b.key || '.' || c.campo, ' ' ORDER BY b.key COLLATE "C", c.campo COLLATE "C")
      FROM jsonb_each(v_ficha) AS b, LATERAL jsonb_object_keys(b.value) AS c (campo) WHERE jsonb_typeof(b.value) = 'object')
    = 'atividade.ultimo_acesso atividade.ultimo_agendamento cobranca.acesso cobranca.concessao cobranca.em_teste cobranca.pago_ate'
      || ' cobranca.plano cobranca.recebimentos cobranca.situacao cobranca.teste_ate envios.falhas envios.whatsapp estabelecimento.criado_em'
      || ' estabelecimento.motivo_da_ocultacao estabelecimento.motivo_da_suspensao estabelecimento.nome estabelecimento.oculto_em'
      || ' estabelecimento.suspenso_em lgpd.abertos lgpd.prazo responsavel.email responsavel.nome uso.limite uso.profissionais_ativos',
    'só os campos combinados');
  PERFORM pg_temp.confere((SELECT string_agg(k, ' ' ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_ficha #> '{envios,falhas,0}') AS k)
    = 'canal quantas tipo ultima', 'da falha, só canal, tipo, quantidade e data');
  PERFORM pg_temp.confere((v_ficha ->> 'segundos_restantes')::int = 1800, 'quanto falta, contado pelo banco');
  PERFORM pg_temp.confere(v_ficha -> 'responsavel' = '{"nome": "Dona 3401", "email": "dona-3401@teste.invalid"}'::jsonb, 'quem é responsável');
  PERFORM pg_temp.confere(v_ficha::text !~ 'CLIENTE-|5561981110000', 'nada de cliente nem texto de erro');
  PERFORM pg_temp.confere((v_ficha #>> '{uso,profissionais_ativos}')::int = 1, 'profissionais ativos');
  PERFORM pg_temp.confere(v_ficha #> '{cobranca,recebimentos}' = 'true'::jsonb, 'recebimentos ligados');
  PERFORM pg_temp.confere((v_ficha #>> '{lgpd,abertos}')::int = 1 AND v_ficha #>> '{lgpd,prazo}' IS NOT NULL, 'pedido de LGPD aberto e prazo');
  PERFORM pg_temp.confere((SELECT (f ->> 'quantas')::int FROM jsonb_array_elements(v_ficha #> '{envios,falhas}') AS f
    WHERE f ->> 'canal' = 'whatsapp') = 1, 'conta só o que desistiu, e só deste estabelecimento');
  PERFORM pg_temp.confere((v_ficha #>> '{atividade,ultimo_acesso}')::timestamptz < now() - interval '1 day', 'último acesso é de quem responde, não da equipe');

  -- quem perde o papel com a ficha aberta não lê mais
  UPDATE public.user_roles SET role = 'customer' WHERE user_id = pg_temp.id(2);
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_ler, pg_temp.id(10), pg_temp.id(2))) = '42501 forbidden', 'perdeu o papel, não lê');
  UPDATE public.user_roles SET role = 'super_admin' WHERE user_id = pg_temp.id(2);

  -- vencida, a ficha fecha, e abrir de novo é outro registro
  UPDATE private.brizu_aberturas_da_ficha SET aberta_em = now() - interval '31 minutes', vale_ate = now() - interval '1 minute' WHERE shop_id = pg_temp.id(10);
  PERFORM pg_temp.confere(pg_temp.recusa(format(v_ler, pg_temp.id(10), pg_temp.id(2))) ~ 'SUPORTE_SEM_ABERTURA', 'vencida, não abre');
  PERFORM public.brizu_suporte_abrir(pg_temp.id(10), pg_temp.id(2), 'dados_pessoais', NULL, NULL);
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_aberturas_da_ficha WHERE shop_id = pg_temp.id(10)) = 2, 'depois do prazo, registra de novo');
END $$;

-- a auditoria que falha leva a abertura junto
CREATE FUNCTION pg_temp.quebra() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'auditoria fora'; END $f$;
CREATE TRIGGER quebra_3401 BEFORE INSERT ON public.platform_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
SELECT pg_temp.confere(pg_temp.recusa(format('SELECT public.brizu_suporte_abrir(%L, %L, %L, NULL, NULL)', pg_temp.id(11), pg_temp.id(2), 'outro')) ~ 'auditoria fora',
  'sem auditoria, a abertura falha');
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_aberturas_da_ficha WHERE shop_id = pg_temp.id(11)), 'e não fica registrada');
DROP TRIGGER quebra_3401 ON public.platform_audit_log;

-- quem vê: a responsável. A gerente, a dona de outro estabelecimento e a própria equipe do Brizu, não
SELECT pg_temp.confere((SELECT string_agg(f.loja || ':' || f.motivo, ',' ORDER BY f.aberta_em DESC) FROM public.brizu_fichas_da_conta(pg_temp.id(n)) AS f)
  = 'Prova 3401:Pedido sobre dados pessoais,Prova 3401:Problema de cobrança', 'a responsável e a sócia veem as duas, com o motivo')
  FROM unnest(ARRAY[1, 6]) AS n;
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM generate_series(2, 5) AS n, LATERAL public.brizu_fichas_da_conta(pg_temp.id(n))), 'os outros não veem');
SELECT pg_temp.confere(jsonb_array_length(a -> 'fichas_abertas_pelo_suporte') = 2 AND length(a #>> '{sobre,secoes,fichas_abertas_pelo_suporte}') > 20
    AND a::text !~ (pg_temp.id(2)::text || '|suporte-3401'), 'sai em Baixar meus dados, sem dizer quem abriu')
  FROM (SELECT public.exportar_dados_do_titular(pg_temp.id(1), NULL, NULL) -> 'arquivo' AS a) AS x;

-- nem visitante nem conta nenhuma chama direto pela API, nem lê a tabela
DO $$
DECLARE
  v_papel text; v_pessoa integer; v_chamada text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOR v_pessoa IN 1..6 LOOP
      PERFORM pg_temp.como(v_pessoa);
      EXECUTE format('SET LOCAL ROLE %I', v_papel);
      FOREACH v_chamada IN ARRAY ARRAY['public.brizu_suporte_ficha(%1$L, %2$L)', 'public.brizu_suporte_abrir(%1$L, %2$L, ''outro'', NULL, NULL)',
                                       'public.brizu_fichas_da_conta(%2$L)'] LOOP
        PERFORM pg_temp.confere(pg_temp.recusa(format('SELECT ' || v_chamada, pg_temp.id(10), pg_temp.id(2))) ~ '^42501', v_papel || ' chama ' || v_chamada);
      END LOOP;
      PERFORM pg_temp.confere(pg_temp.recusa('SELECT * FROM private.brizu_aberturas_da_ficha') ~ '^42501', v_papel || ' lê a tabela');
      RESET ROLE;
    END LOOP;
  END LOOP;
END $$;

ROLLBACK;
