-- Quem está só com o número não põe segundo fator nem chave na conta, e quem ficou trancado por um tem saída.
--
--   1. O Auth deixa qualquer sessão cadastrar um autenticador. Quem herdou o número ligava o dele e trancava a pessoa para fora. Agora o
--      banco recusa fator (de qualquer tipo), chave de acesso e código por e-mail em conta sem e-mail verdadeiro confirmado, e em conta
--      cujo e-mail foi posto por um aparelho a confirmar.
--   2. Aparelho a confirmar não põe e-mail na conta, nem esperando. Antes, sem sinal da pessoa por 90 dias, ele esperava 7 e punha.
--   3. E-mail posto num aparelho provado: as sessões a confirmar caem na mesma gravação. Sem isto, elas trocariam a senha no Auth.
--   4. "Não fui eu" tira os fatores e as chaves criados desde que o aparelho não confirmado chegou. Os de antes, e o fator conferido num
--      aparelho provado, ficam.
--   5. Cliente que não consegue usar o aplicativo nem os códigos: prova o e-mail, espera 7 dias, com aviso, e prova de novo. Quem está
--      dentro cancela; se há aplicativo de menos de 30 dias, só provando o e-mail. No meio, ninguém troca e-mail, senha nem telefone, nem
--      exclui a conta. Quem tem papel volta pelo resgate (20261124003445).
--   6. Pedido de resgate não é mais recusado por conta informada: cinco e-mails de um estranho calavam a pessoa todo dia. A tela da
--      plataforma junta os pedidos da mesma conta. O limite por caixa de e-mail fica, e o por internet e o captcha são do servidor.
--   7. Aparelho a confirmar não pede ao estabelecimento que apague a ficha, e a gestão não atende pedido de aparelho que perdeu a
--      confirmação: o histórico de outra pessoa sumiria sem volta.
-- Fator que já esteja nessas contas sai aqui, menos o conferido numa sessão provada.
-- Depois das 20261124003479, 20261124003497 e 20261124003513.
-- Prova: tests/sql/fator-so-de-quem-provou.sql. Roteiro: item 1.278.
-- Rollback: docs/deploy/rollback/20261124003538-desfaz-fator-so-de-quem-provou.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── quem pode ganhar um fator ou uma chave ───────────────────────────────────────────────
CREATE FUNCTION private.brizu_recusa_fator_novo(_usuario uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM auth.users u
                      WHERE u.id = _usuario AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
                        AND coalesce(u.email, '') <> '' AND u.email !~* '@dz23\.local$') THEN 'email_nao_confirmado'
    -- o e-mail não veio de um aparelho provado: a pessoa de antes ainda pode voltar, e o fator a trancaria
    WHEN EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario AND c.livre_desde IS NULL) THEN 'aparelho_a_confirmar'
  END;
$$;
COMMENT ON FUNCTION private.brizu_recusa_fator_novo(uuid) IS
  'Brizu 3538: por que esta conta não pode ganhar segundo fator nem chave de acesso agora, ou nulo.';

CREATE FUNCTION private.brizu_guarda_fator_novo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_motivo text;
BEGIN
  -- só auth.mfa_factors chega aqui por UPDATE: o Auth regrava o fator a cada uso, e o que importa é passar a valer ou mudar de conta
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id = OLD.user_id AND (NEW.status::text <> 'verified' OR OLD.status::text = 'verified') THEN RETURN NEW; END IF;
  END IF;
  v_motivo := coalesce(private.brizu_recusa_credencial(NEW.user_id, 'segundo_fator'), private.brizu_recusa_fator_novo(NEW.user_id));
  IF v_motivo IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = v_motivo;
  END IF;
  RETURN NEW;
END;
$$;

-- nada entra entre a limpeza e os gatilhos
LOCK TABLE auth.mfa_factors IN SHARE ROW EXCLUSIVE MODE;
-- sai o fator de conta sem e-mail verdadeiro, e o de conta cujo e-mail veio de aparelho a confirmar. Neste caso fica o que foi conferido numa
-- sessão provada: é da pessoa
CREATE TEMP TABLE brizu_fatores_que_saem ON COMMIT DROP AS
SELECT f.id, f.user_id
  FROM auth.mfa_factors f
 CROSS JOIN LATERAL (SELECT private.brizu_recusa_fator_novo(f.user_id) AS motivo) r
 WHERE r.motivo = 'email_nao_confirmado'
    OR (r.motivo = 'aparelho_a_confirmar'
        AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = f.user_id AND s.factor_id = f.id
                           AND private.brizu_sessao_da_conta_ve_desde(s.user_id, s.id::text) = '-infinity'));
-- tirar o fator derruba as sessões que não passaram por ele (20261124003414): a da pessoa, que ele trancava, fica. Se sobra outro fator,
-- ela continua devendo esse
INSERT INTO private.brizu_sessao_confirmada (session_id, user_id, meio)
SELECT s.id, s.user_id, 'recuperacao' FROM auth.sessions s
 WHERE EXISTS (SELECT 1 FROM brizu_fatores_que_saem x WHERE x.user_id = s.user_id)
   AND NOT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = s.user_id AND f.status = 'verified'
                      AND f.id NOT IN (SELECT x.id FROM brizu_fatores_que_saem x))
   AND private.brizu_sessao_da_conta_ve_desde(s.user_id, s.id::text) = '-infinity'
ON CONFLICT (session_id) DO NOTHING;
DELETE FROM auth.mfa_factors f WHERE f.id IN (SELECT x.id FROM brizu_fatores_que_saem x);
CREATE TRIGGER aa_brizu_guarda_fator_novo BEFORE INSERT OR UPDATE OF status, user_id ON auth.mfa_factors
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_novo();
CREATE TRIGGER ab_brizu_guarda_fator_novo BEFORE INSERT ON public.user_passkeys
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_novo();
CREATE TRIGGER ab_brizu_guarda_fator_novo BEFORE INSERT ON private.brizu_segundo_fator_email
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_fator_novo();

-- a tela pergunta antes de oferecer
CREATE FUNCTION public.brizu_recusa_do_segundo_fator(_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.brizu_recusa_fator_novo(_user_id);
$$;
COMMENT ON FUNCTION public.brizu_recusa_do_segundo_fator(uuid) IS
  'Brizu 3538: por que esta conta não pode ligar o segundo fator nem criar chave de acesso, ou nulo. Só o servidor.';

-- ── o primeiro e-mail ────────────────────────────────────────────────────────────────────
-- a da 20261124003479 e, junto, a queda das sessões a confirmar
CREATE OR REPLACE FUNCTION private.brizu_primeiro_email_da_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_provado constant boolean :=
    EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
              JOIN private.brizu_aparelhos a ON a.user_id = p.user_id AND a.segredo_hash = p.aparelho_hash
             WHERE p.user_id = NEW.id AND p.acao = 'email' AND p.liberacao_ate > pg_catalog.now() AND a.provado_em IS NOT NULL)
    OR EXISTS (SELECT 1 FROM private.brizu_resgates r
                WHERE r.user_id = NEW.id AND r.estado = 'liberado' AND r.liberacao_ate > pg_catalog.now());
  v_caem uuid[];
BEGIN
  INSERT INTO private.brizu_contas_por_aparelho AS c (user_id) VALUES (NEW.id)
  ON CONFLICT (user_id) DO UPDATE SET livre_desde = NULL;
  IF v_provado THEN
    -- ainda com a regra ligada: daqui em diante a conta tem senha e e-mail, e quem entrou só pelo número os trocaria
    SELECT pg_catalog.array_agg(s.id) INTO v_caem FROM auth.sessions s
     WHERE s.user_id = NEW.id AND private.brizu_sessao_da_conta_ve_desde(NEW.id, s.id::text) <> '-infinity';
    DELETE FROM auth.refresh_tokens t WHERE t.session_id = ANY (v_caem);
    DELETE FROM auth.sessions s WHERE s.id = ANY (v_caem);
    UPDATE private.brizu_contas_por_aparelho SET livre_desde = pg_catalog.clock_timestamp() WHERE user_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3538: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- ── "Não fui eu" ─────────────────────────────────────────────────────────────────────────
SELECT pg_temp.trocar(
  'private.brizu_so_este_aparelho(uuid,text,text)',
  '  v_fone text;
BEGIN',
  '  v_fone text;
  -- quando chegou o primeiro que ninguém confirmou, tenha ele se apresentado ou só aberto sessão. Sem rastro dele, tudo cai
  v_desde constant timestamptz := coalesce(least(
    (SELECT min(a.estreia) FROM private.brizu_aparelhos a WHERE a.user_id = _conta AND a.provado_em IS NULL),
    (SELECT min(s.created_at) FROM auth.sessions s
      WHERE s.user_id = _conta AND private.brizu_sessao_da_conta_ve_desde(_conta, s.id::text) <> ''-infinity'')), ''-infinity'');
BEGIN');
SELECT pg_temp.trocar(
  'private.brizu_so_este_aparelho(uuid,text,text)',
  '  -- as chaves de acesso podem ser de quem entrou: caem, e a tela avisa antes
  DELETE FROM public.user_passkeys WHERE user_id = _conta;',
  '  -- chave e segundo fator criados desde então podem ser de quem entrou: caem, e a tela avisa antes. Os de antes são da pessoa
  DELETE FROM public.user_passkeys WHERE user_id = _conta AND created_at >= v_desde;
  -- sem a confirmação, tirar o fator derrubaria também esta sessão (20261124003414)
  PERFORM private.brizu_gravar_confirmacao(_conta, _sessao::uuid, ''recuperacao'');
  -- o Auth guarda na sessão o fator que ela conferiu
  DELETE FROM auth.mfa_factors f WHERE f.user_id = _conta AND f.created_at >= v_desde
     AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = _conta AND s.factor_id = f.id
                        AND private.brizu_sessao_da_conta_ve_desde(_conta, s.id::text) = ''-infinity'');
  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = _conta AND ativado_em >= v_desde;
  DELETE FROM private.brizu_codigos_de_recuperacao WHERE user_id = _conta AND criado_em >= v_desde;');

-- ── aparelho a confirmar não põe e-mail ──────────────────────────────────────────────────
SELECT pg_temp.trocar(
  'public.brizu_liberar_pelo_numero(uuid,text,text)',
  '  IF NOT v_provado AND (_acao = ''exclusao'' OR EXISTS (
       SELECT 1 FROM private.brizu_aparelhos o
         LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
         LEFT JOIN auth.sessions s ON s.id = x.session_id
        WHERE o.user_id = _user_id AND o.provado_em IS NOT NULL
          -- a sessão aberta há meses se renova sem apresentar o aparelho de novo
          AND greatest(o.visto_em, s.updated_at) > pg_catalog.now() - interval ''90 days'')) THEN',
  '  IF NOT v_provado THEN');
-- quem já esperava também não põe
DELETE FROM private.brizu_pedidos_do_numero p
 WHERE p.acao = 'email' AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos a
                                         WHERE a.user_id = p.user_id AND a.segredo_hash = p.aparelho_hash AND a.provado_em IS NOT NULL);

-- ── o limite do pedido de resgate ────────────────────────────────────────────────────────
SELECT pg_temp.trocar(
  'public.brizu_abrir_pedido_de_resgate(uuid,text,text,text,text,text)',
  '  -- por conta informada e por caixa de e-mail: conta o que foi escrito, nunca diz se existe
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(''brizu-resgate:'' || v_informado, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
       WHERE r.informado = v_informado AND r.criado_em > pg_catalog.now() - interval ''24 hours'') >= 5
     OR (SELECT count(*) FROM private.brizu_resgates r
          WHERE',
  '  -- por caixa de e-mail. Por conta informada, não: os pedidos de um estranho calariam a pessoa
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(''brizu-resgate:'' || v_novo, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
          WHERE');

-- ── a saída de quem ficou sem o aplicativo ───────────────────────────────────────────────
CREATE TABLE private.brizu_saidas_do_segundo_fator (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  pedido_em timestamptz NOT NULL DEFAULT now(),
  libera_em timestamptz NOT NULL,
  -- algum aplicativo ligado há menos de 30 dias no dia do pedido: pode ser de quem invadiu, e cancelar exige o e-mail
  fator_recente boolean NOT NULL
);
ALTER TABLE private.brizu_saidas_do_segundo_fator ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_saidas_do_segundo_fator FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_saidas_do_segundo_fator IS
  'Brizu 3538: cliente que provou o e-mail e espera 7 dias para entrar sem o aplicativo autenticador.';

-- cliente com aplicativo ligado e e-mail certo. Quem tem papel em estabelecimento ou na plataforma tem o resgate, com conferência
CREATE FUNCTION private.brizu_saida_serve(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(public.brizu_segundo_fator_da_conta(_user_id) = 'aplicativo'
    AND NOT private.brizu_conta_tem_papel(_user_id)
    AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _user_id AND r.role::text = 'super_admin')
    AND private.brizu_recusa_credencial(_user_id, 'segundo_fator') IS NULL
    AND EXISTS (SELECT 1 FROM auth.users u
                 WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$'), false);
$$;

CREATE FUNCTION public.brizu_saida_do_segundo_fator(_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'serve', private.brizu_saida_serve(_user_id),
    'pedido', (SELECT pg_catalog.jsonb_build_object('libera_em', p.libera_em, 'pronta', p.libera_em <= pg_catalog.now(), 'fator_recente', p.fator_recente)
                 FROM private.brizu_saidas_do_segundo_fator p
                WHERE p.user_id = _user_id AND p.libera_em > pg_catalog.now() - interval '7 days'));
$$;
COMMENT ON FUNCTION public.brizu_saida_do_segundo_fator(uuid) IS
  'Brizu 3538: se a conta pode pedir para entrar sem o aplicativo, e o pedido em andamento. Só o servidor.';

-- o servidor já conferiu o código do e-mail
CREATE FUNCTION public.brizu_pedir_saida_do_segundo_fator(_user_id uuid, _sessao uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_libera timestamptz;
  v_recente boolean;
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  IF NOT private.brizu_saida_serve(_user_id) OR NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = _sessao AND s.user_id = _user_id) THEN
    RETURN NULL;
  END IF;
  -- pedir de novo não recomeça a espera
  SELECT p.libera_em INTO v_libera FROM private.brizu_saidas_do_segundo_fator p
   WHERE p.user_id = _user_id AND p.libera_em > pg_catalog.now() - interval '7 days';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('libera_em', v_libera, 'novo', false);
  END IF;
  SELECT max(f.created_at) > pg_catalog.now() - interval '30 days' INTO v_recente
    FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = 'verified';
  v_libera := pg_catalog.now() + interval '7 days';
  INSERT INTO private.brizu_saidas_do_segundo_fator AS p (user_id, libera_em, fator_recente) VALUES (_user_id, v_libera, v_recente)
  ON CONFLICT (user_id) DO UPDATE SET pedido_em = pg_catalog.now(), libera_em = EXCLUDED.libera_em, fator_recente = EXCLUDED.fator_recente;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  VALUES (_user_id, 'conta.saida_do_fator', pg_catalog.jsonb_build_object('passo', 'pedida', 'libera_em', v_libera));
  INSERT INTO public.platform_audit_log (action, target_user_id, metadata)
  VALUES ('conta.saida_do_fator_pedida', _user_id, pg_catalog.jsonb_build_object('libera_em', v_libera, 'fator_recente', v_recente));
  RETURN pg_catalog.jsonb_build_object('libera_em', v_libera, 'novo', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_pedir_saida_do_segundo_fator(uuid, uuid) IS
  'Brizu 3538: começa a espera de 7 dias para entrar sem o aplicativo. Só o servidor, depois do código do e-mail.';

-- passada a espera, e com o e-mail provado de novo. Vale por 7 dias
CREATE FUNCTION public.brizu_concluir_saida_do_segundo_fator(_user_id uuid, _sessao uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  IF NOT private.brizu_saida_serve(_user_id)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_saidas_do_segundo_fator p
                     WHERE p.user_id = _user_id AND p.libera_em <= pg_catalog.now() AND p.libera_em > pg_catalog.now() - interval '7 days')
     -- sem a confirmação, tirar o fator derrubaria esta sessão junto com as outras
     OR NOT private.brizu_gravar_confirmacao(_user_id, _sessao, 'recuperacao') THEN
    RETURN false;
  END IF;
  DELETE FROM auth.refresh_tokens t WHERE t.user_id = _user_id::text AND t.session_id IS DISTINCT FROM _sessao;
  DELETE FROM auth.sessions s WHERE s.user_id = _user_id AND s.id <> _sessao;
  DELETE FROM auth.mfa_factors f WHERE f.user_id = _user_id;
  DELETE FROM private.brizu_codigos_de_recuperacao c WHERE c.user_id = _user_id;
  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  VALUES (_user_id, 'conta.saida_do_fator', pg_catalog.jsonb_build_object('passo', 'concluida'));
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id) VALUES ('conta.saida_do_fator_concluida', _user_id, _user_id);
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_concluir_saida_do_segundo_fator(uuid, uuid) IS
  'Brizu 3538: passada a espera, tira o aplicativo e os outros aparelhos. Só o servidor, depois do código do e-mail.';

-- quem está dentro da conta: o servidor só chama com a sessão inteira
CREATE FUNCTION public.brizu_cancelar_saida_do_segundo_fator(_user_id uuid, _provou_email boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recente boolean;
  v_libera timestamptz;
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  SELECT p.fator_recente, p.libera_em INTO v_recente, v_libera FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  IF NOT FOUND THEN RETURN 'nao_ha'; END IF;
  IF v_recente AND _provou_email IS NOT TRUE THEN RETURN 'confirme_o_email'; END IF;
  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  VALUES (_user_id, 'conta.saida_do_fator', pg_catalog.jsonb_build_object('passo', 'cancelada'));
  -- a plataforma vê quem cancelou sem provar o e-mail: pode ter sido quem invadiu
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, metadata)
  VALUES ('conta.saida_do_fator_cancelada', _user_id, _user_id,
          pg_catalog.jsonb_build_object('libera_em', v_libera, 'provou_email', _provou_email IS TRUE));
  RETURN 'cancelada';
END;
$$;
COMMENT ON FUNCTION public.brizu_cancelar_saida_do_segundo_fator(uuid, boolean) IS
  'Brizu 3538: quem está dentro da conta cancela o pedido de entrar sem o aplicativo. Só o servidor.';

-- enquanto o pedido corre, quem está dentro não muda por onde a pessoa volta, e quem pediu também não
CREATE FUNCTION private.brizu_recusa_por_saida(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'pg_catalog'
AS $$
  SELECT 'saida_do_fator_em_andamento'
    FROM private.brizu_saidas_do_segundo_fator p
   WHERE p.user_id = _usuario AND p.libera_em > now() - interval '7 days'
     AND _mudanca IN ('senha', 'email', 'telefone', 'identidade', 'exclusao');
$$;
SELECT pg_temp.trocar(
  'private.brizu_recusa_credencial(uuid,text)',
  ' /* [encaixe:motivo] */',
  ', private.brizu_recusa_por_saida(_usuario, _mudanca) /* [encaixe:motivo] */');

-- ── a exclusão pedida ao estabelecimento ─────────────────────────────────────────────────
CREATE TABLE private.brizu_pedidos_por_aparelho (
  pedido_id uuid PRIMARY KEY REFERENCES public.lgpd_pedidos_titular (id) ON DELETE CASCADE,
  -- sem chave estrangeira: o aparelho que saiu da conta é o que faz o pedido parar
  aparelho_id uuid NOT NULL
);
ALTER TABLE private.brizu_pedidos_por_aparelho ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_pedidos_por_aparelho FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_pedidos_por_aparelho IS
  'Brizu 3538: de que aparelho veio o pedido de exclusão, em conta que tem o corte por aparelho.';

-- provado, ou com esta ficha aberta pela gerência (20261124003497)
CREATE FUNCTION private.brizu_aparelho_vale_na_ficha(_aparelho uuid, _client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_aparelhos a
                  WHERE a.id = _aparelho
                    AND (a.provado_em IS NOT NULL
                         OR EXISTS (SELECT 1 FROM private.brizu_fichas_do_aparelho f WHERE f.aparelho_id = a.id AND f.client_id = _client)));
$$;

-- a de antes vira o miolo, e o servidor passa a dizer de que sessão vem o pedido
ALTER FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.lgpd_pedir_exclusao_na_loja(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.lgpd_pedir_exclusao_na_loja(_user_id uuid, _client_id uuid, _sessao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_aparelho uuid;
  v_r jsonb;
BEGIN
  -- a mesma primeira trava do miolo: "Não fui eu" e a volta da confirmação esperam, ou são vistos aqui
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR KEY SHARE;
  SELECT a.id INTO v_aparelho
    FROM private.brizu_sessoes_do_aparelho x
    JOIN private.brizu_aparelhos a ON a.user_id = x.user_id AND a.segredo_hash = x.segredo_hash
   WHERE x.user_id = _user_id AND x.session_id::text = _sessao;
  -- a mesma resposta para toda ficha: não conta se há registro de antes
  IF private.brizu_sessao_da_conta_ve_desde(_user_id, _sessao) <> '-infinity'
     AND private.brizu_aparelho_vale_na_ficha(v_aparelho, _client_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'confirme_o_aparelho');
  END IF;
  v_r := private.lgpd_pedir_exclusao_na_loja(_user_id, _client_id);
  IF v_r ->> 'situacao' = 'criado' AND v_aparelho IS NOT NULL
     AND (private.brizu_conta_so_de_whatsapp(_user_id)
          OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _user_id)) THEN
    INSERT INTO private.brizu_pedidos_por_aparelho (pedido_id, aparelho_id) VALUES ((v_r ->> 'id')::uuid, v_aparelho);
  END IF;
  RETURN v_r;
END;
$$;
COMMENT ON FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid, text) IS
  'Brizu 3538: pedido de exclusão ao estabelecimento. Aparelho a confirmar não pede. Só o servidor.';

SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  '  -- o pedido primeiro: limpar a conta da ficha',
  '  -- quem pediu perdeu a confirmação do aparelho: a ficha pode ser de outra pessoa (20261124003538)
  IF EXISTS (SELECT 1 FROM private.brizu_pedidos_por_aparelho x
              WHERE x.pedido_id = _pedido_id AND NOT private.brizu_aparelho_vale_na_ficha(x.aparelho_id, v_ficha.id)) THEN
    RETURN pg_catalog.jsonb_build_object(''situacao'', ''aparelho_sem_confirmacao'');
  END IF;

  -- o pedido primeiro: limpar a conta da ficha');

-- os prazos, na lista única (20261124003382)
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_saidas_do_segundo_fator'', ''libera_em < pg_catalog.now() - interval ''''7 days''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

REVOKE ALL ON FUNCTION private.brizu_recusa_fator_novo(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_guarda_fator_novo() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_recusa_por_saida(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_aparelho_vale_na_ficha(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_pedir_exclusao_na_loja(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION private.brizu_saida_serve(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_recusa_do_segundo_fator(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_saida_do_segundo_fator(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_pedir_saida_do_segundo_fator(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_concluir_saida_do_segundo_fator(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_cancelar_saida_do_segundo_fator(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_recusa_do_segundo_fator(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_saida_do_segundo_fator(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_saida_do_segundo_fator(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_concluir_saida_do_segundo_fator(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_saida_do_segundo_fator(uuid, boolean) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
