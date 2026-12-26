-- Preferências de aviso do cliente por canal e link de saída do e-mail (R62, cliente final, F1 do item 3).
--
-- O lembrete de 24 h e de 2 h só saía por WhatsApp. A F4 passa a entregar também por push e por e-mail;
-- esta F1 é o banco que diz, por ATENDIMENTO, quem recebe o quê e onde a pessoa diz "não quero mais".
--
-- QUEM RECEBE (uma regra só, private.brizu_destinatario): com appointments.agendado_por preenchido
-- (20261124002330), a conta que fez o agendamento, e nunca a ficha; sem ele, a ficha do atendimento (e a
-- conta ligada a ela, se houver). A escolha de canal e o link de saída acompanham o MESMO destinatário:
-- quem recebeu é quem sai. Assim, se A agenda na ficha de B, B não recebe nem vê nada de A.
--
-- Duas tabelas em private (ninguém da API lê nem escreve), cada linha de UMA conta (user_id) OU de UMA
-- ficha (client_id):
--   private.brizu_canais_de_aviso: "sempre" ou "nunca" por canal. Sem linha = "padrão" (WhatsApp ligado;
--     push e e-mail só quando o WhatsApp não puder entregar). A escolha da CONTA fica na linha dela, mesmo
--     sem ficha naquele estabelecimento; a da ficha é de quem não tem conta (vinda do link do e-mail). Se a
--     conta não tiver escolha própria, valem as das fichas dela ("nunca" ganha de "sempre"), para o "sair"
--     feito antes de criar a conta não se perder.
--   private.brizu_links_de_saida: o token do link "não quero mais lembretes por e-mail": um por
--     destinatário e canal, reaproveitado, 244 bits sorteados pelo banco. Só DESLIGA.
-- A chave de entrega do WhatsApp (idempotency_keys por agendamento e tipo) NÃO muda.
--
-- DESTINATÁRIO DO E-MAIL: o e-mail CONFIRMADO da conta; SEM conta nenhuma (agendado_por e a ficha), o que o
-- PRÓPRIO cliente informou (clients.email_informado_pelo_cliente, que a2_brizu_origem_do_email zera na
-- troca do e-mail). E-mail digitado pela equipe nunca recebe. Conta de agendado_por sem e-mail confirmado:
-- não sai e-mail (nunca para o da ficha, que é de outra pessoa). O nome só sai quando é o da conta que
-- recebe (profiles.full_name); nome de ficha pode ter sido digitado pela equipe.
--
-- Funções (SECURITY DEFINER): authenticated lê e grava a PRÓPRIA escolha (brizu_meus_canais_de_aviso,
-- brizu_definir_canal_de_aviso); service_role usa brizu_aviso_do_atendimento, brizu_link_de_saida_do_
-- atendimento e brizu_sair_pelo_link (false para token inexistente; o servidor mostra a mesma resposta).
-- LGPD: as duas tabelas entram em private.lgpd_decisao_por_tabela() como "apagar"; a anonimização da ficha
-- apaga o que é da ficha (gatilho); excluir a conta apaga o que é da conta (cascata); a escolha sai na
-- exportação do titular (canais.escolhas_de_aviso). O token fica de fora da exportação.
-- Desfazer: docs/deploy/rollback/20261124003275-desfaz-canais-de-aviso.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ------------------------------------------------------------ 1. tabelas
CREATE TABLE private.brizu_canais_de_aviso (
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  canal text NOT NULL CHECK (canal IN ('whatsapp', 'push', 'email')),
  modo text NOT NULL CHECK (modo IN ('sempre', 'nunca')),
  atualizado_em timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT brizu_canais_de_aviso_um_titular CHECK (pg_catalog.num_nonnulls(client_id, user_id) = 1)
);
CREATE UNIQUE INDEX brizu_canais_de_aviso_da_ficha_uniq
  ON private.brizu_canais_de_aviso (client_id, canal) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX brizu_canais_de_aviso_da_conta_uniq
  ON private.brizu_canais_de_aviso (user_id, canal) WHERE user_id IS NOT NULL;
COMMENT ON TABLE private.brizu_canais_de_aviso IS
  'Escolha de canal de lembrete (R62, 20261124003275), de uma conta OU de uma ficha. Sem linha = padrão. Só as funções brizu_* leem e gravam.';
REVOKE ALL ON TABLE private.brizu_canais_de_aviso FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.brizu_links_de_saida (
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  canal text NOT NULL CHECK (canal IN ('email')),
  token text NOT NULL CHECK (pg_catalog.char_length(token) >= 32),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.now(),
  UNIQUE (token),
  CONSTRAINT brizu_links_de_saida_um_titular CHECK (pg_catalog.num_nonnulls(client_id, user_id) = 1)
);
CREATE UNIQUE INDEX brizu_links_de_saida_da_ficha_uniq
  ON private.brizu_links_de_saida (client_id, canal) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX brizu_links_de_saida_da_conta_uniq
  ON private.brizu_links_de_saida (user_id, canal) WHERE user_id IS NOT NULL;
COMMENT ON TABLE private.brizu_links_de_saida IS
  'Token do link "não quero mais lembretes por e-mail" (R62, 20261124003275): um por destinatário (conta ou ficha) e canal, reaproveitado. Só desliga.';
REVOKE ALL ON TABLE private.brizu_links_de_saida FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------ 2. a escolha que vale para um destinatário
CREATE FUNCTION private.brizu_modo_do_destinatario(_uid uuid, _client_id uuid, _canal text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_modo text;
BEGIN
  IF _uid IS NULL THEN
    SELECT a.modo INTO v_modo FROM private.brizu_canais_de_aviso AS a
     WHERE a.client_id = _client_id AND a.canal = _canal;
    RETURN COALESCE(v_modo, 'padrao');
  END IF;
  SELECT a.modo INTO v_modo FROM private.brizu_canais_de_aviso AS a
   WHERE a.user_id = _uid AND a.canal = _canal;
  IF v_modo IS NOT NULL THEN
    RETURN v_modo;
  END IF;
  -- sem escolha própria da conta: as das fichas dela ("nunca" ganha de "sempre")
  SELECT CASE
           WHEN pg_catalog.bool_or(a.modo = 'nunca') THEN 'nunca'
           WHEN pg_catalog.bool_or(a.modo = 'sempre') THEN 'sempre'
         END
    INTO v_modo
    FROM private.brizu_canais_de_aviso AS a
    JOIN public.clients AS c ON c.id = a.client_id
   WHERE a.canal = _canal AND (c.auth_user_id = _uid OR c.user_id = _uid) AND c.anonimizada_em IS NULL;
  RETURN COALESCE(v_modo, 'padrao');
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_modo_do_destinatario(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_canais_da_conta(_uid uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'whatsapp', private.brizu_modo_do_destinatario(_uid, NULL, 'whatsapp'),
    'push', private.brizu_modo_do_destinatario(_uid, NULL, 'push'),
    'email', private.brizu_modo_do_destinatario(_uid, NULL, 'email'))
$$;
REVOKE ALL ON FUNCTION private.brizu_canais_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_meus_canais_de_aviso()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_sessao';
  END IF;
  RETURN private.brizu_canais_da_conta(v_uid);
END;
$$;
COMMENT ON FUNCTION public.brizu_meus_canais_de_aviso() IS
  'Escolhas de lembrete da conta logada: {whatsapp, push, email}, cada uma padrao, sempre ou nunca (R62, 20261124003275).';

-- ------------------------------------------------------------ 3. gravação pela conta
CREATE FUNCTION public.brizu_definir_canal_de_aviso(_canal text, _modo text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_sessao';
  END IF;
  IF _canal IS NULL OR _canal NOT IN ('whatsapp', 'push', 'email') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'canal_invalido';
  END IF;
  IF _modo IS NULL OR _modo NOT IN ('padrao', 'sempre', 'nunca') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'modo_invalido';
  END IF;

  -- uma decisão por vez por conta (a saída pelo link usa a mesma trava): senão "padrao" e "sair" se cruzam
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu_canais:' || v_uid::text, 0));
  -- a escolha da conta passa a valer: a das fichas dela para este canal sai, para não ressuscitar depois
  DELETE FROM private.brizu_canais_de_aviso AS a
   USING public.clients AS c
   WHERE c.id = a.client_id AND (c.auth_user_id = v_uid OR c.user_id = v_uid) AND a.canal = _canal;
  IF _modo = 'padrao' THEN
    DELETE FROM private.brizu_canais_de_aviso AS a WHERE a.user_id = v_uid AND a.canal = _canal;
  ELSE
    INSERT INTO private.brizu_canais_de_aviso (user_id, canal, modo, atualizado_em)
    VALUES (v_uid, _canal, _modo, pg_catalog.now())
    ON CONFLICT (user_id, canal) WHERE user_id IS NOT NULL
      DO UPDATE SET modo = EXCLUDED.modo, atualizado_em = EXCLUDED.atualizado_em;
  END IF;
  RETURN private.brizu_canais_da_conta(v_uid);
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_canal_de_aviso(text, text) IS
  'Grava a escolha (padrao, sempre ou nunca) de um canal de lembrete da conta logada e devolve o estado novo (R62, 20261124003275).';

-- ------------------------------------------------------------ 4. o destinatário de um atendimento
CREATE FUNCTION private.brizu_destinatario(_appointment_id uuid)
RETURNS TABLE (usuario_id uuid, ficha_id uuid, email text, nome text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v record;
  v_uid uuid;
  v_ficha uuid;
  v_email text;
  v_nome text;
BEGIN
  SELECT a.agendado_por, c.id AS ficha, c.auth_user_id, c.email, c.email_informado_pelo_cliente
    INTO v
    FROM public.appointments AS a
    JOIN public.clients AS c ON c.id = a.client_id
   WHERE a.id = _appointment_id AND c.anonimizada_em IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v.agendado_por IS NOT NULL THEN
    -- quem agendou logado: a ficha não entra em nada (pode ser de outra pessoa)
    v_uid := v.agendado_por;
  ELSE
    v_uid := v.auth_user_id;
    v_ficha := v.ficha;
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT u.email INTO v_email FROM auth.users AS u
     WHERE u.id = v_uid AND u.email_confirmed_at IS NOT NULL;
    IF v_email IS NOT NULL THEN
      SELECT p.full_name INTO v_nome FROM public.profiles AS p WHERE p.id = v_uid;
    END IF;
  END IF;
  -- o e-mail da ficha só quando NÃO há conta nenhuma: conta sem e-mail confirmado (ex.: só telefone) não é
  -- substituída pelo endereço da ficha
  IF v_email IS NULL AND v_uid IS NULL AND v.email_informado_pelo_cliente THEN
    v_email := v.email;
  END IF;
  v_email := pg_catalog.btrim(v_email);
  IF v_email IS NULL OR pg_catalog.char_length(v_email) > 254
     OR v_email !~ '^[^@[:space:],;<>"()]+@[^@[:space:],;<>"()]+\.[^@[:space:],;<>"()]+$' THEN
    v_email := NULL;
    v_nome := NULL;
  END IF;
  RETURN QUERY SELECT v_uid, v_ficha, v_email, pg_catalog.btrim(v_nome);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_destinatario(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_aviso_do_atendimento(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  d record;
BEGIN
  SELECT * INTO d FROM private.brizu_destinatario(_appointment_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'usuario_id', d.usuario_id,
    'email_destino', d.email,
    'nome', NULLIF(d.nome, ''),
    'modos', pg_catalog.jsonb_build_object(
      'whatsapp', private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'whatsapp'),
      'push', private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'push'),
      'email', private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'email')));
END;
$$;
COMMENT ON FUNCTION public.brizu_aviso_do_atendimento(uuid) IS
  'Para a entrega do lembrete: {usuario_id, email_destino, nome, modos} de quem deve receber o aviso deste atendimento, ou NULL (atendimento ou ficha inexistente, ficha anonimizada). Só service_role (R62, 20261124003275).';

-- ------------------------------------------------------------ 5. link de saída do e-mail
CREATE FUNCTION public.brizu_link_de_saida_do_atendimento(_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  d record;
  v_token text;
  v_novo text := pg_catalog.replace(
    pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, '-', '');
BEGIN
  SELECT * INTO d FROM private.brizu_destinatario(_appointment_id);
  -- sem destinatário de e-mail não há o que desligar
  IF NOT FOUND OR d.email IS NULL THEN
    RETURN NULL;
  END IF;
  IF d.usuario_id IS NOT NULL THEN
    INSERT INTO private.brizu_links_de_saida (user_id, canal, token) VALUES (d.usuario_id, 'email', v_novo)
    ON CONFLICT (user_id, canal) WHERE user_id IS NOT NULL DO NOTHING;
    SELECT l.token INTO v_token FROM private.brizu_links_de_saida AS l
     WHERE l.user_id = d.usuario_id AND l.canal = 'email';
  ELSE
    -- a ficha não pode ser anonimizada entre a leitura e a gravação
    PERFORM 1 FROM public.clients AS c WHERE c.id = d.ficha_id AND c.anonimizada_em IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    INSERT INTO private.brizu_links_de_saida (client_id, canal, token) VALUES (d.ficha_id, 'email', v_novo)
    ON CONFLICT (client_id, canal) WHERE client_id IS NOT NULL DO NOTHING;
    SELECT l.token INTO v_token FROM private.brizu_links_de_saida AS l
     WHERE l.client_id = d.ficha_id AND l.canal = 'email';
  END IF;
  RETURN v_token;
END;
$$;
COMMENT ON FUNCTION public.brizu_link_de_saida_do_atendimento(uuid) IS
  'Token do link "não quero mais lembretes por e-mail" de quem recebe o e-mail deste atendimento (o mesmo a cada vez), ou NULL quando não há destinatário. Só service_role (R62, 20261124003275).';

CREATE FUNCTION public.brizu_sair_pelo_link(_token text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_link record;
BEGIN
  IF _token IS NULL OR pg_catalog.char_length(_token) NOT BETWEEN 32 AND 128 THEN
    RETURN false;
  END IF;
  SELECT l.user_id, l.client_id, l.canal INTO v_link
    FROM private.brizu_links_de_saida AS l
   WHERE l.token = _token;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu_canais:' || conta::text, 0))
     FROM (SELECT COALESCE(v_link.user_id,
                  (SELECT c.auth_user_id FROM public.clients AS c WHERE c.id = v_link.client_id)) AS conta) AS t
    WHERE conta IS NOT NULL;
  IF v_link.user_id IS NOT NULL THEN
    INSERT INTO private.brizu_canais_de_aviso (user_id, canal, modo, atualizado_em)
    VALUES (v_link.user_id, v_link.canal, 'nunca', pg_catalog.now())
    ON CONFLICT (user_id, canal) WHERE user_id IS NOT NULL
      DO UPDATE SET modo = 'nunca', atualizado_em = EXCLUDED.atualizado_em;
    RETURN true;
  END IF;
  PERFORM 1 FROM public.clients AS c
   WHERE c.id = v_link.client_id AND c.anonimizada_em IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_canais_de_aviso (client_id, canal, modo, atualizado_em)
  VALUES (v_link.client_id, v_link.canal, 'nunca', pg_catalog.now())
  ON CONFLICT (client_id, canal) WHERE client_id IS NOT NULL
    DO UPDATE SET modo = 'nunca', atualizado_em = EXCLUDED.atualizado_em;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_sair_pelo_link(text) IS
  'Liga o "nunca" do canal para quem recebeu o link. Idempotente. Devolve false para token inexistente: o servidor mostra a MESMA resposta nos dois casos. Só service_role (R62, 20261124003275).';

-- ------------------------------------------------------------ 6. a anonimização apaga escolha e token
CREATE FUNCTION private.brizu_canais_apagar_na_anonimizacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM private.brizu_canais_de_aviso WHERE client_id = NEW.id;
  DELETE FROM private.brizu_links_de_saida WHERE client_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_canais_apagar_na_anonimizacao() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_canais_apagar_na_anonimizacao
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW
  WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_canais_apagar_na_anonimizacao();

-- ------------------------------------------------------------ 7. quem executa
REVOKE ALL ON FUNCTION public.brizu_meus_canais_de_aviso() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_canais_de_aviso() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_definir_canal_de_aviso(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_canal_de_aviso(text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_aviso_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_do_atendimento(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_link_de_saida_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_link_de_saida_do_atendimento(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_sair_pelo_link(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sair_pelo_link(text) TO service_role;

-- ------------------------------------------------------------ 8. LGPD: a lista e a exportação
-- A lista da anonimização, a partir da definição de 20261124003165 (que já trazia a da 20261124003143
-- mais public.atendidos_da_ficha): ganha as duas linhas "apagar" abaixo.
CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    -- 20261124003165: quem a ficha agenda além do titular (só o apelido)
    ('public.atendidos_da_ficha', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
    ('public.brow_profiles', 'client_id', 'apagar'),
    ('public.client_google_contacts', 'client_id', 'apagar'),
    ('public.client_group_members', 'client_id', 'apagar'),
    ('public.client_photos', 'client_id', 'apagar'),
    ('public.hair_profiles', 'client_id', 'apagar'),
    ('public.lash_profiles', 'client_id', 'apagar'),
    ('public.loyalty_accounts', 'client_id', 'apagar'),
    ('public.loyalty_redemptions', 'client_id', 'apagar'),
    ('public.loyalty_transactions', 'client_id', 'apagar'),
    ('public.nail_profiles', 'client_id', 'apagar'),
    ('public.recommended_returns', 'client_id', 'apagar'),
    ('public.recovery_log', 'client_id', 'apagar'),
    ('public.referrals', 'referrer_client_id', 'apagar'),
    ('public.sofia_actions', 'customer_id', 'apagar'),
    ('public.whatsapp_campaign_recipients', 'client_id', 'apagar'),
    ('public.whatsapp_conversations', 'client_id', 'apagar'),
    ('private.brizu_f23_telefone_antes', 'client_id', 'apagar'),
    ('private.brizu_canais_de_aviso', 'client_id', 'apagar'),
    ('private.brizu_links_de_saida', 'client_id', 'apagar'),
    ('private.brizu_comprovantes_por_email', 'client_id', 'apagar'),
    ('private.brizu_r49_antes', 'client_id', 'apagar'),
    -- registro clínico, técnico ou de consentimento: imutável (guard_immutable),
    -- fica como está, ligado à ficha sem identificação (decisão (b) do
    -- orquestrador, 15/12/2026). Base: LGPD art. 16, I e art. 7, VI (prova em
    -- eventual ação; CDC art. 27, 5 anos) e art. 8, §2 (prova do consentimento).
    -- Textos livres dentro deles podem conter dado identificador e ficam pela
    -- mesma base. Prazo proposto: 5 anos (pendente de aprovação da dona; a F4 o
    -- usa como parâmetro).
    ('public.aesthetic_anamnesis', 'client_id', 'reter'),
    ('public.brow_mappings', 'client_id', 'reter'),
    ('public.brow_service_records', 'client_id', 'reter'),
    ('public.chemical_history', 'client_id', 'reter'),
    ('public.client_consents', 'client_id', 'reter'),
    ('public.color_formulas', 'client_id', 'reter'),
    ('public.lash_mappings', 'client_id', 'reter'),
    ('public.lash_service_records', 'client_id', 'reter'),
    ('public.nail_extension_records', 'client_id', 'reter'),
    ('public.nail_service_records', 'client_id', 'reter'),
    -- não é imutável, mas apagá-lo levaria junto protocol_executions, que é
    ('public.procedure_records', 'client_id', 'reter'),
    -- registro fiscal ou de negócio: mantido sem texto livre e sem identificação
    ('public.appointments', 'client_id', 'manter'),
    ('public.barber_no_show_events', 'client_id', 'manter'),
    ('public.client_packages', 'client_id', 'manter'),
    ('public.comandas', 'client_id', 'manter'),
    ('public.coupon_redemptions', 'client_id', 'manter'),
    ('public.nps_responses', 'client_id', 'manter'),
    ('public.subscriptions', 'client_id', 'manter'),
    -- ficam, sem o vínculo com a ficha
    ('public.clientes_telefone_conciliacao', 'titular_id', 'desligar'),
    ('public.marketplace_leads', 'client_id', 'desligar'),
    ('public.referrals', 'referred_client_id', 'desligar'),
    -- registro sem dado pessoal (carimbos e marcas internas) ou o próprio pedido
    ('private.brizu_ficha_criada', 'client_id', 'ficha'),
    ('private.brizu_fichas_com_pedido_de_exclusao', 'client_id', 'ficha'),
    ('public.lgpd_pedidos_titular', 'client_id', 'ficha');
$$;

-- A exportação do titular, a partir da definição de 20261124003165 (pessoas_atendidas e o "atendido" de
-- cada agendamento ficam): só ganha canais.escolhas_de_aviso.
CREATE OR REPLACE FUNCTION public.exportar_dados_do_titular(
  _user_id uuid,
  _ip text DEFAULT NULL,
  _user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_limite constant integer := 3;
  v_janela constant interval := interval '1 hour';
  v_recentes integer;
  v_mais_antigo timestamptz;
  v_email text;
  v_fichas uuid[];
  v_conta jsonb;
  v_lojas jsonb;
  v_fichas_json jsonb;
  v_agendamentos jsonb;
  v_atendidos jsonb;
  v_consentimentos jsonb;
  v_nps jsonb;
  v_avaliacoes jsonb;
  v_pagamentos jsonb;
  v_pacotes jsonb;
  v_assinaturas jsonb;
  v_fidelidade jsonb;
  v_fila jsonb;
  v_canais jsonb;
  v_equipe jsonb;
  v_exclusao jsonb;
  v_anamnese jsonb;
  v_fichas_tecnicas jsonb;
  v_fotos jsonb;
  v_conversas jsonb;
  v_qtd_mensagens integer;
  v_sofia jsonb;
  v_pedidos_lgpd jsonb;
  -- teto por conversa: as mais recentes; o total vem junto (o resto, peça à loja)
  v_teto_de_mensagens constant integer := 2000;
  v_arquivo jsonb;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'titular_obrigatorio';
  END IF;

  SELECT u.email INTO v_email FROM auth.users AS u WHERE u.id = _user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'titular_inexistente';
  END IF;

  -- limite, sem corrida: dois pedidos da mesma conta esperam um pelo outro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.exportacao_dados:' || _user_id::text, 0));
  SELECT pg_catalog.count(*), pg_catalog.min(l.created_at)
    INTO v_recentes, v_mais_antigo
    FROM public.platform_audit_log AS l
   WHERE l.action = 'lgpd.exportacao_dados'
     AND l.target_user_id = _user_id
     AND l.created_at > pg_catalog.now() - v_janela;
  IF v_recentes >= v_limite THEN
    RETURN pg_catalog.jsonb_build_object(
      'situacao', 'limite',
      'tentar_em_segundos', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (v_mais_antigo + v_janela) - pg_catalog.now())))::integer);
  END IF;

  -- fichas do titular (mesmo predicado de public.eh_cliente_do_usuario)
  SELECT COALESCE(pg_catalog.array_agg(c.id), ARRAY[]::uuid[]) INTO v_fichas
    FROM public.clients AS c
   WHERE c.auth_user_id = _user_id OR c.user_id = _user_id;

  -- conta
  SELECT pg_catalog.jsonb_build_object(
           'email', u.email,
           'email_confirmado_em', u.email_confirmed_at,
           'telefone', u.phone,
           'telefone_confirmado_em', u.phone_confirmed_at,
           'criada_em', u.created_at,
           'ultimo_acesso_em', u.last_sign_in_at,
           'nome', p.full_name,
           'telefone_do_perfil', p.phone,
           'idioma', p.locale,
           'preferencias_de_aviso', p.notification_preferences,
           'tem_foto_de_perfil', (p.avatar_url IS NOT NULL
                                  OR p.foto_cliente_caminho IS NOT NULL
                                  OR p.foto_profissional_caminho IS NOT NULL),
           'papeis_na_plataforma', (SELECT COALESCE(pg_catalog.jsonb_agg(r.role::text ORDER BY r.role::text), '[]'::jsonb)
                                      FROM public.user_roles AS r WHERE r.user_id = _user_id))
    INTO v_conta
    FROM auth.users AS u
    LEFT JOIN public.profiles AS p ON p.id = u.id
   WHERE u.id = _user_id;

  -- lojas onde há ficha, com o contato público (para pedir o que fica de fora)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'endereco', NULLIF(pg_catalog.concat_ws(', ', s.address, s.neighborhood, s.city, s.state), ''),
           'telefone', s.phone,
           'whatsapp', s.whatsapp,
           'email', s.email) ORDER BY s.name), '[]'::jsonb)
    INTO v_lojas
    FROM public.shops AS s
   WHERE s.id IN (SELECT c.shop_id FROM public.clients AS c WHERE c.id = ANY (v_fichas));

  -- fichas
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'ficha_id', c.id,
           'loja', s.name,
           'nome_cadastrado', c.name,
           'telefone_cadastrado', c.phone,
           'email_cadastrado', c.email,
           -- 1904 = ano não informado (convenção da coluna): o titular nunca recebe o ano cru
           'aniversario', CASE WHEN pg_catalog.date_part('year', c.birthday) = 1904
                               THEN pg_catalog.to_char(c.birthday, 'DD/MM') || ' (ano não informado)'
                               ELSE pg_catalog.to_char(c.birthday, 'YYYY-MM-DD') END,
           'cadastrada_em', c.created_at,
           'pontos_de_fidelidade', c.loyalty_points,
           'saldo_de_cashback', c.cashback_balance,
           'pontuacao_de_confiabilidade', c.reliability_score,
           'atendimentos_concluidos', c.total_completed,
           'cancelamentos', c.total_canceled,
           'faltas', c.total_no_shows,
           'profissional_preferido', pp.name,
           'situacao', CASE WHEN c.archived_at IS NULL THEN 'ativa' ELSE 'arquivada' END,
           'arquivada_em', c.archived_at) ORDER BY s.name, c.created_at), '[]'::jsonb)
    INTO v_fichas_json
    FROM public.clients AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    LEFT JOIN public.professionals AS pp ON pp.id = c.preferred_professional_id AND pp.shop_id = c.shop_id
   WHERE c.id = ANY (v_fichas);

  -- agendamentos: os das fichas e os que o titular fez logado (agendado_por);
  -- nenhum dado da ficha sai aqui (a de outra pessoa nunca aparece)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'agendamento_id', a.id,
           'vinculo', CASE WHEN a.client_id = ANY (v_fichas) THEN 'sua_ficha' ELSE 'agendado_por_voce' END,
           'ficha_id', CASE WHEN a.client_id = ANY (v_fichas) THEN a.client_id END,
           'loja', s.name,
           'inicio', a.starts_at,
           'fim', a.ends_at,
           'duracao_minutos', (EXTRACT(EPOCH FROM (a.ends_at - a.starts_at)) / 60)::integer,
           'servico', sv.name,
           'profissional', pr.name,
           -- 20261124003165: de quem era o horário, quando não era de quem agendou; só
           -- nas fichas do titular (na ficha de outra pessoa o nome é dado dela)
           'atendido', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_nome END,
           -- R61, fatia 2: a prova da confirmação de quem agendou, pela mesma regra do nome
           'atendido_confirmacao_em', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_em END,
           'atendido_confirmacao_versao', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_versao END,
           'preco', a.price,
           'situacao', a.status::text,
           'origem', a.source,
           'criado_em', a.created_at,
           'cancelado_em', a.cancelled_at,
           'cancelado_por', CASE WHEN a.cancelled_by IS NULL THEN NULL
                                 WHEN a.cancelled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'remarcado_em', a.rescheduled_at,
           'remarcado_por', CASE WHEN a.rescheduled_by IS NULL THEN NULL
                                 WHEN a.rescheduled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'check_in_em', a.checked_in_at,
           'repeticao_de', a.recurrence_parent_id) ORDER BY a.starts_at), '[]'::jsonb)
    INTO v_agendamentos
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    LEFT JOIN public.services AS sv ON sv.id = a.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = a.professional_id
   WHERE a.client_id = ANY (v_fichas) OR a.agendado_por = _user_id;

  -- 20261124003165: as pessoas que as fichas do titular agendam (só o apelido)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', t.client_id,
           'apelido', t.apelido,
           'criado_em', t.created_at,
           'arquivado_em', t.archived_at) ORDER BY t.created_at), '[]'::jsonb)
    INTO v_atendidos
    FROM public.atendidos_da_ficha AS t
    JOIN public.shops AS s ON s.id = t.shop_id
   WHERE t.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', cc.client_id,
           'tipo', cc.consent_type,
           'documento', cc.document_reference,
           'versao', cc.document_version,
           'situacao', cc.status,
           'aceito_em', cc.accepted_at,
           'revogado_em', cc.revoked_at,
           'expira_em', cc.expires_at,
           'origem', cc.origem,
           'texto_aceito', CASE WHEN cc.status = 'accepted' THEN cc.texto_apresentado END,
           'registrado_em', cc.created_at) ORDER BY cc.created_at, cc.id), '[]'::jsonb)
    INTO v_consentimentos
    FROM public.client_consents AS cc
    JOIN public.shops AS s ON s.id = cc.shop_id
   WHERE cc.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', n.appointment_id,
           'nota', n.score,
           'comentario', n.comment,
           'respondida_em', n.created_at) ORDER BY n.created_at), '[]'::jsonb)
    INTO v_nps
    FROM public.nps_responses AS n
    JOIN public.shops AS s ON s.id = n.shop_id
   WHERE n.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'nome_exibido', r.author_name,
           'nota', r.rating,
           'comentario', r.comment,
           'escrita_em', r.created_at,
           'atualizada_em', r.updated_at,
           'resposta_publica_da_loja', r.owner_reply,
           'loja_respondeu_em', r.owner_replied_at,
           'sua_resposta', r.customer_reply,
           'voce_respondeu_em', r.customer_replied_at) ORDER BY r.created_at), '[]'::jsonb)
    INTO v_avaliacoes
    FROM public.shop_reviews AS r
    JOIN public.shops AS s ON s.id = r.shop_id
   WHERE r.user_id = _user_id;

  -- pagamentos: só valores e datas; nenhum id, URL ou código do provedor
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', cp.appointment_id,
           'servico', cp.service_name,
           'valor_centavos', cp.amount_cents,
           'sinal_centavos', cp.deposit_amount_cents,
           'estornado_centavos', cp.refunded_cents,
           'moeda', cp.currency,
           'forma', cp.method,
           'situacao', cp.status,
           'criado_em', cp.created_at,
           'pago_em', cp.paid_at) ORDER BY cp.created_at), '[]'::jsonb)
    INTO v_pagamentos
    FROM public.customer_payments AS cp
    JOIN public.shops AS s ON s.id = cp.shop_id
   WHERE cp.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'pacote', sp.name,
           'sessoes_total', k.total_sessions,
           'sessoes_usadas', k.sessions_used,
           'valor_pago_centavos', k.price_paid_cents,
           'comprado_em', k.purchased_at,
           'expira_em', k.expires_at,
           'situacao', k.status) ORDER BY k.purchased_at), '[]'::jsonb)
    INTO v_pacotes
    FROM public.client_packages AS k
    JOIN public.shops AS s ON s.id = k.shop_id
    LEFT JOIN public.service_packages AS sp ON sp.id = k.package_id
   WHERE k.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'plano', sb.plan_name,
           'valor_centavos', sb.price_cents,
           'ciclo', sb.cycle,
           'situacao', sb.status,
           'beneficios', sb.benefits_snapshot,
           'iniciada_em', sb.started_at,
           'proxima_cobranca_em', sb.next_billing_at,
           'cancelada_em', sb.canceled_at) ORDER BY sb.started_at), '[]'::jsonb)
    INTO v_assinaturas
    FROM public.subscriptions AS sb
    JOIN public.shops AS s ON s.id = sb.shop_id
   WHERE sb.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'tipo', lt.kind,
           'pontos', lt.points_delta,
           'cashback_centavos', lt.cashback_delta_cents,
           'agendamento_id', lt.appointment_id,
           'em', lt.created_at) ORDER BY lt.created_at), '[]'::jsonb)
    INTO v_fidelidade
    FROM public.loyalty_transactions AS lt
    JOIN public.shops AS s ON s.id = lt.shop_id
   WHERE lt.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'servico', sv.name,
           'profissional', pr.name,
           'janela_inicio', w.window_start,
           'janela_fim', w.window_end,
           'situacao', w.status,
           'oferecido_em', w.offered_at,
           'entrou_em', w.created_at) ORDER BY w.created_at), '[]'::jsonb)
    INTO v_fila
    FROM public.barber_waiting_list AS w
    JOIN public.shops AS s ON s.id = w.shop_id
    LEFT JOIN public.services AS sv ON sv.id = w.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = w.professional_id
   WHERE w.client_id = ANY (v_fichas);

  -- canais: nenhum endpoint, chave ou token (são credenciais de entrega)
  SELECT pg_catalog.jsonb_build_object(
           'navegadores_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'navegador', ps.user_agent,
                      'loja', s.name,
                      'cadastrado_em', ps.created_at,
                      'visto_por_ultimo_em', ps.last_seen_at) ORDER BY ps.created_at), '[]'::jsonb)
               FROM public.push_subscriptions AS ps
               LEFT JOIN public.shops AS s ON s.id = ps.shop_id
              WHERE ps.user_id = _user_id),
           'aparelhos_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'plataforma', d.platform,
                      'ativo', d.is_active,
                      'cadastrado_em', d.created_at,
                      'atualizado_em', d.updated_at) ORDER BY d.created_at), '[]'::jsonb)
               FROM public.device_tokens AS d
              WHERE d.user_id = _user_id),
           'chaves_de_acesso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'aparelho', k.device_name,
                      'criada_em', k.created_at,
                      'usada_por_ultimo_em', k.last_used_at) ORDER BY k.created_at), '[]'::jsonb)
               FROM public.user_passkeys AS k
              WHERE k.user_id = _user_id),
           'escolhas_de_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'canal', a.canal,
                      'escolha', a.modo,
                      'atualizada_em', a.atualizado_em) ORDER BY s.name, a.canal), '[]'::jsonb)
               FROM private.brizu_canais_de_aviso AS a
               LEFT JOIN public.clients AS c ON c.id = a.client_id
               LEFT JOIN public.shops AS s ON s.id = c.shop_id
              WHERE a.user_id = _user_id OR a.client_id = ANY (v_fichas)))
    INTO v_canais;

  -- equipe: só o vínculo do titular; nenhum dado de clientes da loja
  SELECT pg_catalog.jsonb_build_object(
           'vinculos', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'papel', m.role::text,
                      'desde', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
               FROM public.shop_members AS m
               JOIN public.shops AS s ON s.id = m.shop_id
              WHERE m.user_id = _user_id),
           'cadastros_de_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'nome', pr.name,
                      'especialidade', pr.specialty,
                      'comissao_percentual', pr.commission_pct,
                      'ativo', pr.active,
                      'cadastrado_em', pr.created_at) ORDER BY pr.created_at), '[]'::jsonb)
               FROM public.professionals AS pr
               JOIN public.shops AS s ON s.id = pr.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'criada_em', s.created_at) ORDER BY s.created_at), '[]'::jsonb)
               FROM public.shops AS s
              WHERE s.owner_id = _user_id))
    INTO v_equipe;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tipo', x.tipo,
           'situacao', x.status,
           'motivo', x.motivo,
           'pedido_em', x.requested_at,
           'concluido_em', x.completed_at,
           'desistencia', x.desistencia) ORDER BY x.requested_at), '[]'::jsonb)
    INTO v_exclusao
    FROM public.account_deletion_requests AS x
   WHERE x.user_id = _user_id;


  -- ===== formato 2: dado sensível, fotos, conversas e análises =====
  -- Em todas: a ficha é do titular E a loja da linha é a loja da ficha.

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', x.client_id,
           'respostas', x.answers,
           'preenchida_em', x.performed_at,
           'registrada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
    INTO v_anamnese
    FROM public.aesthetic_anamnesis AS x
    JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
    JOIN public.shops AS s ON s.id = x.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT pg_catalog.jsonb_build_object(
    'cabelo', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.hair_type, 'textura', x.texture, 'porosidade', x.porosity,
               'densidade', x.density, 'couro_cabeludo', x.scalp_condition,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.hair_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.lash_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.brow_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.nail_condition, 'formato', x.shape,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'detalhes', x.metadata, 'manutencao_em', x.maintenance_due_at,
               'observacoes', x.notes, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'alongamentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.extension_type, 'detalhes', x.metadata,
               'aplicado_em', x.applied_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_extension_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'historico_quimico', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'categoria', x.category, 'produto', x.product_name, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.chemical_history AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'formulas_de_cor', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'nome', x.name, 'componentes', x.components, 'versao', x.version,
               'observacoes', x.notes, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.color_formulas AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'procedimentos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'profissional', pr.name, 'sessao', x.session_number,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.procedure_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_fichas_tecnicas;

  -- fotos: o caminho só vai em "arquivo_interno" (a server fn troca por link
  -- assinado e o apaga) e só quando o arquivo está no bucket before-after
  -- na pasta <loja da foto>/<ficha da foto>/
  SELECT COALESCE(pg_catalog.jsonb_agg(f.foto ORDER BY f.em), '[]'::jsonb)
    INTO v_fotos
    FROM (
      SELECT x.created_at AS em, pg_catalog.jsonb_build_object(
               'origem', 'ficha',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'tipo', x.kind, 'legenda', x.caption,
               'tirada_em', x.taken_at, 'registrada_em', x.created_at,
               'arquivo', 'A loja registrou esta foto fora do Brizu: peça o arquivo à loja.') AS foto
        FROM public.client_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
      UNION ALL
      SELECT x.created_at, pg_catalog.jsonb_build_object(
               'origem', 'antes_e_depois',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'fase', x.phase, 'tipo_de_arquivo', x.mime_type, 'tamanho_bytes', x.size_bytes,
               'registrada_em', x.created_at,
               'arquivo_interno', CASE
                 WHEN x.storage_path IS NOT NULL
                  AND pg_catalog.split_part(x.storage_path, '/', 1) = x.shop_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 2) = x.client_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 3) <> ''
                  AND pg_catalog.strpos(x.storage_path, '..') = 0
                  AND pg_catalog.strpos(x.storage_path, '//') = 0
                  AND x.storage_path ~ '^[A-Za-z0-9._/-]+$'
                 THEN pg_catalog.jsonb_build_object('bucket', 'before-after', 'caminho', x.storage_path)
               END)
        FROM public.before_after_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
    ) AS f;

  -- conversas do WhatsApp: texto dos dois lados e a análise automática
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', w.client_id,
           'telefone', w.phone,
           'nome_do_contato', w.contact_name,
           'situacao', w.status,
           'iniciada_em', w.created_at,
           'ultima_mensagem_em', w.last_message_at,
           'encerrada_em', w.closed_at,
           'analise_automatica', pg_catalog.jsonb_build_object(
             'pontuacao', w.ai_score,
             'temperatura', w.ai_temperature,
             'faixa', w.ai_tier,
             'resumo', w.ai_memory_summary,
             'analisada_em', w.ai_last_analyzed_at),
           'mensagens_no_total', (
             SELECT pg_catalog.count(*) FROM public.whatsapp_messages AS m
              WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id),
           'mensagens', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'em', u.created_at,
                      'de', CASE u.direction WHEN 'inbound' THEN 'voce' ELSE 'loja' END,
                      'texto', u.body,
                      'tipo_de_midia', u.media_type,
                      'situacao', u.status,
                      'entregue_em', u.delivered_at,
                      'lida_em', u.read_at) ORDER BY u.created_at, u.id), '[]'::jsonb)
               FROM (SELECT m.* FROM public.whatsapp_messages AS m
                      WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id
                      ORDER BY m.created_at DESC, m.id DESC
                      LIMIT v_teto_de_mensagens) AS u))
           ORDER BY w.created_at), '[]'::jsonb)
    INTO v_conversas
    FROM public.whatsapp_conversations AS w
    JOIN public.clients AS c ON c.id = w.client_id AND c.shop_id = w.shop_id
    JOIN public.shops AS s ON s.id = w.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.sum(pg_catalog.jsonb_array_length(e->'mensagens')), 0)::integer
    INTO v_qtd_mensagens
    FROM pg_catalog.jsonb_array_elements(v_conversas) AS e;

  -- análises da Sofia (customer_id é o id da ficha, sem chave estrangeira)
  SELECT pg_catalog.jsonb_build_object(
    'perfis', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo_de_cliente', x.customer_type, 'perfil_de_compra', x.sales_profile,
               'perfil_de_recomendacao', x.recommendation_profile,
               'participa_da_fidelidade', x.loyalty_member, 'candidato_a_vip', x.vip_candidate,
               'vip', x.vip, 'primeira_visita', x.first_visit, 'cliente_que_volta', x.returning_customer,
               'frequencia_de_agendamentos', x.appointment_frequency,
               'media_de_dias_entre_visitas', x.average_days_between_visits,
               'servico_preferido', sv.name, 'profissional_preferido', pr.name,
               'faixa_de_valor_estimada', x.estimated_ltv_band, 'confianca', x.confidence,
               'calculado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_customer_profiles AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.preferred_service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.preferred_professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'saude_do_relacionamento', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'pontuacao', x.relationship_score, 'faixa', x.relationship_band,
               'forca_da_fidelidade', x.loyalty_strength, 'engajamento', x.engagement_level,
               'recorrencia', x.recurrence_level, 'risco_de_inatividade', x.inactivity_risk,
               'risco_de_nao_voltar', x.churn_risk, 'prioridade_de_retorno', x.recovery_priority,
               'recomendacao', x.recommendation, 'confianca', x.confidence,
               'calculada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_relationship_health AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'previsoes_de_retorno', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'data_prevista', x.predicted_return_date,
               'janela_inicio', x.return_window_start, 'janela_fim', x.return_window_end,
               'confianca', x.prediction_confidence, 'padrao', x.recurrence_pattern,
               'urgencia', x.urgency, 'atrasado', x.overdue, 'recomendacao', x.recommendation,
               'calculada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_return_predictions AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'oportunidades', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo', x.opportunity_type, 'prioridade', x.priority, 'pontuacao', x.score,
               'faixa', x.band, 'confianca', x.confidence, 'motivo', x.reason_code,
               'situacao', x.status, 'criada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_opportunities AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'recomendacoes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'acao', x.action_type, 'prioridade', x.priority, 'confianca', x.confidence,
               'pontuacao_do_relacionamento', x.relationship_score, 'risco_de_nao_voltar', x.churn_risk,
               'urgencia', x.urgency, 'motivo', x.recommendation_reason, 'quando', x.suggested_timing,
               'precisa_de_pessoa', x.requires_human, 'situacao', x.status,
               'expira_em', x.expires_at, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_action_recommendations AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'retornos_recomendados', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.recommended_returns AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_sofia;

  -- pedidos do titular às lojas (20261124002610): situação, prazo e resposta
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', p.loja_nome,
           'tipo', p.tipo,
           'situacao', p.status,
           'pedido_em', p.criado_em,
           'prazo_em', p.prazo_em,
           'respondido_em', p.respondido_em,
           'motivo_da_recusa', p.motivo_recusa) ORDER BY p.criado_em), '[]'::jsonb)
    INTO v_pedidos_lgpd
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.user_id = _user_id;

  v_arquivo := pg_catalog.jsonb_build_object(
    'sobre', pg_catalog.jsonb_build_object(
      'formato', 'brizu-dados-do-titular',
      'versao', 2,
      'gerado_em', pg_catalog.now(),
      'o_que_e', 'Cópia dos dados pessoais que o Brizu guarda sobre a sua conta (LGPD, art. 18). Datas em UTC (ISO 8601). Valores "_centavos" estão em centavos de real.',
      'aviso_dado_sensivel', 'As seções "anamnese", "fichas_tecnicas" e "fotos" podem ter dados de saúde e imagens suas. Guarde este arquivo com cuidado e não o envie a quem você não confia.',
      'secoes', pg_catalog.jsonb_build_object(
        'conta', 'Sua conta no Brizu: e-mail, telefone, datas de acesso, nome, idioma e preferências de aviso.',
        'fichas', 'Seu cadastro em cada loja (ficha), como a loja o mantém. Uma ficha por loja.',
        'agendamentos', 'Agendamentos das suas fichas e os que você fez logado. "agendado_por_voce" = você marcou na ficha de outra pessoa: só os fatos do horário aparecem, nada da ficha dela. "atendido" = o nome de quem foi atendido, quando o horário de uma ficha sua foi marcado para outra pessoa; "atendido_confirmacao_em" e "atendido_confirmacao_versao" = quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto.',
        'pessoas_atendidas', 'Outras pessoas que você agenda pelas suas fichas: só o nome ou apelido que você ou a loja informou.',
        'consentimentos', 'Autorizações e recusas registradas (tipo, documento, versão e datas), de onde veio cada decisão (origem: app, link, equipe ou whatsapp; vazio nos registros mais antigos) e, no aceite feito por você, o texto exato que você viu (texto_aceito).',
        'avaliacoes_nps', 'Suas notas e comentários nas pesquisas de satisfação.',
        'avaliacoes_das_lojas', 'Avaliações públicas que você escreveu.',
        'pagamentos', 'Pagamentos ligados às suas fichas: valores, forma, situação e datas.',
        'pacotes', 'Pacotes de sessões comprados.',
        'assinaturas', 'Planos de assinatura com as lojas.',
        'fidelidade', 'Movimentos de pontos e cashback.',
        'fila_de_espera', 'Pedidos de encaixe na fila de espera.',
        'canais', 'Onde você recebe avisos, o que você escolheu receber (lembretes por WhatsApp, aviso no navegador e e-mail) e suas chaves de acesso (sem credenciais).',
        'equipe', 'Seus vínculos como dona ou equipe de uma loja (sem dados de clientes da loja).',
        'pedidos_de_exclusao', 'Pedidos de exclusão da conta.',
        'anamnese', 'Respostas da sua ficha de saúde e estética, como cada loja registrou.',
        'fichas_tecnicas', 'Perfis, mapeamentos e atendimentos de cabelo, cílios, sobrancelha e unhas, alongamentos, histórico químico, fórmulas de cor e registros de procedimento, com as observações da loja sobre cada um.',
        'fotos', 'Fotos registradas pelas lojas. As de antes e depois guardadas no Brizu vêm com um link para baixar o arquivo, que vale por 24 horas a partir de "gerado_em"; depois disso, gere um arquivo novo.',
        'conversas_whatsapp', 'Suas conversas de WhatsApp com cada loja, com o texto das mensagens dos dois lados ("de": "voce" ou "loja"). Cada conversa traz as 2.000 mensagens mais recentes e o total ("mensagens_no_total"); para as mais antigas, peça à loja. As respostas automáticas da assistente Sofia aparecem como mensagens da loja. "analise_automatica" é a avaliação que o sistema faz da conversa para a loja.',
        'analises_da_sofia', 'O que a assistente Sofia calculou sobre você para a loja: perfil, saúde do relacionamento, previsões de retorno, oportunidades, recomendações e retornos recomendados.',
        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'),
      'pontuacao_de_confiabilidade', 'Número calculado automaticamente a partir de comparecimentos, cancelamentos e faltas na loja. Pode influenciar regras de agendamento da loja (por exemplo, exigir sinal). Você pode pedir revisão à loja (LGPD, art. 20).',
      'analises_automaticas', 'A "analise_automatica" das conversas e as "analises_da_sofia" são calculadas por sistema, a partir dos seus agendamentos e conversas, para ajudar a loja a lembrar você de voltar e a priorizar o atendimento. Não decidem sozinhas se você pode agendar. Você pode pedir à loja que explique ou revise qualquer uma (LGPD, art. 20).',
      'nao_incluido', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('categoria', 'Notas internas da loja',
          'motivo', 'Anotações que a equipe faz para uso interno (na ficha, no agendamento, no consentimento, na fila de espera e na fidelidade), os motivos de cancelamento escritos pela loja e as etiquetas, o responsável, a prioridade e o setor das conversas.'),
        pg_catalog.jsonb_build_object('categoria', 'Dados de outras pessoas',
          'motivo', 'Fichas de terceiros, inclusive a de quem você agendou (de quem você agenda pela sua ficha sai só o nome ou apelido informado, em pessoas_atendidas), e quem da equipe fez cada registro.'),
        pg_catalog.jsonb_build_object('categoria', 'Credenciais e identificadores técnicos',
          'motivo', 'Chaves de aviso (push), tokens de aparelho, links de saída dos e-mails, chaves de acesso, códigos de check-in e identificadores do provedor de pagamento e do WhatsApp: são segredos de entrega e cobrança, não dados sobre você.'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos de mídia das conversas',
          'motivo', 'Fotos, áudios e documentos trocados no WhatsApp. O arquivo recebido fica com o WhatsApp, cifrado e por pouco tempo; o enviado pela loja fica guardado por tempo limitado (de 14 a 90 dias, conforme o tipo). O tipo de cada mídia aparece na mensagem.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos das fotos que não estão no Brizu',
          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Ações operacionais da assistente',
          'motivo', 'Tarefas que a Sofia executa no painel da loja (por exemplo, rascunhos e lembretes da equipe). O que ela calcula sobre você está em "analises_da_sofia" e o que ela respondeu está em "conversas_whatsapp".')),
      'lojas', v_lojas),
    'conta', v_conta,
    'fichas', v_fichas_json,
    'agendamentos', v_agendamentos,
    'pessoas_atendidas', v_atendidos,
    'consentimentos', v_consentimentos,
    'avaliacoes_nps', v_nps,
    'avaliacoes_das_lojas', v_avaliacoes,
    'pagamentos', v_pagamentos,
    'pacotes', v_pacotes,
    'assinaturas', v_assinaturas,
    'fidelidade', v_fidelidade,
    'fila_de_espera', v_fila,
    'canais', v_canais,
    'equipe', v_equipe,
    'pedidos_de_exclusao', v_exclusao,
    'anamnese', v_anamnese,
    'fichas_tecnicas', v_fichas_tecnicas,
    'fotos', v_fotos,
    'conversas_whatsapp', v_conversas,
    'analises_da_sofia', v_sofia,
    'pedidos_lgpd', v_pedidos_lgpd);

  -- registro do pedido: tamanho e contagens, nunca o conteúdo
  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, metadata, ip_address, user_agent)
  VALUES (
    'lgpd.exportacao_dados', _user_id, v_email, _user_id,
    pg_catalog.jsonb_build_object(
      'versao', 2,
      'bytes', pg_catalog.octet_length(v_arquivo::text),
      'contagens', pg_catalog.jsonb_build_object(
        'fichas', pg_catalog.jsonb_array_length(v_fichas_json),
        'agendamentos', pg_catalog.jsonb_array_length(v_agendamentos),
        'pessoas_atendidas', pg_catalog.jsonb_array_length(v_atendidos),
        'consentimentos', pg_catalog.jsonb_array_length(v_consentimentos),
        'avaliacoes_nps', pg_catalog.jsonb_array_length(v_nps),
        'avaliacoes_das_lojas', pg_catalog.jsonb_array_length(v_avaliacoes),
        'pagamentos', pg_catalog.jsonb_array_length(v_pagamentos),
        'pacotes', pg_catalog.jsonb_array_length(v_pacotes),
        'assinaturas', pg_catalog.jsonb_array_length(v_assinaturas),
        'fidelidade', pg_catalog.jsonb_array_length(v_fidelidade),
        'fila_de_espera', pg_catalog.jsonb_array_length(v_fila),
        'anamnese', pg_catalog.jsonb_array_length(v_anamnese),
        'fotos', pg_catalog.jsonb_array_length(v_fotos),
        'conversas_whatsapp', pg_catalog.jsonb_array_length(v_conversas),
        'mensagens_whatsapp', v_qtd_mensagens,
        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),
    pg_catalog.left(_ip, 64),
    pg_catalog.left(_user_agent, 512));

  RETURN pg_catalog.jsonb_build_object('situacao', 'ok', 'arquivo', v_arquivo);
END;
$$;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_meus_canais_de_aviso()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_definir_canal_de_aviso(text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_aviso_do_atendimento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_link_de_saida_do_atendimento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_sair_pelo_link(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_sair_pelo_link(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_meus_canais_de_aviso()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_definir_canal_de_aviso(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_aviso_do_atendimento(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_link_de_saida_do_atendimento(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_sair_pelo_link(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas nas funções de aviso do cliente';
  END IF;
  IF has_table_privilege('authenticated', 'private.brizu_canais_de_aviso', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_canais_de_aviso', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_links_de_saida', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_links_de_saida', 'SELECT') THEN
    RAISE EXCEPTION 'tabela de aviso aberta';
  END IF;
END $$;

-- a rota nova /lembretes (saída do e-mail) é de primeiro nível: o link "lembretes" fica reservado
-- (mesma lista de src/lib/loja/slugs-reservados.ts; tests/unit/link-curto.test.ts confere)
LOCK TABLE public.shops, public.pre_registered_businesses IN SHARE ROW EXCLUSIVE MODE;
DO $livre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shops WHERE lower(btrim(slug)) = 'lembretes')
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses WHERE lower(btrim(slug)) = 'lembretes') THEN
    RAISE EXCEPTION 'brizu_canais_de_aviso: há empresa ou pré-cadastro com o link "lembretes"; renomeie antes desta migração';
  END IF;
END $livre$;

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_slug_nao_reservado;
ALTER TABLE public.shops ADD CONSTRAINT shops_slug_nao_reservado CHECK (
  slug IS NULL OR NOT (lower(btrim(slug)) = ANY (ARRAY[
    'admin',
    'agendar',
    'agendamento',
    'ajuda',
    'api',
    'app',
    'ativar',
    'auth',
    'b',
    'barbearia',
    'blog',
    'buscar',
    'checkin',
    'checkout',
    'comecar',
    'configurar',
    'conta',
    'contato',
    'escolher-contexto',
    'esteticas',
    'excluir-conta',
    'faq',
    'funcionalidades',
    'horario',
    'index',
    'lembretes',
    'lgpd',
    'login',
    'planos',
    'platform',
    'politica',
    'privacidade',
    'professional',
    'reivindicar',
    'remover',
    'reset-password',
    'saloes',
    'sem-acesso',
    'sitemap',
    'sobre',
    'sou-cliente',
    'termos',
    'webhook',
    'assets',
    'brand',
    'defaults',
    'favicon',
    'fonts',
    'google015c84f9acd7245e',
    'images',
    'llms',
    'llms-full',
    'manifest',
    'manifest-admin',
    'manifest-app',
    'manifest-site',
    'marketing',
    'navigation-handler',
    'push-handler',
    'robots',
    'screenshots',
    'sw',
    'template-marketplace-import',
    'textures',
    'well-known',
    'brizu',
    'cadastro',
    'cliente',
    'dz23',
    'empresa',
    'entrar',
    'painel',
    'sofia',
    'status',
    'suporte',
    'www'
  ]::text[]))
) NOT VALID;
ALTER TABLE public.shops VALIDATE CONSTRAINT shops_slug_nao_reservado;

DO $slug$
DECLARE
  v_regra text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT v_regra
    FROM pg_constraint
   WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_slug_nao_reservado';
  ALTER TABLE public.pre_registered_businesses
    DROP CONSTRAINT IF EXISTS pre_registered_slug_nao_reservado;
  EXECUTE format(
    'ALTER TABLE public.pre_registered_businesses ADD CONSTRAINT pre_registered_slug_nao_reservado %s NOT VALID',
    regexp_replace(v_regra, ' NOT VALID$', '')
  );
END $slug$;

NOTIFY pgrst, 'reload schema';
COMMIT;
