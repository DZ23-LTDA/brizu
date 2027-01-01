-- Quem herda um número de WhatsApp não leva a conta de quem o usava antes.
--
--   1. Conta com e-mail verdadeiro: o código do WhatsApp só basta no aparelho que a conta já usou nos últimos 90 dias. Em
--      aparelho novo, o servidor pede também o código do e-mail (brizu_entrada_whatsapp, brizu_confirmar_entrada).
--   2. "Este e-mail não é meu": o número sai da conta antiga, que fica inteira e entra pelo e-mail, e quem está com o número
--      começa uma conta vazia (brizu_comecar_conta_vazia). Até 2 vezes por número em 30 dias, com registro.
--   3. Conta só de WhatsApp: pôr o primeiro e-mail ou excluir a conta é na hora no aparelho mais antigo dela; em outro, espera
--      7 dias, e o mais antigo responde "fui eu" (libera) ou "não fui eu" (tira o número e encerra as outras sessões).
--   4. Número que saiu de uma conta: nenhuma mensagem automática vai a ele pelas fichas antigas até o estabelecimento
--      confirmar ou trocar o telefone (brizu_numero_recebe). Resposta a quem escreve continua.
--   5. Trava no banco para quem fala direto com o Auth: motivo brizu_recusa_por_numero, no contrato da 20261124003445.
-- Limite conhecido: quem herda o número de uma conta só de WhatsApp ainda a VÊ antes dos 90 dias da 20261124003378.
-- Depois das 20261124003378, 20261124003434 e 20261124003445.
-- Prova: tests/sql/segunda-barreira-do-numero.sql. Roteiro: item 1.187.
-- Rollback: docs/deploy/rollback/20261124003447-desfaz-segunda-barreira-do-numero.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── tabelas ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE private.brizu_ficha_numero ADD COLUMN saiu_em timestamptz;
CREATE INDEX brizu_ficha_numero_saiu ON private.brizu_ficha_numero (client_id) WHERE saiu_em IS NOT NULL;

CREATE TABLE private.brizu_entradas_a_confirmar (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  telefone text NOT NULL,
  codigo_hash text NOT NULL,
  tentativas integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX brizu_entradas_a_confirmar_conta ON private.brizu_entradas_a_confirmar (user_id);
REVOKE ALL ON TABLE private.brizu_entradas_a_confirmar FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_entradas_a_confirmar IS
  'Brizu 3447: entradas pelo WhatsApp à espera do código do e-mail. Uso único, 10 minutos, 5 tentativas.';

CREATE TABLE private.brizu_numeros_soltos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  telefone text NOT NULL,
  motivo text NOT NULL CHECK (motivo IN ('email_nao_e_meu', 'nao_fui_eu')),
  solto_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_numeros_soltos_conta ON private.brizu_numeros_soltos (user_id);
CREATE INDEX brizu_numeros_soltos_telefone ON private.brizu_numeros_soltos (telefone, solto_em);
REVOKE ALL ON TABLE private.brizu_numeros_soltos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_numeros_soltos IS
  'Brizu 3447: números que saíram de uma conta. Conta o limite por número e diz à pessoa por que o telefone sumiu.';

CREATE TABLE private.brizu_pedidos_do_numero (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  acao text NOT NULL CHECK (acao IN ('email', 'exclusao')),
  aparelho_hash text NOT NULL,
  pedido_em timestamptz NOT NULL DEFAULT now(),
  libera_em timestamptz NOT NULL,
  -- a troca no Auth é outra conexão: vale por 5 minutos, só para esta ação
  liberacao_ate timestamptz
);
REVOKE ALL ON TABLE private.brizu_pedidos_do_numero FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_pedidos_do_numero IS
  'Brizu 3447: conta só de WhatsApp que pediu e-mail ou exclusão, a espera de 7 dias e a liberação de 5 minutos.';

-- ── peças ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_hash_do_aparelho(_segredo text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  -- o mesmo resumo da 20261124003434; segredo ausente ou torto não é aparelho nenhum
  SELECT CASE WHEN _segredo ~ '^[0-9a-f]{64}$'
              THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(_segredo, 'UTF8')), 'hex') END;
$$;

CREATE FUNCTION private.brizu_conta_so_de_whatsapp(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email ~* '^wa_.*@dz23\.local$');
$$;

-- a conta ficou sem número, sem e-mail e sem chave: só a sessão aberta a mantém
CREATE FUNCTION private.brizu_conta_sem_porta(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _user_id AND u.email ~* '^wa_guardada_.*@dz23\.local$'
                    AND u.phone_confirmed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.user_id = _user_id);
$$;

-- o número sai da conta, e o que era dela não vai mais para ele. Quem chama já prendeu a conta
CREATE FUNCTION private.brizu_soltar_numero(_conta uuid, _fone text, _motivo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_nacional constant text := private.brizu_cadastro_fone_nacional(_fone);
  v_novo constant text := 'wa_guardada_' || _conta || '@dz23.local';
  v_n integer;
BEGIN
  -- as fichas da conta, e as que o estabelecimento abriu com este número sem conta: todas são de quem o usava até hoje
  INSERT INTO private.brizu_ficha_numero AS n (client_id, trocado_em, saiu_em)
  SELECT c.id, pg_catalog.now(), pg_catalog.now()
    FROM public.clients c
   WHERE private.brizu_cadastro_fone_nacional(c.phone) = v_nacional AND c.anonimizada_em IS NULL
     AND (coalesce(c.auth_user_id, c.user_id) IS NULL OR _conta IN (c.auth_user_id, c.user_id))
  ON CONFLICT (client_id) DO UPDATE SET trocado_em = EXCLUDED.trocado_em, saiu_em = EXCLUDED.saiu_em;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- o endereço interno sai junto: com ele, a conta nova do mesmo número não nasceria (20261124003378)
  UPDATE auth.identities i
     SET identity_data = pg_catalog.jsonb_set(i.identity_data, '{email}', pg_catalog.to_jsonb(v_novo))
   WHERE i.user_id = _conta AND i.identity_data ->> 'email' = 'wa_' || _fone || '@dz23.local';
  UPDATE auth.users u
     SET phone = NULL, phone_confirmed_at = NULL, updated_at = pg_catalog.now(),
         email = CASE WHEN u.email = 'wa_' || _fone || '@dz23.local' THEN v_novo ELSE u.email END
   WHERE u.id = _conta;
  UPDATE public.profiles p SET phone = NULL
   WHERE p.id = _conta AND private.brizu_cadastro_fone_nacional(p.phone) = v_nacional;
  DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = _conta AND canal = 'phone';
  DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = _conta AND canal = 'phone';
  DELETE FROM private.brizu_entradas_a_confirmar WHERE user_id = _conta;

  INSERT INTO private.brizu_numeros_soltos (user_id, telefone, motivo) VALUES (_conta, _fone, _motivo);
  INSERT INTO public.platform_audit_log (action, target_user_id, metadata)
  VALUES ('conta.numero_solto', _conta, pg_catalog.jsonb_build_object('motivo', _motivo, 'fichas', v_n));
  -- conta sem e-mail verdadeiro sai da fila sem destino: ela lê a faixa do app
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  VALUES (_conta, 'conta.numero_saiu', pg_catalog.jsonb_build_object('motivo', _motivo));
END;
$$;

-- ── a entrada pelo WhatsApp ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- depois do código do WhatsApp certo. 'abre' = o e-mail da conta que entra; 'confirma' = falta o código do e-mail
CREATE FUNCTION public.brizu_entrada_whatsapp(_fone text, _segredo text, _pedido uuid, _codigo_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta uuid;
  v_email text;
BEGIN
  IF _fone IS NULL OR _fone !~ '^[0-9]{8,15}$' OR _pedido IS NULL OR coalesce(_codigo_hash, '') = '' THEN
    RAISE EXCEPTION 'entrada inválida' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-entrada-whatsapp:' || _fone, 0));
  v_conta := private.brizu_conta_da_entrada_whatsapp(_fone);
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_conta FOR UPDATE OF u;
  -- sem conta, ou só de WhatsApp: a regra dos 90 dias (20261124003378). Com papel: quem recusa é a confirmação do telefone
  IF v_email IS NULL OR v_email ~* '@dz23\.local$' OR private.brizu_conta_tem_papel(v_conta) THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'abre', 'email', public.brizu_conta_do_whatsapp(_fone));
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_aparelhos a
              WHERE a.user_id = v_conta AND a.segredo_hash = private.brizu_hash_do_aparelho(_segredo)
                AND a.visto_em > pg_catalog.now() - interval '90 days') THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'abre', 'email', v_email);
  END IF;
  INSERT INTO private.brizu_entradas_a_confirmar (id, user_id, telefone, codigo_hash) VALUES (_pedido, v_conta, _fone, _codigo_hash);
  RETURN pg_catalog.jsonb_build_object('situacao', 'confirma', 'email', v_email, 'conta', v_conta);
END;
$$;
COMMENT ON FUNCTION public.brizu_entrada_whatsapp(text, text, uuid, text) IS
  'Brizu 3447: que conta o código deste número abre, e se falta o código do e-mail. Só o servidor.';

CREATE FUNCTION public.brizu_confirmar_entrada(_pedido uuid, _codigo_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e private.brizu_entradas_a_confirmar%ROWTYPE;
  v_email text;
BEGIN
  UPDATE private.brizu_entradas_a_confirmar e SET tentativas = e.tentativas + 1
   WHERE e.id = _pedido AND e.tentativas < 5 AND e.expira_em > pg_catalog.now()
  RETURNING * INTO v_e;
  IF NOT FOUND OR v_e.codigo_hash IS DISTINCT FROM _codigo_hash THEN RETURN NULL; END IF;
  DELETE FROM private.brizu_entradas_a_confirmar WHERE id = _pedido;
  -- a conta ainda é a deste número
  SELECT u.email INTO v_email FROM auth.users u
   WHERE u.id = v_e.user_id AND u.id = private.brizu_conta_da_entrada_whatsapp(v_e.telefone);
  IF v_email IS NULL THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('email', v_email, 'telefone', v_e.telefone);
END;
$$;
COMMENT ON FUNCTION public.brizu_confirmar_entrada(uuid, text) IS
  'Brizu 3447: confere o código do e-mail de uma entrada pelo WhatsApp, uma vez. Só o servidor.';

-- "este e-mail não é meu": 'limite' quando o número já saiu de duas contas em 30 dias; NULL quando o pedido não vale mais
CREATE FUNCTION public.brizu_comecar_conta_vazia(_pedido uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e private.brizu_entradas_a_confirmar%ROWTYPE;
BEGIN
  SELECT * INTO v_e FROM private.brizu_entradas_a_confirmar e WHERE e.id = _pedido AND e.expira_em > pg_catalog.now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-entrada-whatsapp:' || v_e.telefone, 0));
  PERFORM 1 FROM auth.users u WHERE u.id = v_e.user_id FOR UPDATE;
  -- dois cliques: só o primeiro ainda acha o pedido e a conta com o número
  DELETE FROM private.brizu_entradas_a_confirmar WHERE id = _pedido;
  IF NOT FOUND OR private.brizu_conta_da_entrada_whatsapp(v_e.telefone) IS DISTINCT FROM v_e.user_id
     OR private.brizu_conta_tem_papel(v_e.user_id) THEN
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM private.brizu_numeros_soltos s
       WHERE s.telefone = v_e.telefone AND s.solto_em > pg_catalog.now() - interval '30 days') >= 2 THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'limite');
  END IF;
  PERFORM private.brizu_soltar_numero(v_e.user_id, v_e.telefone, 'email_nao_e_meu');
  RETURN pg_catalog.jsonb_build_object('situacao', 'solto', 'telefone', v_e.telefone, 'conta', v_e.user_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_comecar_conta_vazia(uuid) IS
  'Brizu 3447: tira o número da conta de e-mail, para quem está com ele começar uma vazia. Só o servidor.';

-- ── conta só de WhatsApp: primeiro e-mail e exclusão ────────────────────────────────────────────────────────────────────────────
-- NULL = liberado por 5 minutos; senão, até quando esperar e se o pedido é novo. Na hora só no aparelho mais antigo dos usados em 90 dias, e desde que
-- a conta tenha nascido nele ou ele a use há mais de 7 dias: quem acabou de herdar o número é sempre o mais novo
CREATE FUNCTION public.brizu_liberar_pelo_numero(_user_id uuid, _segredo text, _acao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash constant text := private.brizu_hash_do_aparelho(_segredo);
  v_email text;
  v_nascida timestamptz;
  v_estreia timestamptz;
  v_libera timestamptz;
  v_novo boolean := false;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('email', 'exclusao') THEN
    RAISE EXCEPTION 'ação inválida' USING ERRCODE = '22023';
  END IF;
  SELECT u.created_at, u.email INTO v_nascida, v_email FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL FOR UPDATE;
  -- conta com e-mail não tem espera; a já excluída também não: a nova tentativa só fecha o pedido
  IF NOT private.brizu_conta_so_de_whatsapp(_user_id) THEN RETURN NULL; END IF;
  SELECT a.estreia INTO v_estreia FROM private.brizu_aparelhos a WHERE a.user_id = _user_id AND a.segredo_hash = v_hash;
  IF v_estreia IS NULL THEN
    RAISE EXCEPTION 'aparelho_desconhecido' USING ERRCODE = '42501';
  END IF;

  -- sem o número, não há mais quem o herde: quem está dentro põe o e-mail na hora
  IF v_email ~* '^wa_guardada_'
     OR (v_nascida >= v_estreia - interval '1 hour' OR v_estreia < pg_catalog.now() - interval '7 days')
     AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos o
                      WHERE o.user_id = _user_id AND o.segredo_hash <> v_hash AND o.estreia <= v_estreia
                        AND o.visto_em > pg_catalog.now() - interval '90 days') THEN
    v_libera := pg_catalog.now();
  ELSE
    -- o mesmo pedido, do mesmo aparelho, continua contando; outro recomeça
    SELECT p.libera_em INTO v_libera FROM private.brizu_pedidos_do_numero p
     WHERE p.user_id = _user_id AND p.acao = _acao AND p.aparelho_hash = v_hash AND p.libera_em > pg_catalog.now() - interval '7 days';
    v_novo := v_libera IS NULL;
    v_libera := coalesce(v_libera, pg_catalog.now() + interval '7 days');
  END IF;

  INSERT INTO private.brizu_pedidos_do_numero AS p (user_id, acao, aparelho_hash, libera_em, liberacao_ate)
  VALUES (_user_id, _acao, v_hash, v_libera, CASE WHEN v_libera <= pg_catalog.now() THEN pg_catalog.now() + interval '5 minutes' END)
  ON CONFLICT (user_id) DO UPDATE
    SET acao = EXCLUDED.acao, aparelho_hash = EXCLUDED.aparelho_hash, libera_em = EXCLUDED.libera_em, liberacao_ate = EXCLUDED.liberacao_ate,
        pedido_em = CASE WHEN p.acao = EXCLUDED.acao AND p.aparelho_hash = EXCLUDED.aparelho_hash THEN p.pedido_em ELSE pg_catalog.now() END;
  RETURN CASE WHEN v_libera > pg_catalog.now() THEN pg_catalog.jsonb_build_object('libera_em', v_libera, 'novo', v_novo) END;
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text) IS
  'Brizu 3447: libera por 5 minutos o primeiro e-mail ou a exclusão da conta só de WhatsApp, ou diz até quando esperar. Só o servidor.';

-- quem pediu não se aprova; só responde aparelho mais antigo que o do pedido
CREATE FUNCTION private.brizu_responde_pelo_numero(_user_id uuid, _segredo text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                   JOIN private.brizu_aparelhos quem ON quem.user_id = p.user_id AND quem.segredo_hash = private.brizu_hash_do_aparelho(_segredo)
                   LEFT JOIN private.brizu_aparelhos pediu ON pediu.user_id = p.user_id AND pediu.segredo_hash = p.aparelho_hash
                  WHERE p.user_id = _user_id AND quem.segredo_hash <> p.aparelho_hash
                    AND quem.estreia < coalesce(pediu.estreia, p.pedido_em));
$$;

-- o que a faixa do app mostra
CREATE FUNCTION public.brizu_situacao_do_numero(_segredo text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'sem_porta', private.brizu_conta_sem_porta(u.id),
    'numero_saiu', u.phone_confirmed_at IS NULL AND EXISTS (SELECT 1 FROM private.brizu_numeros_soltos s WHERE s.user_id = u.id),
    'pedido', (SELECT pg_catalog.jsonb_build_object('acao', p.acao, 'pedido_em', p.pedido_em, 'libera_em', p.libera_em,
                        'meu', p.aparelho_hash IS NOT DISTINCT FROM private.brizu_hash_do_aparelho(_segredo),
                        'posso_responder', private.brizu_responde_pelo_numero(u.id, _segredo))
                 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = u.id AND p.libera_em > pg_catalog.now()))
    FROM auth.users u WHERE u.id = auth.uid();
$$;
COMMENT ON FUNCTION public.brizu_situacao_do_numero(text) IS
  'Brizu 3447: se o número saiu da conta de quem chama, se ela ficou sem porta e se há pedido à espera.';

CREATE FUNCTION public.brizu_responder_pedido_do_numero(_segredo text, _pedido_em timestamptz, _fui_eu boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
  v_fone text;
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR _fui_eu IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  SELECT pg_catalog.substring(u.email, '^wa_([0-9]+)@dz23\.local$') INTO v_fone FROM auth.users u WHERE u.id = v_conta FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.libera_em > pg_catalog.now()) THEN
    RETURN 'terminou';
  END IF;
  -- a resposta é ao pedido que a pessoa leu: outro aparelho pode ter posto o dele no lugar
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.pedido_em = _pedido_em) THEN
    RETURN 'mudou';
  END IF;
  IF NOT private.brizu_responde_pelo_numero(v_conta, _segredo) THEN
    RAISE EXCEPTION 'aparelho_mais_novo' USING ERRCODE = '42501';
  END IF;
  IF _fui_eu THEN
    UPDATE private.brizu_pedidos_do_numero SET libera_em = pg_catalog.now() WHERE user_id = v_conta;
    RETURN 'liberado';
  END IF;

  DELETE FROM private.brizu_pedidos_do_numero WHERE user_id = v_conta;
  DELETE FROM private.brizu_email_a_confirmar WHERE user_id = v_conta;
  IF v_fone IS NOT NULL THEN PERFORM private.brizu_soltar_numero(v_conta, v_fone, 'nao_fui_eu'); END IF;
  -- as chaves de acesso podem ser de quem entrou: caem, e a tela avisa antes
  DELETE FROM public.user_passkeys WHERE user_id = v_conta;
  DELETE FROM auth.refresh_tokens t WHERE t.user_id = v_conta::text AND t.session_id::text IS DISTINCT FROM v_sessao;
  DELETE FROM auth.sessions s WHERE s.user_id = v_conta AND s.id::text <> v_sessao;
  DELETE FROM private.brizu_aparelhos a WHERE a.user_id = v_conta AND a.segredo_hash <> private.brizu_hash_do_aparelho(_segredo);
  DELETE FROM public.push_subscriptions WHERE user_id = v_conta;
  DELETE FROM public.device_tokens WHERE user_id = v_conta;
  RETURN 'numero_solto';
END;
$$;
COMMENT ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) IS
  'Brizu 3447: o aparelho mais antigo diz se foi a pessoa quem pediu. "Não" tira o número e encerra as outras sessões.';

-- a conta que ficou sem porta pode pôr e-mail sem entrar de novo: não há por onde entrar
CREATE FUNCTION public.brizu_conta_ficou_sem_porta(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.brizu_conta_sem_porta(_user_id)
         AND EXISTS (SELECT 1 FROM private.brizu_numeros_soltos s WHERE s.user_id = _user_id AND s.motivo = 'nao_fui_eu');
$$;
COMMENT ON FUNCTION public.brizu_conta_ficou_sem_porta(uuid) IS
  'Brizu 3447: a conta perdeu o número por "não fui eu" e só a sessão aberta a mantém. Só o servidor.';

-- ── o que ainda vai para o número ───────────────────────────────────────────────────────────────────────────────────────────────
-- falso enquanto uma ficha deste estabelecimento tiver o número que saiu da conta e ninguém da equipe confirmar ou trocar
CREATE FUNCTION public.brizu_numero_recebe(_shop_id uuid, _fone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_ficha_numero n JOIN public.clients c ON c.id = n.client_id
     WHERE n.saiu_em IS NOT NULL AND n.saiu_em > coalesce(n.confirmado_em, '-infinity')
       AND c.shop_id = _shop_id AND private.brizu_cadastro_fone_nacional(c.phone) = private.brizu_cadastro_fone_nacional(_fone));
$$;
COMMENT ON FUNCTION public.brizu_numero_recebe(uuid, text) IS
  'Brizu 3447: se mensagem automática deste estabelecimento pode ir a este número. Só o servidor.';

-- ── o motivo, no contrato das credenciais (20261124003445) ──────────────────────────────────────────────────────────────────────
-- só para quem fala com o Auth: as rotinas do banco trocam o endereço interno e apagam contas vencidas. A exclusão pela própria
-- pessoa é conferida em excluir_conta_de_cliente; os outros valores, "identidade" entre eles, não têm regra aqui
CREATE FUNCTION private.brizu_recusa_por_numero(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN _mudanca NOT IN ('senha', 'email') OR session_user <> 'supabase_auth_admin' THEN NULL
    WHEN NOT private.brizu_conta_so_de_whatsapp(_usuario) THEN NULL
    WHEN EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = _usuario AND p.acao = 'email' AND p.liberacao_ate > now()) THEN NULL
    -- o fim de um resgate aprovado pela plataforma também troca os dois
    WHEN EXISTS (SELECT 1 FROM private.brizu_resgates r WHERE r.user_id = _usuario AND r.estado = 'liberado' AND r.liberacao_ate > now()) THEN NULL
    ELSE 'confirmacao_do_numero_pendente' END;
$$;

-- funções vigentes que mudam por trecho; falha se o trecho não for o esperado
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3447: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.brizu_recusa_credencial(uuid,text)',
  ' /* [encaixe:motivo] */',
  ', private.brizu_recusa_por_numero(_usuario, _mudanca) /* [encaixe:motivo] */');

-- a exclusão pela própria pessoa: sem a liberação, a conta só de WhatsApp não sai na hora. A plataforma e as faxinas seguem iguais
SELECT pg_temp.trocar(
  'public.excluir_conta_de_cliente(uuid,uuid,boolean)',
  'IF _so_conferir THEN
      RETURN ''livre'';
    END IF;
    DELETE FROM auth.users',
  'IF private.brizu_conta_so_de_whatsapp(_user_id)
       AND NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                        WHERE p.user_id = _user_id AND p.acao = ''exclusao'' AND p.liberacao_ate > now()) THEN
      RETURN ''confirmacao_do_numero_pendente'';
    END IF;
    IF _so_conferir THEN
      RETURN ''livre'';
    END IF;
    DELETE FROM auth.users');

-- conta que perdeu o número também põe o primeiro e-mail
SELECT pg_temp.trocar(
  'public.brizu_pedir_email_da_conta(uuid,text,text)',
  'u.email ~ ''^wa_[0-9]+@dz23\.local$''',
  'private.brizu_conta_so_de_whatsapp(u.id)');

-- o lembrete e a Sofia: o que foi marcado antes de o número sair é de quem o usava
SELECT pg_temp.trocar(
  'public.brizu_horarios_a_conferir(uuid[])',
  'WHERE private.brizu_horario_a_conferir(id)',
  'WHERE private.brizu_horario_a_conferir(id)
      OR EXISTS (SELECT 1 FROM public.appointments a JOIN private.brizu_ficha_numero n ON n.client_id = a.client_id
                  WHERE a.id = id.id AND a.created_at < n.saiu_em AND n.saiu_em > coalesce(n.confirmado_em, ''-infinity''))');

-- telefone novo na ficha: o que saiu era o outro. Vale também quando é a própria conta que troca
SELECT pg_temp.trocar(
  'private.brizu_numero_da_ficha_trocado()',
  'IF NEW.anonimizada_em IS NOT NULL THEN',
  'IF coalesce(private.brizu_cadastro_fone_nacional(NEW.phone), '''')
       IS DISTINCT FROM coalesce(private.brizu_cadastro_fone_nacional(OLD.phone), '''') THEN
    UPDATE private.brizu_ficha_numero SET saiu_em = NULL WHERE client_id = NEW.id AND saiu_em IS NOT NULL;
  END IF;
  IF NEW.anonimizada_em IS NOT NULL THEN');

-- a equipe lê o motivo na ficha
SELECT pg_temp.trocar(
  'public.brizu_numero_da_ficha(uuid)',
  '''tem_pacote'',',
  '''saiu'', EXISTS (SELECT 1 FROM private.brizu_ficha_numero n
                       WHERE n.client_id = c.id AND n.saiu_em > coalesce(n.confirmado_em, ''-infinity'')),
    ''tem_pacote'',');

-- "baixar meus dados"
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''telefone_guardado'',',
  '''numeros_que_sairam_da_conta'', (SELECT jsonb_agg(jsonb_build_object(''telefone'', s.telefone, ''em'', s.solto_em) ORDER BY s.solto_em)
                                             FROM private.brizu_numeros_soltos AS s WHERE s.user_id = u.id),
           ''telefone_guardado'',');

-- os prazos, na lista única (20261124003382)
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_entradas_a_confirmar'', ''expira_em < pg_catalog.now() - interval ''''1 day''''''),
      (''private.brizu_pedidos_do_numero'', ''libera_em < pg_catalog.now() - interval ''''30 days''''''),
      (''private.brizu_numeros_soltos'', ''solto_em < pg_catalog.now() - interval ''''12 months''''''),');

-- ── permissões ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION private.brizu_hash_do_aparelho(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_conta_so_de_whatsapp(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_conta_sem_porta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_soltar_numero(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_responde_pelo_numero(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_recusa_por_numero(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_entrada_whatsapp(text, text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_entrada_whatsapp(text, text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_confirmar_entrada(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_entrada(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_comecar_conta_vazia(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comecar_conta_vazia(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_conta_ficou_sem_porta(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conta_ficou_sem_porta(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_numero_recebe(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_numero_recebe(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_situacao_do_numero(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_situacao_do_numero(text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
