-- Resgate de conta: quem perdeu o e-mail (dona, sócia ou equipe) volta a entrar sem que ninguém do Brizu veja link, código ou senha.
--
--   1. Pedido público (/recuperar-conta): guarda o que a pessoa escreveu e confirma o e-mail NOVO por código. Nenhuma função pública
--      olha se a conta existe; quem procura é a tela da plataforma.
--   2. Conferência (/platform/resgates): super administração, com segundo fator e entrada de até 15 minutos, conferidos aqui. Marca a
--      lista (private.brizu_resgate_lista), escreve o motivo e aprova. Com menos de três itens na lista, ninguém aprova.
--      Se há outra pessoa na super administração, ela confirma. Sem a confirmação nada trava: a espera é que dobra.
--   3. Espera de 7 dias, ou 14 sem a segunda pessoa ou quando nenhum canal PODIA receber aviso. Avisos na aprovação, no 4º dia e na véspera.
--   4. O link de uso único vai só ao e-mail novo. A pessoa cria a senha; aí o e-mail muda e caem sessões, chaves e segundo fator.
--   5. Durante a espera, e por 72 horas depois do fim, o estabelecimento não troca a conta de recebimento, não exporta clientes e não
--      troca de dona, nem por ação da plataforma. A conta em resgate não muda senha, e-mail, telefone, chaves nem segundo fator.
--   6. Conta guardada por número parado (20261124003378): com e-mail, a plataforma procura e devolve pela tela, com as mesmas
--      exigências. Sem e-mail, vira resgate sem espera (7 dias se falta a segunda pessoa): ninguém usa a conta, e a pessoa entra pelo
--      e-mail novo que confirmou.
--
-- Contrato com a 20261124003447 e a 20261124003453 (contrato-credenciais.md): esta migração cria private.brizu_recusa_credencial,
-- private.brizu_guarda_credencial, private.brizu_guarda_identidade e os dois gatilhos. Motivo novo entra na âncora [encaixe:motivo].
-- Prova: tests/sql/resgate-de-conta.sql. Roteiro: item 1.185.
-- Rollback: docs/deploy/rollback/20261124003445-desfaz-resgate-de-conta.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_resgate_lista (
  ordem integer PRIMARY KEY,
  texto text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(texto)) BETWEEN 5 AND 200)
);
REVOKE ALL ON TABLE private.brizu_resgate_lista FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_resgate_lista IS
  'Brizu 3445: o que a plataforma confere antes de aprovar um resgate. Nasce vazia: quem define é a dona do Brizu.';

CREATE TABLE private.brizu_resgates (
  id uuid PRIMARY KEY,
  estado text NOT NULL DEFAULT 'a_confirmar'
    CHECK (estado IN ('a_confirmar', 'pedido', 'em_espera', 'liberado', 'concluido', 'recusado', 'cancelado', 'vencido')),
  -- o que a pessoa escreveu
  informado text NOT NULL,
  estabelecimento text NOT NULL,
  email_novo text NOT NULL,
  contato text NOT NULL,
  codigo_hash text,
  tentativas integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now(),
  -- a conferência
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  conferido jsonb,
  motivo text,
  decidido_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decidido_em timestamptz,
  ninguem_avisado boolean NOT NULL DEFAULT false,
  -- a segunda pessoa: preenchido quando ela é pedida, é o fim da espera se ninguém mais confirmar
  libera_sem_segunda timestamptz,
  confirmado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmado_em timestamptz,
  libera_em timestamptz,
  rodadas integer NOT NULL DEFAULT 0,
  -- o link: só o resumo
  link_a_enviar boolean NOT NULL DEFAULT false,
  link_reservado_ate timestamptz,
  link_falhas integer NOT NULL DEFAULT 0,
  link_hash text,
  link_expira timestamptz,
  link_enviado_em timestamptz,
  -- até quando o gatilho de credencial deixa o servidor concluir
  liberacao_ate timestamptz,
  -- só no fim, para o último aviso: a conta já tem o novo
  email_antigo text,
  encerrado_em timestamptz,
  trava_ate timestamptz,
  CHECK (estado NOT IN ('em_espera', 'liberado', 'concluido') OR (user_id IS NOT NULL AND libera_em IS NOT NULL))
);
CREATE UNIQUE INDEX brizu_resgates_um_por_conta ON private.brizu_resgates (user_id) WHERE estado IN ('em_espera', 'liberado');
-- o mesmo e-mail novo não serve a duas contas ao mesmo tempo
CREATE UNIQUE INDEX brizu_resgates_um_por_email ON private.brizu_resgates (email_novo) WHERE estado IN ('em_espera', 'liberado');
CREATE INDEX brizu_resgates_conta ON private.brizu_resgates (user_id);
CREATE INDEX brizu_resgates_estado ON private.brizu_resgates (estado, criado_em);
CREATE INDEX brizu_resgates_decidido_por ON private.brizu_resgates (decidido_por);
CREATE INDEX brizu_resgates_confirmado_por ON private.brizu_resgates (confirmado_por);
REVOKE ALL ON TABLE private.brizu_resgates FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_resgates IS
  'Brizu 3445: pedidos de recuperação de conta por quem perdeu o e-mail. Sem documento: só o que a plataforma conferiu.';

CREATE TABLE private.brizu_resgate_avisos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resgate_id uuid NOT NULL REFERENCES private.brizu_resgates(id) ON DELETE CASCADE,
  rodada integer NOT NULL,
  canal text NOT NULL CHECK (canal IN ('email', 'telefone', 'aparelhos', 'tela', 'socia', 'plataforma', 'email_saiu')),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- os de e-mail andam pela fila da 20261124003433, e o estado é o de lá
  aviso_id uuid REFERENCES private.brizu_avisos_por_email(id) ON DELETE SET NULL,
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'falhou')),
  tentativas integer NOT NULL DEFAULT 0,
  -- a cada 5 minutos; o e-mail que saiu da conta não tem outro canal, e insiste por uma hora
  limite integer NOT NULL DEFAULT 3,
  reservado_ate timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_resgate_avisos_resgate ON private.brizu_resgate_avisos (resgate_id);
CREATE INDEX brizu_resgate_avisos_conta ON private.brizu_resgate_avisos (user_id);
CREATE INDEX brizu_resgate_avisos_aviso ON private.brizu_resgate_avisos (aviso_id);
CREATE INDEX brizu_resgate_avisos_pendentes ON private.brizu_resgate_avisos (criado_em)
  WHERE estado = 'pendente' AND canal IN ('telefone', 'aparelhos', 'email_saiu');
REVOKE ALL ON TABLE private.brizu_resgate_avisos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_resgate_avisos IS
  'Brizu 3445: quem foi avisado de cada resgate, por onde, e se chegou a sair.';

-- quem manda nos estabelecimentos desta conta: a dona e as sócias, e a própria conta quando é uma delas
CREATE FUNCTION private.brizu_lojas_e_donas(_user_id uuid)
RETURNS TABLE (shop_id uuid, dona uuid, conta_e_dona boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH lojas AS (
    SELECT s.id FROM public.shops s WHERE s.owner_id = _user_id
    UNION SELECT m.shop_id FROM public.shop_members m WHERE m.user_id = _user_id
    UNION SELECT p.shop_id FROM public.professionals p WHERE p.user_id = _user_id AND p.shop_id IS NOT NULL
  ), donas AS (
    SELECT s.id, s.owner_id AS u FROM public.shops s JOIN lojas l ON l.id = s.id WHERE s.owner_id IS NOT NULL
    UNION SELECT m.shop_id, m.user_id FROM public.shop_members m JOIN lojas l ON l.id = m.shop_id WHERE m.role::text = 'owner'
  )
  SELECT d.id, d.u, EXISTS (SELECT 1 FROM donas x WHERE x.id = d.id AND x.u = _user_id) FROM donas d;
$$;

-- até quando o estabelecimento fica travado; nulo = livre
CREATE FUNCTION private.brizu_loja_travada_por_resgate(_shop_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.max(CASE r.estado WHEN 'concluido' THEN r.trava_ate
                                      ELSE greatest(r.libera_em, pg_catalog.now()) + interval '72 hours' END)
    FROM private.brizu_resgates r
   WHERE (r.estado IN ('em_espera', 'liberado') OR (r.estado = 'concluido' AND r.trava_ate > pg_catalog.now()))
     AND (EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = r.user_id)
          OR EXISTS (SELECT 1 FROM public.shop_members m
                      WHERE m.shop_id = _shop_id AND m.user_id = r.user_id AND m.role::text = 'owner'));
$$;

-- ── a guarda das credenciais ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_recusa_por_resgate(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  -- passa só o fim do próprio resgate, liberado pelo servidor há até 5 minutos. Cancelado nesses 5 minutos: a troca que estava a
  -- caminho também para
  SELECT 'resgate_em_andamento'
    FROM private.brizu_resgates r
   WHERE r.user_id = _usuario
     AND ((r.estado IN ('em_espera', 'liberado') AND (r.liberacao_ate IS NULL OR r.liberacao_ate <= now()))
          OR (r.estado = 'cancelado' AND r.liberacao_ate > now()))
     AND _mudanca IN ('exclusao', 'senha', 'email', 'telefone', 'segundo_fator', 'identidade')
   LIMIT 1;
$$;

CREATE FUNCTION private.brizu_recusa_credencial(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN COALESCE(private.brizu_recusa_por_resgate(_usuario, _mudanca) /* [encaixe:motivo] */);
END;
$$;
COMMENT ON FUNCTION private.brizu_recusa_credencial(uuid, text) IS
  'Brizu 3445: o motivo que impede mudar uma credencial desta conta agora, ou nulo. Motivo novo entra na âncora, sem recriar a função.';

CREATE FUNCTION private.brizu_guarda_credencial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_mudancas text[] := '{}';
  v_mudanca text;
  v_motivo text;
BEGIN
  -- compara sempre: o Auth regrava a linha inteira em todo login
  IF TG_OP = 'DELETE' THEN
    v_mudancas := ARRAY['exclusao'];
  ELSE
    IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password THEN v_mudancas := v_mudancas || 'senha'::text; END IF;
    IF NEW.email IS DISTINCT FROM OLD.email
       OR (coalesce(NEW.email_change, '') <> '' AND NEW.email_change IS DISTINCT FROM OLD.email_change) THEN
      v_mudancas := v_mudancas || 'email'::text;
    END IF;
    IF NEW.phone IS DISTINCT FROM OLD.phone
       OR (coalesce(NEW.phone_change, '') <> '' AND NEW.phone_change IS DISTINCT FROM OLD.phone_change) THEN
      v_mudancas := v_mudancas || 'telefone'::text;
    END IF;
  END IF;
  FOREACH v_mudanca IN ARRAY v_mudancas LOOP
    v_motivo := private.brizu_recusa_credencial(OLD.id, v_mudanca);
    IF v_motivo IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = v_motivo;
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DO $$
BEGIN
  IF has_table_privilege(current_user, 'auth.users', 'TRIGGER') THEN
    CREATE TRIGGER aa_brizu_guarda_credencial
      BEFORE DELETE OR UPDATE OF encrypted_password, email, phone, email_change, phone_change ON auth.users
      FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_credencial();
  ELSE
    RAISE WARNING 'brizu 3445: sem permissão para o gatilho em auth.users; a guarda das credenciais ficou desligada';
  END IF;
END $$;

-- ligar um login do Google também é ganhar a conta. Entrar com um já ligado só atualiza a linha, e passa
CREATE FUNCTION private.brizu_guarda_identidade()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_recusa text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id = OLD.user_id AND NEW.provider = OLD.provider AND NEW.provider_id = OLD.provider_id THEN
    RETURN NEW;
  END IF;
  v_recusa := COALESCE(CASE WHEN TG_OP <> 'INSERT' THEN private.brizu_recusa_credencial(OLD.user_id, 'identidade') END,
                       CASE WHEN TG_OP <> 'DELETE' THEN private.brizu_recusa_credencial(NEW.user_id, 'identidade') END);
  IF v_recusa IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = v_recusa;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DO $$
BEGIN
  IF has_table_privilege(current_user, 'auth.identities', 'TRIGGER') THEN
    CREATE TRIGGER aa_brizu_guarda_identidade BEFORE INSERT OR UPDATE OR DELETE ON auth.identities
      FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_identidade();
  ELSE
    RAISE WARNING 'brizu 3445: sem permissão para o gatilho em auth.identities; ligar outro login ficou sem guarda';
  END IF;
END $$;

-- chaves de acesso, código por e-mail e códigos de recuperação da conta em resgate
CREATE FUNCTION private.brizu_guarda_fator_no_resgate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_conta uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
  v_motivo text := private.brizu_recusa_credencial(v_conta, 'segundo_fator');
BEGIN
  IF v_motivo IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = v_motivo;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
-- entrar com a chave (contador e data) ou com um código de recuperação só atualiza a linha, e continua valendo
CREATE TRIGGER aa_brizu_guarda_fator_no_resgate BEFORE INSERT OR DELETE OR UPDATE OF user_id, credential_id, public_key ON public.user_passkeys
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_no_resgate();
CREATE TRIGGER aa_brizu_guarda_fator_no_resgate BEFORE INSERT OR DELETE ON private.brizu_segundo_fator_email
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_no_resgate();
CREATE TRIGGER aa_brizu_guarda_fator_no_resgate BEFORE INSERT ON private.brizu_codigos_de_recuperacao
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_no_resgate();

-- ── o estabelecimento ───────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_guarda_loja_no_resgate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_loja uuid;
  v_ate timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    IF TG_OP = 'UPDATE' AND NEW.owner_id IS NOT DISTINCT FROM OLD.owner_id THEN RETURN NEW; END IF;
    v_loja := OLD.id;
  ELSIF TG_TABLE_NAME = 'shop_members' THEN
    -- a sócia recebe o aviso e pode cancelar: ninguém a tira nem põe outra dona. A linha que cai com a conta ou a loja excluída passa
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    IF TG_OP = 'UPDATE' AND (NEW.shop_id, NEW.user_id, NEW.role) IS NOT DISTINCT FROM (OLD.shop_id, OLD.user_id, OLD.role) THEN RETURN NEW; END IF;
    IF TG_OP <> 'INSERT' AND OLD.role = 'owner' THEN v_ate := private.brizu_loja_travada_por_resgate(OLD.shop_id); END IF;
    IF TG_OP <> 'DELETE' AND NEW.role = 'owner' THEN v_loja := NEW.shop_id; END IF;
  ELSE
    -- a linha com as opções de cobrança pode nascer; a conta que recebe, não
    IF TG_OP = 'INSERT' THEN
      IF NEW.stripe_connected_account_id IS NULL THEN RETURN NEW; END IF;
    ELSIF (NEW.shop_id, NEW.stripe_connected_account_id) IS NOT DISTINCT FROM (OLD.shop_id, OLD.stripe_connected_account_id) THEN
      RETURN NEW;
    END IF;
    v_loja := NEW.shop_id;
  END IF;
  v_ate := coalesce(v_ate, private.brizu_loja_travada_por_resgate(v_loja));
  -- levar a linha para outra loja também tira o recebimento da travada
  IF v_ate IS NULL AND TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'tenant_payment_accounts' THEN
    v_ate := private.brizu_loja_travada_por_resgate(OLD.shop_id);
  END IF;
  IF v_ate IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = 'resgate_em_andamento', DETAIL = v_ate::text;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER aa_brizu_guarda_loja_no_resgate BEFORE DELETE OR UPDATE OF owner_id ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_loja_no_resgate();
CREATE TRIGGER aa_brizu_guarda_loja_no_resgate BEFORE INSERT OR DELETE OR UPDATE OF shop_id, user_id, role ON public.shop_members
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_loja_no_resgate();
CREATE TRIGGER aa_brizu_guarda_loja_no_resgate
  BEFORE INSERT OR UPDATE OF shop_id, stripe_connected_account_id ON public.tenant_payment_accounts
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_loja_no_resgate();

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3445: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '    RAISE EXCEPTION ''LOGIN_RECENTE_NECESSARIO'' USING ERRCODE = ''P0001'';
  END IF;',
  '    RAISE EXCEPTION ''LOGIN_RECENTE_NECESSARIO'' USING ERRCODE = ''P0001'';
  END IF;
  -- resgate de conta (20261124003445)
  IF private.brizu_loja_travada_por_resgate(_shop_id) IS NOT NULL THEN
    RAISE EXCEPTION ''resgate_em_andamento'' USING ERRCODE = ''42501'', DETAIL = private.brizu_loja_travada_por_resgate(_shop_id)::text;
  END IF;');

-- o servidor pergunta antes de abrir a Stripe: lá dentro a pessoa troca o banco sem passar por aqui
CREATE FUNCTION public.brizu_loja_em_resgate(_shop_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN public.is_shop_member(_shop_id, auth.uid()) THEN private.brizu_loja_travada_por_resgate(_shop_id) END;
$$;

-- ── avisos ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- por onde a pessoa PODIA ficar sabendo. A plataforma não conta: ela é quem aprovou
CREATE FUNCTION private.brizu_canais_do_resgate(_user_id uuid)
RETURNS TABLE (canal text, user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT 'email', u.id FROM auth.users u
   WHERE u.id = _user_id AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$'
  UNION ALL
  SELECT 'telefone', u.id FROM auth.users u WHERE u.id = _user_id AND u.phone_confirmed_at IS NOT NULL AND coalesce(u.phone, '') <> ''
  UNION ALL
  SELECT 'aparelhos', _user_id WHERE EXISTS (SELECT 1 FROM public.push_subscriptions p WHERE p.user_id = _user_id)
  UNION ALL
  -- a faixa dentro do app, para quem ainda tem sessão em uso
  SELECT 'tela', _user_id
   WHERE EXISTS (SELECT 1 FROM auth.sessions s
                  WHERE s.user_id = _user_id
                    AND greatest(s.created_at, s.refreshed_at AT TIME ZONE 'UTC') > pg_catalog.now() - interval '30 days')
  UNION ALL
  SELECT 'socia', d.dona FROM (SELECT DISTINCT l.dona FROM private.brizu_lojas_e_donas(_user_id) l WHERE l.dona <> _user_id) d
    JOIN auth.users u ON u.id = d.dona AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$';
$$;

-- só a guardada por número parado, sem e-mail, sem papel e sem uso desde então: não há quem avisar nem quem prejudicar, e a
-- confirmação da segunda pessoa libera na hora.
-- A que tem e-mail ou chave de acesso continua abrindo depois de guardada, e por isso espera como as outras
CREATE FUNCTION private.brizu_resgate_sem_espera(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_conta_guardada g JOIN auth.users u ON u.id = g.user_id
                  WHERE g.user_id = _user_id AND u.email ~* '@dz23\.local$'
                    AND private.brizu_ultimo_uso_da_conta(u.id) < g.guardada_em)
         AND NOT private.brizu_conta_tem_papel(_user_id)
         AND NOT EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.user_id = _user_id);
$$;

CREATE FUNCTION private.brizu_avisar_resgate(_id uuid, _rodada integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_r private.brizu_resgates%ROWTYPE;
  v_c record;
  v_aviso uuid;
BEGIN
  SELECT * INTO STRICT v_r FROM private.brizu_resgates r WHERE r.id = _id;
  -- a data mudou e a rodada sai de novo: a faixa do app já mostra a de hoje, e não vira aviso repetido
  DELETE FROM private.brizu_resgate_avisos a WHERE a.resgate_id = _id AND a.canal = 'tela' AND a.rodada = _rodada;
  FOR v_c IN
    SELECT c.canal, c.user_id FROM private.brizu_canais_do_resgate(v_r.user_id) c
    UNION ALL
    -- quem aprovou também: se a conta dela foi usada por outra pessoa, é por aqui que ela descobre
    SELECT DISTINCT 'plataforma', p.user_id FROM public.user_roles p WHERE p.role::text = 'super_admin' AND _rodada = 1
  LOOP
    v_aviso := NULL;
    IF v_c.canal IN ('email', 'socia', 'plataforma') THEN
      INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
      VALUES (v_c.user_id, 'resgate.em_espera', pg_catalog.jsonb_build_object(
        'falta_segunda', v_r.libera_sem_segunda IS NOT NULL AND v_r.confirmado_em IS NULL, 'resgate', v_r.id, 'para', v_c.user_id, 'papel', v_c.canal, 'libera_em', v_r.libera_em, 'rodada', _rodada,
        'conta', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_r.user_id)))
      RETURNING id INTO v_aviso;
    END IF;
    INSERT INTO private.brizu_resgate_avisos (resgate_id, rodada, canal, user_id, aviso_id, estado)
    VALUES (v_r.id, _rodada, v_c.canal, v_c.user_id, v_aviso, CASE WHEN v_c.canal = 'tela' THEN 'enviado' ELSE 'pendente' END);
  END LOOP;
END;
$$;

CREATE FUNCTION private.brizu_parar_avisos_do_resgate(_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH parados AS (
    UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'resgate_encerrado', mensagem = NULL
     WHERE e.estado = 'pendente' AND e.id IN (SELECT a.aviso_id FROM private.brizu_resgate_avisos a WHERE a.resgate_id = _id)
    RETURNING e.id
  )
  -- parado de propósito: a tela não conta como falha
  DELETE FROM private.brizu_resgate_avisos a USING parados p WHERE a.aviso_id = p.id;
  DELETE FROM private.brizu_resgate_avisos a WHERE a.resgate_id = _id AND a.estado = 'pendente' AND a.aviso_id IS NULL;
$$;

-- ── o pedido público: só o servidor chama, e nenhuma destas olha se a conta existe ──────────────────────────────────────────────
CREATE FUNCTION public.brizu_abrir_pedido_de_resgate(
  _id uuid, _informado text, _estabelecimento text, _email_novo text, _contato text, _codigo_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_informado constant text := pg_catalog.lower(pg_catalog.btrim(_informado));
  v_novo constant text := pg_catalog.lower(pg_catalog.btrim(_email_novo));
BEGIN
  IF _id IS NULL OR coalesce(_codigo_hash, '') = '' OR coalesce(pg_catalog.length(v_informado), 0) NOT BETWEEN 5 AND 254
     OR coalesce(pg_catalog.length(pg_catalog.btrim(_estabelecimento)), 0) NOT BETWEEN 2 AND 120
     OR coalesce(pg_catalog.length(pg_catalog.btrim(_contato)), 0) NOT BETWEEN 8 AND 30
     OR v_novo IS NULL OR v_novo !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR v_novo ~ '@dz23\.local$'
     OR pg_catalog.length(v_novo) > 254 THEN
    RAISE EXCEPTION 'pedido inválido' USING ERRCODE = '22023';
  END IF;
  -- por conta informada e por caixa de e-mail: conta o que foi escrito, nunca diz se existe
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-resgate:' || v_informado, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
       WHERE r.informado = v_informado AND r.criado_em > pg_catalog.now() - interval '24 hours') >= 5
     OR (SELECT count(*) FROM private.brizu_resgates r
          WHERE r.email_novo = v_novo AND r.criado_em > pg_catalog.now() - interval '24 hours') >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, codigo_hash)
  VALUES (_id, v_informado, pg_catalog.btrim(_estabelecimento), v_novo, pg_catalog.btrim(_contato), _codigo_hash);
  RETURN true;
END;
$$;

CREATE FUNCTION public.brizu_confirmar_pedido_de_resgate(_id uuid, _codigo_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash text;
BEGIN
  UPDATE private.brizu_resgates r SET tentativas = r.tentativas + 1
   WHERE r.id = _id AND r.estado = 'a_confirmar' AND r.tentativas < 5 AND r.criado_em > pg_catalog.now() - interval '15 minutes'
  RETURNING r.codigo_hash INTO v_hash;
  IF NOT FOUND OR v_hash IS DISTINCT FROM _codigo_hash THEN RETURN false; END IF;
  UPDATE private.brizu_resgates r SET estado = 'pedido', codigo_hash = NULL WHERE r.id = _id;
  RETURN true;
END;
$$;

-- ── a plataforma ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- papel com segundo fator (has_role) e entrada de até 15 minutos, também para quem chama a API direto
CREATE FUNCTION private.brizu_exigir_plataforma()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR coalesce(auth.role(), '') <> 'authenticated' OR (auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
     OR NOT public.has_role(auth.uid(), 'super_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.brizu_confirmacao_recente() THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  RETURN auth.uid();
END;
$$;

-- tem o papel hoje, e consegue entrar
CREATE FUNCTION private.brizu_plataforma_ativa(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles p JOIN auth.users u ON u.id = p.user_id
                  WHERE p.user_id = _user_id AND p.role::text = 'super_admin' AND u.deleted_at IS NULL
                    AND (u.banned_until IS NULL OR u.banned_until <= pg_catalog.now()));
$$;

CREATE FUNCTION private.brizu_exigir_motivo(_motivo text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF coalesce(pg_catalog.length(pg_catalog.btrim(_motivo)), 0) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'Escreva o motivo, com pelo menos 10 letras.' USING ERRCODE = '22023';
  END IF;
  RETURN pg_catalog.btrim(_motivo);
END;
$$;

-- todos os itens da lista de hoje, nenhum a menos
CREATE FUNCTION private.brizu_exigir_lista(_conferido text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- a lista não muda entre a conferência e a decisão
  LOCK TABLE private.brizu_resgate_lista IN SHARE MODE;
  IF (SELECT count(*) FROM private.brizu_resgate_lista) < 3 THEN
    RAISE EXCEPTION 'A lista do que conferir precisa de pelo menos 3 itens.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_resgate_lista l WHERE NOT (l.texto = ANY (coalesce(_conferido, '{}')))) THEN
    RAISE EXCEPTION 'Marque todos os itens da conferência.' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION public.brizu_lista_do_resgate()
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.brizu_exigir_plataforma();
  RETURN (SELECT coalesce(pg_catalog.array_agg(l.texto ORDER BY l.ordem), '{}') FROM private.brizu_resgate_lista l);
END;
$$;

CREATE FUNCTION public.brizu_gravar_lista_do_resgate(_itens text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_antes text[];
  v_itens text[];
BEGIN
  SELECT pg_catalog.array_agg(pg_catalog.btrim(i) ORDER BY o) INTO v_itens
    FROM pg_catalog.unnest(_itens) WITH ORDINALITY AS x(i, o) WHERE pg_catalog.btrim(coalesce(i, '')) <> '';
  IF coalesce(pg_catalog.cardinality(v_itens), 0) NOT BETWEEN 3 AND 20
     OR pg_catalog.cardinality(v_itens) <> (SELECT count(DISTINCT pg_catalog.lower(i)) FROM pg_catalog.unnest(v_itens) i) THEN
    RAISE EXCEPTION 'A lista precisa de 3 a 20 itens, sem repetir.' USING ERRCODE = '22023';
  END IF;
  LOCK TABLE private.brizu_resgate_lista IN SHARE ROW EXCLUSIVE MODE;
  SELECT pg_catalog.array_agg(l.texto ORDER BY l.ordem) INTO v_antes FROM private.brizu_resgate_lista l;
  DELETE FROM private.brizu_resgate_lista;
  INSERT INTO private.brizu_resgate_lista (ordem, texto) SELECT o, i FROM pg_catalog.unnest(v_itens) WITH ORDINALITY AS x(i, o);
  INSERT INTO public.platform_audit_log (actor_id, action, metadata)
  VALUES (v_quem, 'resgate.lista_alterada', pg_catalog.jsonb_build_object('antes', v_antes, 'depois', v_itens));
END;
$$;

CREATE FUNCTION private.brizu_mascarar_email(_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN _email ~* '@dz23\.local$' THEN NULL
              ELSE pg_catalog.left(_email, 2) || '***@' || pg_catalog.split_part(_email, '@', 2) END;
$$;

CREATE FUNCTION public.brizu_resgates_da_plataforma()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.brizu_exigir_plataforma();
  RETURN (
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', r.id, 'estado', r.estado, 'informado', r.informado, 'estabelecimento', r.estabelecimento, 'email_novo', r.email_novo,
             'contato', r.contato, 'criado_em', r.criado_em, 'motivo', r.motivo, 'decidido_em', r.decidido_em,
             'decidido_por', (SELECT coalesce(p.full_name, 'Sem nome') FROM public.profiles p WHERE p.id = r.decidido_por),
             'confirmado_por', (SELECT coalesce(p.full_name, 'Sem nome') FROM public.profiles p WHERE p.id = r.confirmado_por),
             'confirmado_em', r.confirmado_em,
             'falta_segunda', r.estado = 'em_espera' AND r.libera_sem_segunda IS NOT NULL AND r.confirmado_em IS NULL,
             'fui_eu_que_aprovei', r.decidido_por IS NOT DISTINCT FROM auth.uid(),
             'ha_outra_pessoa', EXISTS (SELECT 1 FROM public.user_roles p WHERE p.role::text = 'super_admin' AND p.user_id <> auth.uid()
                                          AND private.brizu_plataforma_ativa(p.user_id)),
             'libera_em', r.libera_em, 'ninguem_avisado', r.ninguem_avisado, 'link_enviado_em', r.link_enviado_em,
             'link_expira', r.link_expira, 'link_falhas', r.link_falhas, 'link_a_enviar', r.link_a_enviar, 'trava_ate', r.trava_ate,
             'conta', (SELECT coalesce(p.full_name, 'Sem nome') FROM public.profiles p WHERE p.id = r.user_id),
             'email_novo_ocupado', r.estado IN ('pedido', 'em_espera', 'liberado')
               AND EXISTS (SELECT 1 FROM auth.users o WHERE pg_catalog.lower(o.email) = r.email_novo AND o.id IS DISTINCT FROM r.user_id),
             'avisos', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                          'rodada', a.rodada, 'canal', a.canal,
                          'estado', CASE WHEN a.aviso_id IS NULL THEN a.estado
                                         ELSE (SELECT CASE e.estado WHEN 'desistido' THEN 'falhou' ELSE e.estado END
                                                 FROM private.brizu_avisos_por_email e WHERE e.id = a.aviso_id) END)
                          ORDER BY a.rodada, a.canal, a.criado_em), '[]'::jsonb)
                          FROM private.brizu_resgate_avisos a WHERE a.resgate_id = r.id),
             'candidatas', CASE WHEN r.estado = 'pedido' THEN (
               SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        'id', u.id, 'nome', (SELECT p.full_name FROM public.profiles p WHERE p.id = u.id),
                        'email', private.brizu_mascarar_email(u.email), 'telefone_final', pg_catalog.right(u.phone, 2),
                        'criada_em', u.created_at, 'ultimo_uso', private.brizu_ultimo_uso_da_conta(u.id),
                        'pelo_que_escreveu', c.direto,
                        'lojas', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT s.name), '[]'::jsonb)
                                    FROM private.brizu_lojas_e_donas(u.id) l JOIN public.shops s ON s.id = l.shop_id),
                        'plataforma', EXISTS (SELECT 1 FROM public.user_roles x WHERE x.user_id = u.id AND x.role::text = 'super_admin'),
                        'sem_papel', NOT private.brizu_conta_tem_papel(u.id),
                        'guardada', EXISTS (SELECT 1 FROM private.brizu_conta_guardada g WHERE g.user_id = u.id),
                        'sem_espera', private.brizu_resgate_sem_espera(u.id),
                        'em_resgate', EXISTS (SELECT 1 FROM private.brizu_resgates o
                                               WHERE o.user_id = u.id AND o.estado IN ('em_espera', 'liberado')),
                        'canais', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT k.canal), '[]'::jsonb) FROM private.brizu_canais_do_resgate(u.id) k)
                      ) ORDER BY c.direto DESC, u.created_at), '[]'::jsonb)
                 FROM (SELECT x.id, pg_catalog.bool_or(x.direto) AS direto FROM (
                         SELECT u1.id, true AS direto FROM auth.users u1 WHERE pg_catalog.lower(u1.email) = r.informado
                         UNION ALL
                         SELECT u2.id, true FROM auth.users u2
                          WHERE r.informado !~ '@' AND pg_catalog.length(pg_catalog.regexp_replace(r.informado, '\D', '', 'g')) >= 10
                            AND u2.phone IN (pg_catalog.regexp_replace(r.informado, '\D', '', 'g'),
                                             '55' || pg_catalog.regexp_replace(r.informado, '\D', '', 'g'))
                         UNION ALL
                         SELECT g.user_id, true FROM private.brizu_conta_guardada g
                          WHERE r.informado !~ '@' AND pg_catalog.length(pg_catalog.regexp_replace(r.informado, '\D', '', 'g')) >= 10
                            AND g.telefone IN (pg_catalog.regexp_replace(r.informado, '\D', '', 'g'),
                                               '55' || pg_catalog.regexp_replace(r.informado, '\D', '', 'g'))
                         UNION ALL
                         -- quem não lembra o e-mail: a dona do estabelecimento que ela escreveu
                         (SELECT s.owner_id, false FROM public.shops s
                           WHERE s.owner_id IS NOT NULL AND pg_catalog.lower(s.name) = pg_catalog.lower(r.estabelecimento) LIMIT 5)
                       ) x GROUP BY x.id) c
                 JOIN auth.users u ON u.id = c.id AND u.deleted_at IS NULL) END
           ) ORDER BY (r.estado IN ('pedido', 'em_espera', 'liberado')) DESC, r.criado_em DESC), '[]'::jsonb)
      FROM private.brizu_resgates r
     WHERE r.estado <> 'a_confirmar' AND (r.estado IN ('pedido', 'em_espera', 'liberado') OR r.criado_em > pg_catalog.now() - interval '90 days'));
END;
$$;

CREATE FUNCTION public.brizu_aprovar_resgate(_id uuid, _conta uuid, _conferido text[], _motivo text, _sei_que_ninguem_foi_avisado boolean DEFAULT false)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_motivo constant text := private.brizu_exigir_motivo(_motivo);
  v_r private.brizu_resgates%ROWTYPE;
  v_ninguem boolean;
  v_sem_espera boolean;
  v_segunda boolean;
  v_libera timestamptz;
BEGIN
  PERFORM private.brizu_exigir_lista(_conferido);
  -- a conta antes do pedido: duas aprovações da mesma conta se enfileiram aqui
  PERFORM 1 FROM auth.users u WHERE u.id = _conta AND u.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conta não encontrada.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_r FROM private.brizu_resgates r WHERE r.id = _id FOR UPDATE;
  IF NOT FOUND OR v_r.estado <> 'pedido' THEN RAISE EXCEPTION 'Este pedido já foi decidido.' USING ERRCODE = 'P0002'; END IF;
  IF _conta = v_quem OR EXISTS (SELECT 1 FROM public.user_roles p WHERE p.user_id = _conta AND p.role::text = 'super_admin') THEN
    RAISE EXCEPTION 'Conta da plataforma não é recuperada por esta tela.' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_conta_tem_papel(_conta) AND NOT EXISTS (SELECT 1 FROM private.brizu_conta_guardada g WHERE g.user_id = _conta) THEN
    RAISE EXCEPTION 'Esta conta é de cliente: ela volta pelo número do WhatsApp.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_resgates o WHERE o.user_id = _conta AND o.estado IN ('em_espera', 'liberado')) THEN
    RAISE EXCEPTION 'Esta conta já tem um resgate em andamento.' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users o WHERE pg_catalog.lower(o.email) = v_r.email_novo) THEN
    RAISE EXCEPTION 'O e-mail novo já é de uma conta. Peça outro e-mail à pessoa.' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_resgates o WHERE o.email_novo = v_r.email_novo AND o.estado IN ('em_espera', 'liberado')) THEN
    RAISE EXCEPTION 'O e-mail novo já está em outro resgate. Peça outro e-mail à pessoa.' USING ERRCODE = '23505';
  END IF;
  v_sem_espera := private.brizu_resgate_sem_espera(_conta);
  v_ninguem := NOT v_sem_espera AND NOT EXISTS (SELECT 1 FROM private.brizu_canais_do_resgate(_conta));
  IF v_ninguem AND NOT coalesce(_sei_que_ninguem_foi_avisado, false) THEN
    RAISE EXCEPTION 'Ninguém pode ser avisado nesta conta. Confirme que sabe disso.' USING ERRCODE = '22023';
  END IF;
  -- sem canal nenhum já são 14 dias: a segunda pessoa não encurta
  v_segunda := NOT v_ninguem AND EXISTS (SELECT 1 FROM public.user_roles p
                                          WHERE p.role::text = 'super_admin' AND p.user_id <> v_quem AND private.brizu_plataforma_ativa(p.user_id));
  -- a guardada sem uso espera 7 dias mesmo com uma pessoa só na plataforma: sozinha, ninguém leva a conta na hora
  v_libera := pg_catalog.now() + CASE WHEN v_ninguem OR (v_segunda AND NOT v_sem_espera) THEN interval '14 days' ELSE interval '7 days' END;
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, reason, metadata)
  VALUES (v_quem, 'resgate.aprovado', _conta, v_motivo,
          pg_catalog.jsonb_build_object('resgate', _id, 'conferido', _conferido, 'ninguem_avisado', v_ninguem, 'sem_espera', v_sem_espera,
                                       'falta_segunda', v_segunda, 'libera_em', v_libera));
  UPDATE private.brizu_resgates r
     SET estado = 'em_espera', user_id = _conta, conferido = pg_catalog.to_jsonb(_conferido), motivo = v_motivo, decidido_por = v_quem,
         decidido_em = pg_catalog.now(), ninguem_avisado = v_ninguem, libera_em = v_libera, rodadas = 1,
         libera_sem_segunda = CASE WHEN v_segunda THEN v_libera END
   WHERE r.id = _id;
  PERFORM private.brizu_avisar_resgate(_id, 1);
  RETURN v_libera;
END;
$$;

-- a segunda pessoa: encurta a espera, e as pessoas avisadas recebem a data nova com pelo menos 48 horas
CREATE FUNCTION public.brizu_confirmar_resgate(_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_r private.brizu_resgates%ROWTYPE;
  v_libera timestamptz;
  v_rodada integer;
BEGIN
  -- a conta antes do resgate, como na aprovação
  PERFORM 1 FROM auth.users u WHERE u.id = (SELECT r.user_id FROM private.brizu_resgates r WHERE r.id = _id) FOR UPDATE;
  SELECT * INTO v_r FROM private.brizu_resgates r WHERE r.id = _id FOR UPDATE;
  IF NOT FOUND OR v_r.estado <> 'em_espera' OR v_r.libera_sem_segunda IS NULL OR v_r.ninguem_avisado THEN
    RAISE EXCEPTION 'Este resgate não espera confirmação.' USING ERRCODE = 'P0002';
  END IF;
  IF v_r.confirmado_em IS NOT NULL THEN RAISE EXCEPTION 'Este resgate já foi confirmado.' USING ERRCODE = 'P0002'; END IF;
  IF v_quem = v_r.decidido_por OR v_quem = v_r.user_id OR NOT private.brizu_plataforma_ativa(v_quem) THEN
    RAISE EXCEPTION 'Quem confirma tem de ser outra pessoa da super administração.' USING ERRCODE = '42501';
  END IF;
  v_libera := CASE WHEN private.brizu_resgate_sem_espera(v_r.user_id) THEN pg_catalog.now()
                   ELSE least(v_r.libera_sem_segunda, greatest(v_r.decidido_em + interval '7 days', pg_catalog.now() + interval '48 hours')) END;
  -- perto do fim, este já é o aviso da véspera
  v_rodada := CASE WHEN v_libera <= pg_catalog.now() + interval '48 hours' THEN 3 ELSE v_r.rodadas END;
  UPDATE private.brizu_resgates r
     SET confirmado_por = v_quem, confirmado_em = pg_catalog.now(), libera_em = v_libera, rodadas = v_rodada
   WHERE r.id = _id;
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, metadata)
  VALUES (v_quem, 'resgate.confirmado', v_r.user_id,
          pg_catalog.jsonb_build_object('resgate', _id, 'aprovado_por', v_r.decidido_por, 'libera_em', v_libera));
  IF v_libera < v_r.libera_em THEN
    PERFORM private.brizu_parar_avisos_do_resgate(_id);
    PERFORM private.brizu_avisar_resgate(_id, v_rodada);
  END IF;
  RETURN v_libera;
END;
$$;

CREATE FUNCTION public.brizu_encerrar_resgate(_id uuid, _motivo text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_motivo constant text := private.brizu_exigir_motivo(_motivo);
  v_novo text;
  v_conta uuid;
BEGIN
  -- a conta antes do resgate, como na aprovação: a troca no Auth e o cancelamento se enfileiram aqui
  PERFORM 1 FROM auth.users u WHERE u.id = (SELECT r.user_id FROM private.brizu_resgates r WHERE r.id = _id) FOR UPDATE;
  UPDATE private.brizu_resgates r
     SET estado = CASE r.estado WHEN 'pedido' THEN 'recusado' ELSE 'cancelado' END, encerrado_em = pg_catalog.now(), link_hash = NULL,
         link_a_enviar = false,
         motivo = CASE r.estado WHEN 'pedido' THEN v_motivo ELSE r.motivo END,
         decidido_por = CASE r.estado WHEN 'pedido' THEN v_quem ELSE r.decidido_por END,
         decidido_em = CASE r.estado WHEN 'pedido' THEN pg_catalog.now() ELSE r.decidido_em END
   WHERE r.id = _id AND r.estado IN ('pedido', 'em_espera', 'liberado')
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.user_id AND pg_catalog.lower(u.email) = r.email_novo)
  RETURNING r.estado, r.user_id INTO v_novo, v_conta;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este pedido já foi encerrado.' USING ERRCODE = 'P0002'; END IF;
  PERFORM private.brizu_parar_avisos_do_resgate(_id);
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, reason, metadata)
  VALUES (v_quem, CASE v_novo WHEN 'recusado' THEN 'resgate.recusado' ELSE 'resgate.cancelado' END, v_conta, v_motivo, pg_catalog.jsonb_build_object('resgate', _id, 'por', 'plataforma'));
  RETURN v_novo;
END;
$$;

-- outro link, sem nova espera. Quem manda é o servidor; aqui ninguém vê o link
CREATE FUNCTION public.brizu_reenviar_link_do_resgate(_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_conta uuid;
BEGIN
  UPDATE private.brizu_resgates r SET link_a_enviar = true, link_falhas = 0, link_hash = NULL, link_reservado_ate = NULL
   WHERE r.id = _id AND r.estado = 'liberado' RETURNING r.user_id INTO v_conta;
  IF NOT FOUND THEN RAISE EXCEPTION 'A espera deste pedido ainda não terminou.' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, metadata)
  VALUES (v_quem, 'resgate.link_reenviado', v_conta, pg_catalog.jsonb_build_object('resgate', _id));
END;
$$;

-- ── "não fui eu" ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_cancelar_resgate(_id uuid, _quem uuid, _por text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta uuid;
BEGIN
  -- a conta antes do resgate, como na aprovação: a troca no Auth e o cancelamento se enfileiram aqui
  PERFORM 1 FROM auth.users u WHERE u.id = (SELECT r.user_id FROM private.brizu_resgates r WHERE r.id = _id) FOR UPDATE;
  UPDATE private.brizu_resgates r
     SET estado = 'cancelado', encerrado_em = pg_catalog.now(), link_hash = NULL, link_a_enviar = false
   WHERE r.id = _id AND r.estado IN ('em_espera', 'liberado')
     -- a troca já aconteceu: não dá para desfazer daqui, e dizer que cancelou seria falso
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.user_id AND pg_catalog.lower(u.email) = r.email_novo)
     -- a conta, uma dona dos estabelecimentos dela, ou quem é da plataforma e recebeu o aviso
     AND (r.user_id = _quem OR EXISTS (SELECT 1 FROM private.brizu_lojas_e_donas(r.user_id) l WHERE l.dona = _quem)
          OR (_por = 'aviso' AND EXISTS (SELECT 1 FROM private.brizu_resgate_avisos a WHERE a.resgate_id = r.id AND a.user_id = _quem)))
  RETURNING r.user_id INTO v_conta;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM private.brizu_parar_avisos_do_resgate(_id);
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, metadata)
  VALUES (_quem, 'resgate.cancelado', v_conta, pg_catalog.jsonb_build_object('resgate', _id, 'por', _por));
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT DISTINCT p.user_id, 'resgate.cancelado', pg_catalog.jsonb_build_object('resgate', _id)
    FROM public.user_roles p WHERE p.role::text = 'super_admin';
  RETURN true;
END;
$$;

-- pelo aviso: o servidor já conferiu a assinatura do link
CREATE FUNCTION public.brizu_cancelar_resgate_pelo_aviso(_id uuid, _quem uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT private.brizu_cancelar_resgate(_id, _quem, 'aviso'); $$;

-- pela faixa dentro do app
CREATE FUNCTION public.brizu_cancelar_resgate_da_conta(_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT coalesce(auth.uid() IS NOT NULL AND private.brizu_cancelar_resgate(_id, auth.uid(), 'app'), false); $$;

-- o que quem está logado precisa saber: a conta dela, ou a de alguém do estabelecimento em que ela manda
CREATE FUNCTION public.brizu_resgates_para_mim()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', r.id, 'minha', r.user_id = auth.uid(), 'libera_em', r.libera_em,
           'conta', (SELECT p.full_name FROM public.profiles p WHERE p.id = r.user_id)) ORDER BY r.libera_em), '[]'::jsonb)
    FROM private.brizu_resgates r
   WHERE r.estado IN ('em_espera', 'liberado')
     AND (r.user_id = auth.uid() OR EXISTS (SELECT 1 FROM private.brizu_lojas_e_donas(r.user_id) l WHERE l.dona = auth.uid()));
$$;

-- ── o fim ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- confere o link e abre 5 minutos para o servidor trocar e-mail e senha pelo Auth. O link só se gasta no fechamento: se o Auth recusar
-- a senha, a pessoa tenta outra
CREATE FUNCTION public.brizu_abrir_conclusao_do_resgate(_link_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_r private.brizu_resgates%ROWTYPE;
BEGIN
  UPDATE private.brizu_resgates r
     SET liberacao_ate = pg_catalog.now() + interval '5 minutes',
         email_antigo = (SELECT u.email FROM auth.users u WHERE u.id = r.user_id AND u.email !~* '@dz23\.local$')
   WHERE r.link_hash = _link_hash AND r.estado = 'liberado' AND r.link_expira > pg_catalog.now()
     AND r.libera_em <= pg_catalog.now()
     -- a troca já feita gasta o link, mesmo que o fechamento tenha ficado para a rotina
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.user_id AND pg_catalog.lower(u.email) = r.email_novo)
  RETURNING * INTO v_r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('id', v_r.id, 'conta', v_r.user_id, 'email_novo', v_r.email_novo);
END;
$$;

-- a conta já está com o e-mail novo: cai tudo o que entrava antes. Repetir não faz mal
CREATE FUNCTION public.brizu_fechar_resgate(_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_r private.brizu_resgates%ROWTYPE;
BEGIN
  -- a conta antes do resgate, como na aprovação: a troca no Auth e o cancelamento se enfileiram aqui
  PERFORM 1 FROM auth.users u WHERE u.id = (SELECT r.user_id FROM private.brizu_resgates r WHERE r.id = _id) FOR UPDATE;
  SELECT * INTO v_r FROM private.brizu_resgates r WHERE r.id = _id FOR UPDATE;
  IF NOT FOUND OR v_r.estado <> 'liberado' OR v_r.liberacao_ate IS NULL
     OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_r.user_id AND pg_catalog.lower(u.email) = v_r.email_novo) THEN
    RETURN false;
  END IF;
  UPDATE private.brizu_resgates r SET liberacao_ate = pg_catalog.now() + interval '5 minutes' WHERE r.id = _id;
  DELETE FROM auth.refresh_tokens WHERE user_id = v_r.user_id::text;
  DELETE FROM auth.sessions WHERE user_id = v_r.user_id;
  DELETE FROM auth.mfa_factors WHERE user_id = v_r.user_id;
  -- entrar com o Google da caixa antiga, e o "esqueci a senha" que ela pediu na véspera
  DELETE FROM auth.identities WHERE user_id = v_r.user_id AND provider NOT IN ('email', 'phone');
  DELETE FROM auth.one_time_tokens WHERE user_id = v_r.user_id;
  DELETE FROM auth.flow_state WHERE user_id = v_r.user_id;
  UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change_token_current = '',
                        reauthentication_token = '' WHERE id = v_r.user_id;
  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = v_r.user_id;
  DELETE FROM private.brizu_codigos_de_recuperacao WHERE user_id = v_r.user_id;
  DELETE FROM public.user_passkeys WHERE user_id = v_r.user_id;
  DELETE FROM private.brizu_aparelhos WHERE user_id = v_r.user_id;
  DELETE FROM public.push_subscriptions WHERE user_id = v_r.user_id;
  DELETE FROM public.device_tokens WHERE user_id = v_r.user_id;
  UPDATE private.brizu_resgates r
     SET estado = 'concluido', encerrado_em = pg_catalog.now(), trava_ate = pg_catalog.now() + interval '72 hours', link_hash = NULL,
         link_a_enviar = false, liberacao_ate = NULL
   WHERE r.id = _id;
  PERFORM private.brizu_parar_avisos_do_resgate(_id);
  IF v_r.email_antigo IS NOT NULL THEN
    INSERT INTO private.brizu_resgate_avisos (resgate_id, rodada, canal, user_id, limite) VALUES (_id, 4, 'email_saiu', v_r.user_id, 12);
  END IF;
  -- as fichas voltam só agora, com a pessoa dentro. Guardada há mais de 12 meses, a lista já saiu
  IF EXISTS (SELECT 1 FROM private.brizu_conta_guardada g WHERE g.user_id = v_r.user_id) THEN
    PERFORM private.brizu_devolver_conta_guardada(v_r.user_id, v_r.motivo);
  END IF;
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, metadata)
  VALUES (NULL, 'resgate.concluido', v_r.user_id, pg_catalog.jsonb_build_object('resgate', _id));
  -- as outras donas e a plataforma: até quando o recebimento e a exportação ficam travados
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT x.u, 'resgate.concluido', pg_catalog.jsonb_build_object('papel', x.papel, 'trava_ate', pg_catalog.now() + interval '72 hours',
           'conta', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_r.user_id))
    FROM (SELECT DISTINCT l.dona AS u, 'socia' AS papel FROM private.brizu_lojas_e_donas(v_r.user_id) l WHERE l.dona <> v_r.user_id
          UNION SELECT DISTINCT p.user_id, 'plataforma' FROM public.user_roles p WHERE p.role::text = 'super_admin') x;
  RETURN true;
END;
$$;

-- ── a rotina de um minuto ───────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_tarefas_do_resgate()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_mensagens jsonb;
  v_links jsonb;
BEGIN
  DELETE FROM private.brizu_resgates r WHERE r.estado = 'a_confirmar' AND r.criado_em < pg_catalog.now() - interval '24 hours';
  -- pedido sem decisão ou link sem uso por 30 dias
  FOR v_id IN
    UPDATE private.brizu_resgates r
       SET estado = 'vencido', encerrado_em = pg_catalog.now(), link_hash = NULL, link_a_enviar = false, liberacao_ate = NULL
     WHERE (r.estado = 'pedido' AND r.criado_em < pg_catalog.now() - interval '30 days')
        OR (r.estado = 'liberado' AND r.libera_em < pg_catalog.now() - interval '30 days')
    RETURNING r.id
  LOOP
    PERFORM private.brizu_parar_avisos_do_resgate(v_id);
  END LOOP;
  -- o servidor caiu entre a troca no Auth e o fechamento
  FOR v_id IN SELECT r.id FROM private.brizu_resgates r JOIN auth.users u ON u.id = r.user_id
               WHERE r.estado = 'liberado' AND r.liberacao_ate < pg_catalog.now() AND pg_catalog.lower(u.email) = r.email_novo LOOP
    PERFORM public.brizu_fechar_resgate(v_id);
  END LOOP;
  -- quem confirmou saiu da super administração antes do fim: a confirmação cai, e a espera volta a ser a longa. Papel devolvido depois
  -- da confirmação (linha nova em user_roles) não a revive
  FOR v_id IN
    UPDATE private.brizu_resgates r
       SET confirmado_por = NULL, confirmado_em = NULL, libera_em = r.libera_sem_segunda, rodadas = least(r.rodadas, 2)
     WHERE r.estado = 'em_espera' AND r.confirmado_em IS NOT NULL
       AND NOT (private.brizu_plataforma_ativa(r.confirmado_por)
                AND EXISTS (SELECT 1 FROM public.user_roles p
                             WHERE p.user_id = r.confirmado_por AND p.role::text = 'super_admin' AND p.created_at <= r.confirmado_em))
    RETURNING r.id
  LOOP
    INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, metadata)
    SELECT NULL, 'resgate.confirmacao_caiu', r.user_id, pg_catalog.jsonb_build_object('resgate', r.id, 'libera_em', r.libera_em)
      FROM private.brizu_resgates r WHERE r.id = v_id;
    PERFORM private.brizu_parar_avisos_do_resgate(v_id);
    PERFORM private.brizu_avisar_resgate(r.id, r.rodadas) FROM private.brizu_resgates r WHERE r.id = v_id;
  END LOOP;
  -- 4º dia e véspera
  FOR v_id IN UPDATE private.brizu_resgates r SET rodadas = 2
               WHERE r.estado = 'em_espera' AND r.rodadas = 1 AND r.decidido_em < pg_catalog.now() - interval '3 days' RETURNING r.id LOOP
    PERFORM private.brizu_avisar_resgate(v_id, 2);
  END LOOP;
  FOR v_id IN UPDATE private.brizu_resgates r SET rodadas = 3
               WHERE r.estado = 'em_espera' AND r.rodadas = 2 AND r.libera_em < pg_catalog.now() + interval '48 hours'
                 AND r.libera_em > pg_catalog.now() RETURNING r.id LOOP
    PERFORM private.brizu_avisar_resgate(v_id, 3);
  END LOOP;
  UPDATE private.brizu_resgates r SET estado = 'liberado', link_a_enviar = true
   WHERE r.estado = 'em_espera' AND r.libera_em <= pg_catalog.now();

  -- três tentativas, e a tela da plataforma mostra a falha
  UPDATE private.brizu_resgate_avisos a SET estado = 'falhou'
   WHERE a.estado = 'pendente' AND a.aviso_id IS NULL AND a.canal IN ('telefone', 'aparelhos', 'email_saiu') AND a.tentativas >= a.limite
     AND a.reservado_ate < pg_catalog.now();
  WITH c AS (
    SELECT a.id FROM private.brizu_resgate_avisos a
     WHERE a.estado = 'pendente' AND a.canal IN ('telefone', 'aparelhos', 'email_saiu') AND a.tentativas < a.limite
       AND (a.reservado_ate IS NULL OR a.reservado_ate < pg_catalog.now())
     ORDER BY a.criado_em LIMIT 10 FOR UPDATE SKIP LOCKED
  ), u AS (
    UPDATE private.brizu_resgate_avisos a SET tentativas = a.tentativas + 1, reservado_ate = pg_catalog.now() + interval '5 minutes'
      FROM c WHERE a.id = c.id RETURNING a.*
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'canal', u.canal, 'resgate', u.resgate_id, 'conta', u.user_id,
           'telefone', CASE WHEN u.canal = 'telefone' THEN (SELECT x.phone FROM auth.users x WHERE x.id = u.user_id) END,
           'email', CASE WHEN u.canal = 'email_saiu' THEN r.email_antigo END,
           'libera_em', r.libera_em)), '[]'::jsonb)
    INTO v_mensagens FROM u JOIN private.brizu_resgates r ON r.id = u.resgate_id;

  WITH c AS (
    SELECT r.id FROM private.brizu_resgates r
     WHERE r.estado = 'liberado' AND r.link_a_enviar AND r.link_falhas < 5
       AND (r.link_reservado_ate IS NULL OR r.link_reservado_ate < pg_catalog.now())
     ORDER BY r.libera_em LIMIT 5 FOR UPDATE SKIP LOCKED
  ), u AS (
    UPDATE private.brizu_resgates r SET link_reservado_ate = pg_catalog.now() + interval '10 minutes', link_falhas = r.link_falhas + 1
      FROM c WHERE r.id = c.id RETURNING r.*
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'para', u.email_novo)), '[]'::jsonb) INTO v_links FROM u;
  RETURN pg_catalog.jsonb_build_object('mensagens', v_mensagens, 'links', v_links);
END;
$$;

CREATE FUNCTION public.brizu_registrar_mensagem_do_resgate(_id uuid, _enviada boolean)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_resgate_avisos a
     SET estado = CASE WHEN _enviada THEN 'enviado' WHEN a.tentativas >= a.limite THEN 'falhou' ELSE 'pendente' END
   WHERE a.id = _id AND a.estado = 'pendente';
$$;

-- grava o resumo ANTES de o e-mail sair; o link anterior deixa de valer
CREATE FUNCTION public.brizu_gravar_link_do_resgate(_id uuid, _link_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(pg_catalog.length(_link_hash), 0) < 32 THEN RAISE EXCEPTION 'resumo inválido' USING ERRCODE = '22023'; END IF;
  UPDATE private.brizu_resgates r SET link_hash = _link_hash, link_expira = pg_catalog.now() + interval '24 hours'
   WHERE r.id = _id AND r.estado = 'liberado' AND r.link_a_enviar AND r.link_reservado_ate > pg_catalog.now();
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.brizu_link_do_resgate_enviado(_id uuid, _link_hash text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_resgates r SET link_a_enviar = false, link_falhas = 0, link_reservado_ate = NULL, link_enviado_em = pg_catalog.now()
   WHERE r.id = _id AND r.estado = 'liberado' AND r.link_hash = _link_hash;
$$;

-- ── conta guardada por número parado (20261124003378) ───────────────────────────────────────────────────────────────────────────
-- pelo telefone inteiro, ou pelo nome da pessoa com o do estabelecimento. Sem agenda, pontos nem recibos
CREATE FUNCTION public.brizu_buscar_conta_guardada(_telefone text, _nome text, _estabelecimento text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_fone constant text := pg_catalog.regexp_replace(coalesce(_telefone, ''), '\D', '', 'g');
  v_nome constant text := pg_catalog.lower(pg_catalog.btrim(coalesce(_nome, '')));
  v_loja constant text := pg_catalog.lower(pg_catalog.btrim(coalesce(_estabelecimento, '')));
  v_lista jsonb;
BEGIN
  IF pg_catalog.length(v_fone) < 10 AND (pg_catalog.length(v_nome) < 3 OR pg_catalog.length(v_loja) < 3) THEN
    RAISE EXCEPTION 'Informe o telefone inteiro, ou o nome da pessoa e o do estabelecimento.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', a.user_id, 'nome', a.nome, 'tem_email', a.tem_email, 'telefone_final', pg_catalog.right(a.telefone, 2),
           'ultimo_uso', pg_catalog.to_char(private.brizu_ultimo_uso_da_conta(a.user_id) AT TIME ZONE 'America/Sao_Paulo', 'MM/YYYY'),
           'fichas', pg_catalog.cardinality(a.fichas))), '[]'::jsonb)
    INTO v_lista
    FROM (SELECT g.user_id, g.telefone, g.fichas,
                 EXISTS (SELECT 1 FROM auth.users u WHERE u.id = g.user_id AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$') AS tem_email,
                 pg_catalog.split_part(n.nome, ' ', 1)
                   || CASE WHEN n.nome ~ ' ' THEN ' ' || pg_catalog.left(pg_catalog.regexp_replace(n.nome, '^.* ', ''), 1) || '.' ELSE '' END AS nome
            FROM private.brizu_conta_guardada g
           CROSS JOIN LATERAL (SELECT pg_catalog.btrim(coalesce(
                                 nullif((SELECT p.full_name FROM public.profiles p WHERE p.id = g.user_id), ''),
                                 (SELECT c.name FROM public.clients c WHERE c.id = ANY (g.fichas) ORDER BY c.updated_at DESC LIMIT 1),
                                 'Sem nome')) AS nome) n
           WHERE CASE WHEN pg_catalog.length(v_fone) >= 10 THEN g.telefone IN (v_fone, '55' || v_fone)
                      ELSE EXISTS (SELECT 1 FROM public.clients c JOIN public.shops s ON s.id = c.shop_id
                                    WHERE c.id = ANY (g.fichas) AND pg_catalog.lower(c.name) = v_nome AND pg_catalog.lower(s.name) = v_loja) END
           ORDER BY g.guardada_em DESC LIMIT 10) a;
  -- a busca fica registrada, sem o que foi digitado
  INSERT INTO public.platform_audit_log (actor_id, action, metadata)
  VALUES (v_quem, 'conta.guardada_procurada', pg_catalog.jsonb_build_object(
    'por', CASE WHEN pg_catalog.length(v_fone) >= 10 THEN 'telefone' ELSE 'nome' END, 'achadas', pg_catalog.jsonb_array_length(v_lista)));
  RETURN v_lista;
END;
$$;

CREATE FUNCTION public.brizu_devolver_conta_pela_plataforma(_conta uuid, _conferido text[], _motivo text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_motivo constant text := private.brizu_exigir_motivo(_motivo);
  v_n integer;
BEGIN
  PERFORM private.brizu_exigir_lista(_conferido);
  -- o número não volta com a conta: sem e-mail, a pessoa ficaria sem por onde entrar
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _conta AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$') THEN
    RAISE EXCEPTION 'Esta conta não tem e-mail. Peça à pessoa que faça o pedido de recuperação com o telefone antigo.' USING ERRCODE = '22023';
  END IF;
  v_n := private.brizu_devolver_conta_guardada(_conta, v_motivo);
  INSERT INTO public.platform_audit_log (actor_id, action, target_user_id, reason, metadata)
  VALUES (v_quem, 'conta.guardada_devolvida_pela_tela', _conta, v_motivo, pg_catalog.jsonb_build_object('conferido', _conferido, 'fichas', v_n));
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados) VALUES (_conta, 'conta.guardada_devolvida', '{}'::jsonb);
  RETURN v_n;
END;
$$;

-- o prazo, na lista única (20261124003382): o decidido fica 6 meses, até a dona do Brizu definir outro prazo
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_resgates'', ''estado IN (''''concluido'''', ''''recusado'''', ''''cancelado'''', ''''vencido'''') AND coalesce(trava_ate, encerrado_em) < pg_catalog.now() - interval ''''6 months''''''),');

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.oid::regprocedure::text IN (
    'private.brizu_lojas_e_donas(uuid)', 'private.brizu_loja_travada_por_resgate(uuid)', 'private.brizu_recusa_por_resgate(uuid,text)',
    'private.brizu_recusa_credencial(uuid,text)', 'private.brizu_guarda_credencial()', 'private.brizu_guarda_identidade()', 'private.brizu_guarda_fator_no_resgate()',
    'private.brizu_guarda_loja_no_resgate()', 'private.brizu_canais_do_resgate(uuid)', 'private.brizu_resgate_sem_espera(uuid)', 'private.brizu_avisar_resgate(uuid,integer)',
    'private.brizu_parar_avisos_do_resgate(uuid)', 'private.brizu_exigir_plataforma()', 'private.brizu_exigir_motivo(text)',
    'private.brizu_exigir_lista(text[])', 'private.brizu_plataforma_ativa(uuid)', 'private.brizu_mascarar_email(text)', 'private.brizu_cancelar_resgate(uuid,uuid,text)')
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.brizu_loja_em_resgate(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_loja_em_resgate(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_lista_do_resgate() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_lista_do_resgate() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_gravar_lista_do_resgate(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_lista_do_resgate(text[]) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_resgates_da_plataforma() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_resgates_da_plataforma() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_aprovar_resgate(uuid, uuid, text[], text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aprovar_resgate(uuid, uuid, text[], text, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_confirmar_resgate(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_resgate(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_encerrar_resgate(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_encerrar_resgate(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_reenviar_link_do_resgate(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_reenviar_link_do_resgate(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_cancelar_resgate_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_resgate_da_conta(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_resgates_para_mim() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_resgates_para_mim() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_buscar_conta_guardada(text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_buscar_conta_guardada(text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_devolver_conta_pela_plataforma(uuid, text[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_conta_pela_plataforma(uuid, text[], text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_confirmar_pedido_de_resgate(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_pedido_de_resgate(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_cancelar_resgate_pelo_aviso(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_resgate_pelo_aviso(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_abrir_conclusao_do_resgate(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_conclusao_do_resgate(text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_fechar_resgate(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_fechar_resgate(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_tarefas_do_resgate() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_tarefas_do_resgate() TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_mensagem_do_resgate(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_mensagem_do_resgate(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_gravar_link_do_resgate(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_link_do_resgate(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_link_do_resgate_enviado(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_link_do_resgate_enviado(uuid, text) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
