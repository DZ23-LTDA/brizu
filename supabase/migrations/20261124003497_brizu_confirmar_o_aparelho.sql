-- Brizu 3497: como um aparelho a confirmar (20261124003479) passa a ver a conta, e o que ele não pode fazer até lá.
--
-- Libera: "Fui eu" num aparelho provado, que abre a conta toda; e a gerência, que confere a pessoa e digita o código que o aparelho dela
-- mostra, e abre só a ficha daquele estabelecimento. O mesmo código passa a ficha de quem perdeu o chip para a conta nova da pessoa.
-- Não libera: o tempo, o e-mail posto depois, nem outro aparelho a confirmar.
-- Até lá, o aparelho não exclui a conta, não troca o telefone dela, e só põe e-mail se nenhum aparelho provado dá sinal há 90 dias.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── o que cada aparelho sabe da conta ────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_aparelho_desta_sessao()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.id
    FROM private.brizu_sessoes_do_aparelho x
    JOIN private.brizu_aparelhos a ON a.user_id = x.user_id AND a.segredo_hash = x.segredo_hash
    JOIN auth.sessions s ON s.id = x.session_id AND s.user_id = x.user_id
   WHERE x.user_id = auth.uid() AND x.session_id::text = auth.jwt() ->> 'session_id';
$$;
REVOKE ALL ON FUNCTION private.brizu_aparelho_desta_sessao() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_meu_aparelho()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'a_confirmar', NOT v.tudo,
    -- quem está a confirmar não fica sabendo dos outros aparelhos
    'novos', CASE WHEN v.tudo AND private.brizu_conta_so_de_whatsapp(v.conta) THEN
      (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', a.id, 'desde', a.estreia) ORDER BY a.estreia), '[]')
         FROM private.brizu_aparelhos a WHERE a.user_id = v.conta AND a.provado_em IS NULL) ELSE '[]'::jsonb END,
    'fichas_passadas', CASE WHEN v.tudo THEN
      (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('loja', s.name, 'em', l.created_at) ORDER BY l.created_at DESC), '[]')
         FROM public.platform_audit_log l JOIN public.shops s ON s.id = l.target_shop_id
        WHERE l.action = 'ficha.passada_para_outra_conta' AND l.target_user_id = v.conta
          AND l.created_at > pg_catalog.now() - interval '30 days') ELSE '[]'::jsonb END)
    FROM (SELECT auth.uid() AS conta, public.brizu_sessao_ve_desde() = '-infinity' AS tudo) v
   WHERE v.conta IS NOT NULL;
$$;
COMMENT ON FUNCTION public.brizu_meu_aparelho() IS
  'Brizu 3497: se este aparelho espera confirmação e, num aparelho provado, os que esperam resposta.';

-- depois do código do WhatsApp certo: a conta já tem aparelho provado e não conhece este. Quem chama avisa por push
CREATE FUNCTION public.brizu_aparelho_novo_na_conta(_user_id uuid, _segredo text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.brizu_conta_so_de_whatsapp(_user_id)
         AND EXISTS (SELECT 1 FROM private.brizu_aparelhos a WHERE a.user_id = _user_id AND a.provado_em IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos a
                          WHERE a.user_id = _user_id AND a.segredo_hash = private.brizu_hash_do_aparelho(_segredo));
$$;
COMMENT ON FUNCTION public.brizu_aparelho_novo_na_conta(uuid, text) IS
  'Brizu 3497: a entrada pelo WhatsApp veio de um aparelho que a conta não conhece. Só o servidor.';

-- ── "Fui eu" e "Não fui eu" ──────────────────────────────────────────────────────────────
-- o número sai da conta, e só o aparelho que respondeu continua dentro
CREATE FUNCTION private.brizu_so_este_aparelho(_conta uuid, _sessao text, _hash text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fone text;
BEGIN
  SELECT pg_catalog.substring(u.email, '^wa_([0-9]+)@dz23\.local$') INTO v_fone FROM auth.users u WHERE u.id = _conta FOR UPDATE;
  DELETE FROM private.brizu_pedidos_do_numero WHERE user_id = _conta;
  DELETE FROM private.brizu_email_a_confirmar WHERE user_id = _conta;
  IF v_fone IS NOT NULL THEN PERFORM private.brizu_soltar_numero(_conta, v_fone, 'nao_fui_eu'); END IF;
  -- as chaves de acesso podem ser de quem entrou: caem, e a tela avisa antes
  DELETE FROM public.user_passkeys WHERE user_id = _conta;
  DELETE FROM auth.refresh_tokens t WHERE t.user_id = _conta::text AND t.session_id::text IS DISTINCT FROM _sessao;
  DELETE FROM auth.sessions s WHERE s.user_id = _conta AND s.id::text <> _sessao;
  DELETE FROM private.brizu_aparelhos a WHERE a.user_id = _conta AND a.segredo_hash IS DISTINCT FROM _hash;
  DELETE FROM public.push_subscriptions WHERE user_id = _conta;
  DELETE FROM public.device_tokens WHERE user_id = _conta;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_so_este_aparelho(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- a da 20261124003447, com o "não" na função acima
CREATE OR REPLACE FUNCTION public.brizu_responder_pedido_do_numero(_segredo text, _pedido_em timestamptz, _fui_eu boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR _fui_eu IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM auth.users u WHERE u.id = v_conta FOR UPDATE;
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
  PERFORM private.brizu_so_este_aparelho(v_conta, v_sessao, private.brizu_hash_do_aparelho(_segredo));
  RETURN 'numero_solto';
END;
$$;

CREATE FUNCTION public.brizu_responder_aparelho(_aparelho uuid, _fui_eu boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR _fui_eu IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  -- a mesma ordem da "Fui eu" de cima: a conta e, depois, os aparelhos
  PERFORM 1 FROM auth.users u WHERE u.id = v_conta FOR UPDATE;
  IF public.brizu_sessao_ve_desde() <> '-infinity' THEN
    RAISE EXCEPTION 'aparelho_a_confirmar' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_conta_so_de_whatsapp(v_conta) THEN RETURN 'terminou'; END IF;
  PERFORM 1 FROM private.brizu_aparelhos a WHERE a.id = _aparelho AND a.user_id = v_conta AND a.provado_em IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'terminou'; END IF;
  IF _fui_eu THEN
    UPDATE private.brizu_aparelhos SET provado_em = pg_catalog.now() WHERE id = _aparelho;
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id) VALUES ('conta.aparelho_confirmado', v_conta, v_conta);
    RETURN 'confirmado';
  END IF;
  PERFORM private.brizu_so_este_aparelho(v_conta, v_sessao,
    (SELECT a.segredo_hash FROM private.brizu_aparelhos a WHERE a.id = private.brizu_aparelho_desta_sessao()));
  RETURN 'numero_solto';
END;
$$;
COMMENT ON FUNCTION public.brizu_responder_aparelho(uuid, boolean) IS
  'Brizu 3497: o aparelho provado diz se o novo é da pessoa. Sim: ele passa a ver tudo. Não: o número sai e os outros aparelhos também.';

-- ── o código que o estabelecimento digita ────────────────────────────────────────────────
CREATE TABLE private.brizu_codigos_do_aparelho (
  aparelho_id uuid PRIMARY KEY REFERENCES private.brizu_aparelhos (id) ON DELETE CASCADE,
  codigo text NOT NULL UNIQUE,
  vence_em timestamptz NOT NULL
);
REVOKE ALL ON TABLE private.brizu_codigos_do_aparelho FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_codigos_do_aparelho IS
  'Brizu 3497: código de 10 minutos que a pessoa mostra no estabelecimento, para dizer qual é o aparelho dela.';

CREATE FUNCTION public.brizu_codigo_deste_aparelho()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_aparelho constant uuid := private.brizu_aparelho_desta_sessao();
  -- sem 0, O, 1, I e L: ele é lido numa tela e digitado em outra
  c_letras constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_codigo text;
  v_vence timestamptz;
BEGIN
  IF v_aparelho IS NULL THEN RAISE EXCEPTION 'aparelho_desconhecido' USING ERRCODE = '42501'; END IF;
  DELETE FROM private.brizu_codigos_do_aparelho WHERE vence_em <= pg_catalog.now();
  LOOP
    SELECT c.codigo, c.vence_em INTO v_codigo, v_vence FROM private.brizu_codigos_do_aparelho c WHERE c.aparelho_id = v_aparelho;
    EXIT WHEN FOUND;
    SELECT pg_catalog.string_agg(pg_catalog.substr(c_letras, 1 + pg_catalog.get_byte(b.v, i) % 31, 1), '') INTO v_codigo
      FROM (SELECT extensions.gen_random_bytes(6) AS v) b, pg_catalog.generate_series(0, 5) i;
    -- repetido, ou pedido duas vezes ao mesmo tempo: olha de novo
    INSERT INTO private.brizu_codigos_do_aparelho (aparelho_id, codigo, vence_em)
    VALUES (v_aparelho, v_codigo, pg_catalog.now() + interval '10 minutes') ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('codigo', v_codigo, 'vence_em', v_vence);
END;
$$;
COMMENT ON FUNCTION public.brizu_codigo_deste_aparelho() IS
  'Brizu 3497: o código deste aparelho, para a pessoa mostrar no estabelecimento.';

-- desfazer a confirmação fecha a ficha também nos aparelhos que ela abriu
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003497: % não é a esperada', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_titular_marcar(uuid,boolean)',
  'RETURN private.brizu_titular_da_ficha(_client);',
  'IF NOT _confirmar THEN DELETE FROM private.brizu_fichas_do_aparelho WHERE client_id = _client; END IF;
  RETURN private.brizu_titular_da_ficha(_client);');
SELECT pg_temp.trocar(
  'private.brizu_titular_da_ficha(uuid)',
  '''confirmada_em'', max(l.confirmada_em))',
  '''confirmada_em'', max(l.confirmada_em),
    ''aparelhos'', (SELECT count(*) FROM private.brizu_fichas_do_aparelho f WHERE f.client_id = _client))');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

CREATE FUNCTION public.brizu_confirmar_pelo_codigo(_client uuid, _codigo text, _passar boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_quem constant uuid := auth.uid();
  v_ficha public.clients%ROWTYPE;
  v_aparelho uuid;
  v_conta uuid;
  v_fone text;
  v_resposta text := 'aberta';
  v_claims text;
BEGIN
  SELECT * INTO v_ficha FROM public.clients c WHERE c.id = _client AND c.anonimizada_em IS NULL FOR UPDATE;
  IF c_quem IS NULL OR v_ficha.id IS NULL OR public.is_shop_manager(v_ficha.shop_id, c_quem) IS NOT TRUE
     OR public.dz23_can_write(v_ficha.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  -- ninguém procura código por tentativa
  IF NOT (SELECT l.allowed FROM public.rate_limit_check('codigo-do-aparelho:' || c_quem, 20, 600) l) THEN RETURN 'muitas_tentativas'; END IF;
  SELECT a.id, a.user_id INTO v_aparelho, v_conta
    FROM private.brizu_codigos_do_aparelho c JOIN private.brizu_aparelhos a ON a.id = c.aparelho_id
   WHERE c.codigo = pg_catalog.regexp_replace(pg_catalog.upper(coalesce(_codigo, '')), '[^A-Z0-9]', '', 'g') AND c.vence_em > pg_catalog.now()
     FOR UPDATE OF c;
  IF v_aparelho IS NULL THEN RETURN 'codigo_invalido'; END IF;
  -- ninguém confirma a si mesmo
  IF c_quem IN (v_conta, v_ficha.auth_user_id, v_ficha.user_id) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;

  IF v_conta IS DISTINCT FROM v_ficha.auth_user_id AND v_conta IS DISTINCT FROM v_ficha.user_id THEN
    IF _passar IS NOT TRUE THEN RETURN 'outra_conta'; END IF;
    v_fone := private.brizu_troca_de_telefone_numero_da_conta(v_conta);
    IF v_fone IS NOT NULL AND EXISTS (SELECT 1 FROM public.clients o WHERE o.shop_id = v_ficha.shop_id AND o.id <> _client
                                         AND private.brizu_cadastro_fone_nacional(o.phone) = v_fone) THEN
      v_fone := NULL;
    END IF;
    v_resposta := CASE WHEN v_fone IS NULL THEN 'passada_sem_telefone' ELSE 'passada' END;
    DELETE FROM private.brizu_fichas_do_aparelho WHERE client_id = _client;
    -- o dono da ficha só muda pelo servidor (clients_self_update_guard); a gerência já foi conferida acima
    v_claims := pg_catalog.current_setting('request.jwt.claims', true);
    PERFORM pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_set(v_claims::jsonb, '{role}', '"service_role"')::text, true);
    -- uma ficha por conta: a que a pessoa já abriu com a conta nova continua dela, pelo outro vínculo
    UPDATE public.clients SET user_id = v_conta, auth_user_id = NULL WHERE shop_id = v_ficha.shop_id AND auth_user_id = v_conta;
    UPDATE public.clients SET auth_user_id = v_conta, user_id = NULL, phone = coalesce(v_fone, phone) WHERE id = _client;
    PERFORM pg_catalog.set_config('request.jwt.claims', v_claims, true);
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'ficha.passada_para_outra_conta', c_quem, x.conta, v_ficha.shop_id, pg_catalog.jsonb_build_object('ficha_id', _client, 'conta_nova', v_conta)
      FROM (SELECT DISTINCT unnest(ARRAY[v_ficha.auth_user_id, v_ficha.user_id]) AS conta) x WHERE x.conta IS NOT NULL
    UNION ALL
    SELECT 'ficha.passada_para_outra_conta', c_quem, NULL, v_ficha.shop_id, pg_catalog.jsonb_build_object('ficha_id', _client, 'conta_nova', v_conta)
     WHERE coalesce(v_ficha.auth_user_id, v_ficha.user_id) IS NULL;
    -- a pessoa está aqui, com este número. Sem o número novo, o antigo não recebe mais mensagem: a saída fica depois da confirmação
    INSERT INTO private.brizu_ficha_numero (client_id, confirmado_em, confirmado_por, saiu_em)
    VALUES (_client, pg_catalog.now(), c_quem, CASE WHEN v_fone IS NULL THEN pg_catalog.now() + interval '1 microsecond' END)
    ON CONFLICT (client_id) DO UPDATE
      SET confirmado_em = EXCLUDED.confirmado_em, confirmado_por = EXCLUDED.confirmado_por, saiu_em = EXCLUDED.saiu_em;
  END IF;

  PERFORM private.brizu_titular_marcar(_client, true);
  INSERT INTO private.brizu_fichas_do_aparelho (aparelho_id, client_id, confirmada_por) VALUES (v_aparelho, _client, c_quem)
  ON CONFLICT (aparelho_id, client_id) DO NOTHING;
  DELETE FROM private.brizu_codigos_do_aparelho WHERE aparelho_id = v_aparelho;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('ficha.aparelho_aberto', c_quem, v_conta, v_ficha.shop_id, pg_catalog.jsonb_build_object('ficha_id', _client));
  RETURN v_resposta;
END;
$$;
COMMENT ON FUNCTION public.brizu_confirmar_pelo_codigo(uuid, text, boolean) IS
  'Brizu 3497: a gerência conferiu a pessoa e digitou o código do aparelho dela. Abre esta ficha nele; de outra conta, só com _passar.';

-- ── o que o aparelho a confirmar não faz ─────────────────────────────────────────────────
-- no lugar da 20261124003447: o aparelho provado não espera. O outro nunca exclui a conta, e só põe e-mail, com os 7 dias de espera, se
-- nenhum aparelho provado dá sinal há 90 dias
CREATE OR REPLACE FUNCTION public.brizu_liberar_pelo_numero(_user_id uuid, _segredo text, _acao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash constant text := private.brizu_hash_do_aparelho(_segredo);
  v_so_whatsapp boolean;
  v_email text;
  v_provado boolean;
  v_libera timestamptz;
  v_novo boolean := false;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('email', 'exclusao') THEN
    RAISE EXCEPTION 'ação inválida' USING ERRCODE = '22023';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL FOR UPDATE;
  v_so_whatsapp := private.brizu_conta_so_de_whatsapp(_user_id);
  -- conta com e-mail não tem espera; a já excluída também não: a nova tentativa só fecha o pedido. A que ganhou e-mail e ainda tem o
  -- corte por aparelho responde pelo aparelho
  IF NOT v_so_whatsapp AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c JOIN auth.users u ON u.id = c.user_id
                                        WHERE c.user_id = _user_id AND u.deleted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT a.provado_em IS NOT NULL INTO v_provado
    FROM private.brizu_aparelhos a WHERE a.user_id = _user_id AND a.segredo_hash = v_hash;
  IF v_provado IS NULL THEN
    RAISE EXCEPTION 'aparelho_desconhecido' USING ERRCODE = '42501';
  END IF;
  IF NOT v_provado AND (_acao = 'exclusao' OR EXISTS (
       SELECT 1 FROM private.brizu_aparelhos o
         LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
         LEFT JOIN auth.sessions s ON s.id = x.session_id
        WHERE o.user_id = _user_id AND o.provado_em IS NOT NULL
          -- a sessão aberta há meses se renova sem apresentar o aparelho de novo
          AND greatest(o.visto_em, s.updated_at) > pg_catalog.now() - interval '90 days')) THEN
    RETURN pg_catalog.jsonb_build_object('a_confirmar', true);
  END IF;
  IF NOT v_so_whatsapp THEN RETURN NULL; END IF;

  -- sem o número, não há mais quem o herde: quem está dentro põe o e-mail na hora
  IF v_provado OR v_email ~* '^wa_guardada_' THEN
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

-- o telefone da conta leva junto o de todas as fichas: só quem vê a conta toda o troca, e tem uma hora para digitar o código do SMS
ALTER TABLE private.brizu_contas_por_aparelho ADD COLUMN troca_de_telefone_ate timestamptz;
CREATE FUNCTION public.brizu_liberar_troca_de_telefone()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
BEGIN
  IF v_conta IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  IF public.brizu_sessao_ve_desde() <> '-infinity' THEN RETURN false; END IF;
  IF private.brizu_conta_so_de_whatsapp(v_conta) THEN
    INSERT INTO private.brizu_contas_por_aparelho AS c (user_id, troca_de_telefone_ate) VALUES (v_conta, pg_catalog.now() + interval '1 hour')
    ON CONFLICT (user_id) DO UPDATE SET troca_de_telefone_ate = EXCLUDED.troca_de_telefone_ate;
  ELSE
    UPDATE private.brizu_contas_por_aparelho SET troca_de_telefone_ate = pg_catalog.now() + interval '1 hour' WHERE user_id = v_conta;
  END IF;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_troca_de_telefone() IS
  'Brizu 3497: chamada antes de pedir o código do telefone novo. false = este aparelho espera confirmação.';

-- a da 20261124003447 e, junto, o telefone
CREATE OR REPLACE FUNCTION private.brizu_recusa_por_numero(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN _mudanca NOT IN ('senha', 'email', 'telefone') OR session_user <> 'supabase_auth_admin' THEN NULL
    WHEN _mudanca = 'telefone' THEN
      CASE WHEN (private.brizu_conta_so_de_whatsapp(_usuario) OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario))
                AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario AND c.troca_de_telefone_ate > now())
           THEN 'confirmacao_do_numero_pendente' END
    WHEN NOT private.brizu_conta_so_de_whatsapp(_usuario) THEN NULL
    WHEN EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = _usuario AND p.acao = 'email' AND p.liberacao_ate > now()) THEN NULL
    -- o fim de um resgate aprovado pela plataforma também troca os dois
    WHEN EXISTS (SELECT 1 FROM private.brizu_resgates r WHERE r.user_id = _usuario AND r.estado = 'liberado' AND r.liberacao_ate > now()) THEN NULL
    ELSE 'confirmacao_do_numero_pendente' END;
$$;

-- em vez de excluir a conta, que é também de outra pessoa: o que foi feito neste aparelho sai, e ele também
CREATE FUNCTION public.brizu_apagar_deste_aparelho()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
  v_desde constant timestamptz := public.brizu_sessao_ve_desde();
  v_aparelho constant uuid := private.brizu_aparelho_desta_sessao();
  v_so_ele boolean;
BEGIN
  IF v_conta IS NULL OR v_aparelho IS NULL OR v_desde IN ('-infinity', 'infinity') THEN
    RAISE EXCEPTION 'nao_se_aplica' USING ERRCODE = '42501';
  END IF;
  -- horário marcado é compromisso com o estabelecimento, às vezes com sinal pago: a pessoa cancela antes, pelas regras dele
  IF EXISTS (SELECT 1 FROM public.appointments a
              WHERE a.created_at >= v_desde AND a.status IN ('pending', 'confirmed') AND a.ends_at > pg_catalog.now()
                AND (a.agendado_por = v_conta OR a.client_id IN (SELECT c.id FROM public.clients c WHERE v_conta IN (c.auth_user_id, c.user_id)))) THEN
    RETURN 'tem_horario';
  END IF;
  -- conversa e avaliação não guardam o aparelho: se outro usou a conta desde então, podem ser dele, e aqui a pessoa só sai
  v_so_ele := NOT EXISTS (
    SELECT 1 FROM private.brizu_aparelhos o
      LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
      LEFT JOIN auth.sessions s ON s.id = x.session_id
     WHERE o.user_id = v_conta AND o.id <> v_aparelho AND greatest(o.visto_em, s.updated_at) >= v_desde);
  IF v_so_ele THEN
    DELETE FROM public.sofia_threads WHERE user_id = v_conta AND created_at >= v_desde;
    DELETE FROM public.shop_reviews WHERE user_id = v_conta AND created_at >= v_desde;
  END IF;
  DELETE FROM auth.refresh_tokens t USING private.brizu_sessoes_do_aparelho x, private.brizu_aparelhos a
   WHERE a.id = v_aparelho AND x.user_id = a.user_id AND x.segredo_hash = a.segredo_hash AND t.session_id = x.session_id;
  DELETE FROM auth.sessions s USING private.brizu_sessoes_do_aparelho x, private.brizu_aparelhos a
   WHERE a.id = v_aparelho AND x.user_id = a.user_id AND x.segredo_hash = a.segredo_hash AND s.id = x.session_id;
  DELETE FROM private.brizu_aparelhos WHERE id = v_aparelho;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id) VALUES ('conta.apagou_deste_aparelho', v_conta, v_conta);
  RETURN CASE WHEN v_so_ele THEN 'apagado' ELSE 'saiu' END;
END;
$$;
COMMENT ON FUNCTION public.brizu_apagar_deste_aparelho() IS
  'Brizu 3497: num aparelho a confirmar, apaga conversas e avaliações feitas nele e sai da conta; se outro aparelho usou a conta desde então, só sai. Nada de antes é tocado.';

-- ── o nome de quem marcou ────────────────────────────────────────────────────────────────
-- a ficha é da pessoa de antes e o nome dela não muda; o estabelecimento precisa saber quem vem
CREATE FUNCTION public.brizu_nome_neste_horario(_appointment_id uuid, _user_id uuid, _sessao text, _nome text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_nome constant text := private.brizu_apelido_normalizar(pg_catalog.left(private.brizu_apelido_normalizar(_nome), 40));
BEGIN
  IF NOT private.brizu_apelido_valido(v_nome) THEN RETURN false; END IF;
  UPDATE public.appointments a SET atendido_nome = v_nome
    FROM public.clients c
   WHERE a.id = _appointment_id AND c.id = a.client_id AND a.atendido_nome IS NULL AND a.created_at > pg_catalog.now() - interval '10 minutes'
     AND (a.agendado_por = _user_id OR _user_id IN (c.auth_user_id, c.user_id))
     AND c.created_at < private.brizu_sessao_da_conta_ve_desde(_user_id, _sessao)
     AND pg_catalog.lower(private.brizu_apelido_normalizar(c.name)) IS DISTINCT FROM pg_catalog.lower(v_nome);
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_nome_neste_horario(uuid, uuid, text, text) IS
  'Brizu 3497: horário marcado em aparelho a confirmar, numa ficha de antes, leva o nome que a pessoa digitou. Só o servidor.';

REVOKE ALL ON FUNCTION public.brizu_meu_aparelho() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_aparelho_novo_na_conta(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_responder_aparelho(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_codigo_deste_aparelho() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_confirmar_pelo_codigo(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_liberar_troca_de_telefone() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_apagar_deste_aparelho() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_nome_neste_horario(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meu_aparelho() TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_responder_aparelho(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_codigo_deste_aparelho() TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_pelo_codigo(uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_troca_de_telefone() TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_apagar_deste_aparelho() TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aparelho_novo_na_conta(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nome_neste_horario(uuid, uuid, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
