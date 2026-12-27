-- Troca de telefone da conta leva o número novo às fichas (migração
-- 20261124002420, F23 passo 2, fatia 1):
--   estrutura: gatilho ligado, funções e pendências só do dono, motivo novo na
--     conciliação;
--   pela conexão do Auth (supabase_auth_admin), como o GoTrue faz (/otp grava
--     phone_change e phone_change_sent_at; /verify grava phone,
--     phone_confirmed_at e limpa phone_change no mesmo UPDATE):
--       - sem código (confirmação automática), código para OUTRO número, prova
--         antiga do número novo sem código: nenhuma ficha muda;
--       - com o código enviado ao número novo: todas as fichas da conta mudam,
--         menos a da loja onde o número novo já é de outra ficha sem marca,
--         que fica como estava e vai, com a outra, para a conciliação
--         ('troca_conflito', uma vez só); ficha marcada com o número novo não é
--         conflito; a outra ficha não ganha a conta;
--       - número estrangeiro (com ou sem cara de número do Brasil: o Auth
--         guarda "79991234567" para +7): nenhuma ficha muda, a confirmação passa;
--       - falha numa ficha não derruba a confirmação nem as outras fichas;
--   o MESMO padrão montado por SQL de administrador (fora do Auth): nada muda;
--   pendência: a rotina de cadastro refaz a troca enquanto o número atual for
--     o mesmo e descarta a pendência velha.
-- A espera por ficha travada por OUTRA transação está em
-- tests/sql/troca-de-telefone-concorrencia.sh (duas conexões).
-- Roda como supabase_admin, numa transação que DESFAZ tudo (ROLLBACK). Só em
-- banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
-- o /otp e o /verify da troca, pela conexão do Auth (ou não, com _pelo_auth false)
CREATE FUNCTION pg_temp.troca(_uid uuid, _codigo_para text, _confirma text, _pelo_auth boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _pelo_auth THEN
    SET SESSION AUTHORIZATION supabase_auth_admin;
  END IF;
  IF _codigo_para IS NOT NULL THEN
    UPDATE auth.users SET phone_change = _codigo_para, phone_change_sent_at = now() WHERE id = _uid;
  END IF;
  UPDATE auth.users SET phone = _confirma, phone_change = '', phone_confirmed_at = now() WHERE id = _uid;
  RESET SESSION AUTHORIZATION;
END $f$;

-- 1. estrutura
DO $$
BEGIN
  PERFORM pg_temp.confere(EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'auth.users'::regclass AND t.tgname = 'dz23_identity_verified_zz_fichas'
       AND t.tgenabled <> 'D'
       AND t.tgfoid = 'private.brizu_troca_de_telefone_nas_fichas()'::regprocedure),
    'gatilho dz23_identity_verified_zz_fichas ausente ou desligado');
  PERFORM pg_temp.confere(NOT has_function_privilege(r, f, 'EXECUTE'),
    format('%s executa %s', r, f))
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r,
         unnest(ARRAY['private.brizu_troca_de_telefone_nas_fichas()',
                      'private.brizu_troca_de_telefone_conciliar(uuid, uuid, uuid)',
                      'private.brizu_troca_de_telefone_outra(uuid, uuid, uuid, text)',
                      'private.brizu_troca_de_telefone_aplicar(uuid, text, timestamptz)',
                      'private.brizu_troca_de_telefone_numero_da_conta(uuid)',
                      'private.brizu_troca_de_telefone_numero_cru(uuid)',
                      'private.brizu_troca_de_telefone_prazo(timestamptz)',
                      'private.brizu_troca_de_telefone_pendurar(uuid, text, text)',
                      'private.brizu_troca_de_telefone_reprocessar(integer)',
                      'private.brizu_cadastro_religar_pendentes(integer)']) AS f;
  PERFORM pg_temp.confere(NOT has_table_privilege(r, 'private.brizu_troca_fichas_pendente', 'SELECT'),
    format('%s lê as pendências de troca', r))
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r;
  PERFORM pg_temp.confere(pg_get_constraintdef(c.oid) LIKE '%troca_conflito%',
    'motivo troca_conflito fora da conciliação')
    FROM pg_constraint c
   WHERE c.conrelid = 'public.clientes_telefone_conciliacao'::regclass
     AND c.conname = 'clientes_telefone_conciliacao_motivo_check';
END $$;

-- 2. comportamento
DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_u uuid := gen_random_uuid();   -- a conta que troca
  v_v uuid := gen_random_uuid();   -- troca para número estrangeiro
  v_w uuid := gen_random_uuid();   -- uma ficha falha
  v_z uuid := gen_random_uuid();   -- prova antiga do número novo, sem código
  v_a uuid := gen_random_uuid();   -- SQL de administrador
  v_p uuid := gen_random_uuid();   -- pendência
  v_lojas uuid[] := ARRAY[]::uuid[];
  v_l uuid;
  v_fa uuid; v_fb uuid; v_fc uuid; v_ob uuid; v_oc uuid; v_fv uuid; v_fw1 uuid; v_fw2 uuid;
  v_fz uuid; v_fadm uuid; v_fp uuid;
  i int;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'troca-dona-' || v_dona || '@teste.invalid', now());
  FOR i IN 1..3 LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
    VALUES (ARRAY['barbearia'], v_dona, 'Prova Troca ' || i, 'prova-troca-' || i || '-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
    RETURNING id INTO v_l;
    v_lojas := v_lojas || v_l;
  END LOOP;

  INSERT INTO auth.users (id, email, phone, phone_confirmed_at)
  SELECT u, 'troca-' || u || '@teste.invalid', f, now() - interval '1 day'
    FROM (VALUES (v_u, '5511977771000'), (v_v, '5511977771100'), (v_w, '5511977771200'),
                 (v_z, '5511977771300'), (v_a, '5511977771400'), (v_p, '5511977771500')) AS t(u, f);
  -- a conta U tem uma ficha em cada loja
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FA', '11977771000', v_u) RETURNING id INTO v_fa;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[2], 'FB', '11977771000', v_u) RETURNING id INTO v_fb;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[3], 'FC', '11977771000', v_u) RETURNING id INTO v_fc;
  -- na loja B o número novo já é de outra ficha (sem conta): conflito
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_lojas[2], 'OB', '11977772000') RETURNING id INTO v_ob;
  -- na loja C o número novo é de uma ficha MARCADA para conciliação: não é conflito
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_lojas[3], 'OC', '11977772000') RETURNING id INTO v_oc;
  UPDATE public.clients SET telefone_em_conciliacao = true WHERE id = v_oc;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FV', '11977771100', v_v) RETURNING id INTO v_fv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FW1', '11977771200', v_w) RETURNING id INTO v_fw1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[2], 'FW2', '11977771200', v_w) RETURNING id INTO v_fw2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FZ', '11977771300', v_z) RETURNING id INTO v_fz;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FADM', '11977771400', v_a) RETURNING id INTO v_fadm;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lojas[1], 'FP', '11977771500', v_p) RETURNING id INTO v_fp;

  -- 2a. troca SEM código (confirmação automática): nada muda
  PERFORM pg_temp.troca(v_u, NULL, '5511977773000');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.clients WHERE id IN (v_fa, v_fb, v_fc) AND phone = '11977771000') = 3,
    'troca sem código mudou ficha');
  -- 2b. código enviado para um número e a conta confirmada em OUTRO: nada muda
  PERFORM pg_temp.troca(v_u, '5511977774000', '5511977775000');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.clients WHERE id IN (v_fa, v_fb, v_fc) AND phone = '11977771000') = 3,
    'código para outro número mudou ficha');

  -- 2c. troca COM o código enviado ao número novo
  PERFORM pg_temp.troca(v_u, '5511977772000', '5511977772000');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fa) = '11977772000',
    'ficha da loja A não recebeu o número novo');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fc) = '11977772000'
                          AND NOT (SELECT telefone_em_conciliacao FROM public.clients WHERE id = v_fc),
    'ficha da loja C (número novo só numa ficha marcada) não recebeu o número novo');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fb) = '11977771000',
    'ficha da loja B (conflito) mudou');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.clientes_telefone_conciliacao
      WHERE shop_id = v_lojas[2] AND motivo = 'troca_conflito' AND resolvido_em IS NULL
        AND client_ids = ARRAY[v_fb, v_ob]) = 1,
    'o par da loja B não foi para a conciliação (uma vez, ficha da conta primeiro)');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                 WHERE shop_id IN (v_lojas[1], v_lojas[3]) AND motivo = 'troca_conflito'),
    'conciliação aberta em loja sem conflito');
  PERFORM pg_temp.confere((SELECT auth_user_id FROM public.clients WHERE id = v_ob) IS NULL
                          AND (SELECT auth_user_id FROM public.clients WHERE id = v_oc) IS NULL,
    'a outra ficha do número novo ganhou a conta');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_ob) = '11977772000',
    'a outra ficha do número novo mudou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente WHERE user_id = v_u),
    'troca completa deixou pendência');
  -- de novo o mesmo par: não duplica
  PERFORM private.brizu_troca_de_telefone_conciliar(v_lojas[2], v_fb, v_ob);
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.clientes_telefone_conciliacao
      WHERE shop_id = v_lojas[2] AND motivo = 'troca_conflito') = 1,
    'o mesmo par entrou duas vezes na conciliação');

  -- 2d. número estrangeiro: a confirmação passa, nenhuma ficha muda. "+7 999
  -- 123 4567" no Auth é "79991234567", que tem cara de DDD 79 (achado ALTO do
  -- Codex, rodada 1); "+1 415 555 2671" não tem
  PERFORM pg_temp.troca(v_v, '79991234567', '79991234567');
  PERFORM pg_temp.confere((SELECT phone FROM auth.users WHERE id = v_v) = '79991234567'
                          AND (SELECT phone FROM public.clients WHERE id = v_fv) = '11977771100',
    'número +7 com cara de DDD 79: a confirmação não passou ou a ficha mudou');
  PERFORM pg_temp.troca(v_v, '14155552671', '14155552671');
  PERFORM pg_temp.confere((SELECT phone FROM auth.users WHERE id = v_v) = '14155552671'
                          AND (SELECT phone FROM public.clients WHERE id = v_fv) = '11977771100',
    'número +1: a confirmação não passou ou a ficha mudou');

  -- 2f. a conta já tem prova ANTIGA do número novo (gravada antes) e troca para
  -- ele SEM código: a prova antiga não basta, nenhuma ficha muda
  PERFORM private.brizu_cadastro_registrar_prova(v_z, 'phone', '11977777000');
  PERFORM pg_temp.troca(v_z, NULL, '5511977777000');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fz) = '11977771300',
    'troca sem código mudou ficha só porque havia prova antiga do número novo');
  -- 2g. o mesmo, com código enviado para OUTRO número
  PERFORM private.brizu_cadastro_registrar_prova(v_z, 'phone', '11977778000');
  PERFORM pg_temp.troca(v_z, '5511977779000', '5511977778000');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fz) = '11977771300',
    'código para outro número mudou ficha só porque havia prova antiga do número novo');

  -- 2g2. phone_change com o número novo, mas SEM código enviado
  -- (phone_change_sent_at vazio): nenhuma ficha muda
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_change = '5511977779300', phone_change_sent_at = NULL WHERE id = v_z;
  UPDATE auth.users SET phone = '5511977779300', phone_change = '', phone_confirmed_at = now() WHERE id = v_z;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fz) = '11977771300',
    'troca sem código enviado (phone_change_sent_at vazio) mudou ficha');

  -- 2h. o padrão inteiro da troca com código montado por SQL de administrador
  -- (fora da conexão do Auth): nenhuma ficha muda (achado ALTO do Codex, rodada 1)
  PERFORM pg_temp.troca(v_a, '5511977779400', '5511977779400', false);
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fadm) = '11977771400',
    'SQL de administrador mudou ficha');

  -- 2i. pendência (a ficha travada por outra transação está no .sh): a rotina
  -- refaz enquanto o número atual for o da pendência, e descarta a velha
  PERFORM pg_temp.troca(v_p, '5511977779500', '5511977779500');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977779500',
    'troca da conta P não chegou à ficha');
  UPDATE public.clients SET phone = '11977771500' WHERE id = v_fp;  -- volta o "antes" para o reprocesso
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977779500', 'ficha travada');
  PERFORM private.brizu_cadastro_religar_pendentes();
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977779500'
                          AND NOT EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente WHERE user_id = v_p),
    'a rotina não refez a troca pendente');
  UPDATE public.clients SET phone = '11977771500' WHERE id = v_fp;
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977770000', 'ficha travada');  -- número que a conta não tem
  PERFORM private.brizu_cadastro_religar_pendentes();
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977771500'
                          AND NOT EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente WHERE user_id = v_p),
    'pendência de número que não é o atual da conta mudou ficha ou ficou na fila');
  -- aplicar com um número que não é mais o da conta (uma troca mais nova
  -- venceu entre a leitura da pendência e a trava da ficha): para sem mexer
  -- (achado ALTO do Codex, rodada 2)
  PERFORM pg_temp.confere(
    private.brizu_troca_de_telefone_aplicar(v_p, '11977770000', clock_timestamp() + interval '2 seconds') = 'velha'
    AND (SELECT phone FROM public.clients WHERE id = v_fp) = '11977771500',
    'aplicar com número velho mexeu na ficha ou não devolveu velha');
  -- sem teto de tentativas: uma pendência que já falhou muitas vezes ainda é
  -- refeita quando a ficha solta (achado MÉDIO do Codex, rodada 2)
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977779500', 'ficha travada');
  UPDATE private.brizu_troca_fichas_pendente SET tentativas = 60, tentado_em = now() - interval '1 day'
   WHERE user_id = v_p;
  PERFORM private.brizu_cadastro_religar_pendentes();
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977779500'
                          AND NOT EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente WHERE user_id = v_p),
    'pendência com 60 tentativas não foi refeita');
  UPDATE public.clients SET phone = '11977771500' WHERE id = v_fp;
  -- duas pendências da mesma conta, uma velha (mais antiga) e uma atual: a
  -- rotina apaga SÓ a linha que processou, e a atual ainda é refeita (achado
  -- ALTO do Codex, rodada 3: a pendência nova não pode sumir junto da velha)
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977770000', 'ficha travada');
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977779500', 'ficha travada');
  UPDATE private.brizu_troca_fichas_pendente SET criado_em = now() - interval '1 hour'
   WHERE user_id = v_p AND novo = '11977770000';
  -- uma linha por rodada: a primeira trata só a velha, a segunda a atual
  PERFORM private.brizu_troca_de_telefone_reprocessar(1);
  PERFORM private.brizu_troca_de_telefone_reprocessar(1);
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977779500'
                          AND NOT EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente WHERE user_id = v_p),
    'com uma pendência velha e uma atual, a atual não foi refeita ou sobrou linha');
  UPDATE public.clients SET phone = '11977771500' WHERE id = v_fp;
  -- o mesmo número da conta, mas sem prova verificável agora: a pendência NÃO
  -- é dada por velha nem apagada; fica, com a tentativa contada (achado do
  -- DeepSeek, rodada 3)
  DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = v_p AND canal = 'phone';
  PERFORM private.brizu_troca_de_telefone_pendurar(v_p, '11977779500', 'ficha travada');
  PERFORM private.brizu_cadastro_religar_pendentes();
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fp) = '11977771500'
                          AND (SELECT tentativas FROM private.brizu_troca_fichas_pendente
                                WHERE user_id = v_p AND novo = '11977779500') = 1,
    'pendência do número atual sem prova verificável foi apagada ou mexeu na ficha');
  DELETE FROM private.brizu_troca_fichas_pendente WHERE user_id = v_p;

  -- 2e. uma ficha falha: a confirmação passa e a outra ficha muda
  CREATE FUNCTION public.zz_prova_troca_falha() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    RAISE EXCEPTION 'falha de propósito';
  END $f$;
  EXECUTE format('CREATE TRIGGER zz_prova_troca_falha BEFORE UPDATE ON public.clients FOR EACH ROW
                  WHEN (OLD.id = %L::uuid) EXECUTE FUNCTION public.zz_prova_troca_falha()', v_fw1);
  PERFORM pg_temp.troca(v_w, '5511977776000', '5511977776000');
  PERFORM pg_temp.confere((SELECT phone FROM auth.users WHERE id = v_w) = '5511977776000',
    'falha numa ficha derrubou a confirmação do Auth');
  PERFORM pg_temp.confere((SELECT phone FROM public.clients WHERE id = v_fw1) = '11977771200'
                          AND (SELECT phone FROM public.clients WHERE id = v_fw2) = '11977776000',
    'falha numa ficha impediu a outra ou a ficha com falha mudou');
  -- a ficha que falhou fica pendente para a rotina (achado do DeepSeek r2)
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_troca_fichas_pendente
                                   WHERE user_id = v_w AND novo = '11977776000'),
    'a ficha que falhou não virou pendência');
  DROP TRIGGER zz_prova_troca_falha ON public.clients;
  DROP FUNCTION public.zz_prova_troca_falha();
END $$;

ROLLBACK;
