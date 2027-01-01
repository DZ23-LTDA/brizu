-- Item 1.286, fatia A: quem está com um número que já tinha conta só de WhatsApp ficava preso nela, sem poder confirmar o aparelho nem
-- começar outra. Regra: com um código novo do WhatsApp, o número sai da conta antiga e a pessoa começa uma vazia. A antiga fica inteira.
-- O que nasceu neste aparelho vai junto, e só quando nenhum outro usou a conta desde então: horário não guarda o aparelho.
-- E a conta nova marca horário onde a ficha antiga ainda tem o número: a antiga vai para a conciliação, sem mostrar nem juntar nada.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3565: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

ALTER TABLE private.brizu_numeros_soltos DROP CONSTRAINT brizu_numeros_soltos_motivo_check;
ALTER TABLE private.brizu_numeros_soltos ADD CONSTRAINT brizu_numeros_soltos_motivo_check
  CHECK (motivo IN ('email_nao_e_meu', 'nao_fui_eu', 'comecou_conta_nova'));

-- entre o número sair e a conta nova existir há uma ida ao Auth: se ela cair no meio, a próxima entrada pelo número termina
CREATE TABLE private.brizu_mudancas_de_conta (
  conta_antiga uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  telefone text NOT NULL,
  desde timestamptz NOT NULL,
  ate timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.brizu_mudancas_de_conta ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_mudancas_de_conta FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_mudancas_de_conta IS
  'Brizu 3565: o que nasceu num aparelho entre as duas datas passa para a conta nova do número. A linha sai quando passa, ou em um dia.';

-- o horário que foi junto continua na ficha da conta antiga, e é dela que o estabelecimento atende. A conta antiga não o vê nem mexe nele
CREATE TABLE private.brizu_contas_separadas (
  conta_nova uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  conta_antiga uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  PRIMARY KEY (conta_nova, conta_antiga)
);
CREATE INDEX brizu_contas_separadas_antiga ON private.brizu_contas_separadas (conta_antiga);
ALTER TABLE private.brizu_contas_separadas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_contas_separadas FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_contas_separadas IS
  'Brizu 3565: a conta nova começou num aparelho que estava na antiga. O que a nova marcou não aparece para a antiga.';

-- responde só sobre quem chama
CREATE FUNCTION private.brizu_marcado_por_quem_saiu(_agendado_por uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_contas_separadas s WHERE s.conta_antiga = auth.uid() AND s.conta_nova = _agendado_por);
$$;
REVOKE ALL ON FUNCTION private.brizu_marcado_por_quem_saiu(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.brizu_marcado_por_quem_saiu(uuid) TO authenticated, service_role;

SELECT pg_temp.trocar(
  'public.eh_agendamento_do_usuario(uuid,uuid)',
  'OR public.eh_cliente_do_usuario(_client_id)',
  'OR (public.eh_cliente_do_usuario(_client_id) AND NOT private.brizu_marcado_por_quem_saiu(_agendado_por))');
-- o comprovante da sessão de pacote
SELECT pg_temp.trocar(
  'private.brizu_sessao_do_cliente(uuid)',
  'AND public.eh_cliente_do_usuario(ap.client_id)',
  'AND public.eh_cliente_do_usuario(ap.client_id) AND NOT private.brizu_marcado_por_quem_saiu(ap.agendado_por)');
-- "baixar meus dados"
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  'WHERE (a.client_id = ANY (v_fichas) AND a.created_at >= private.brizu_ficha_corte(a.client_id, _user_id)) OR',
  'WHERE (a.client_id = ANY (v_fichas) AND a.created_at >= private.brizu_ficha_corte(a.client_id, _user_id)
          AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_separadas s WHERE s.conta_antiga = _user_id AND s.conta_nova = a.agendado_por)) OR');

-- ── outro aparelho usou a conta desde então? ─────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_outro_aparelho_usou(_conta uuid, _aparelho uuid, _desde timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_aparelhos o
      LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
      LEFT JOIN auth.sessions s ON s.id = x.session_id
     WHERE o.user_id = _conta AND o.id <> _aparelho AND greatest(o.visto_em, s.updated_at) >= _desde)
  -- sessão que nunca disse que aparelho é
  OR EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.user_id = _conta AND greatest(s.created_at, s.updated_at) >= _desde
       AND NOT EXISTS (SELECT 1 FROM private.brizu_sessoes_do_aparelho x WHERE x.session_id = s.id AND x.user_id = s.user_id));
$$;
REVOKE ALL ON FUNCTION private.brizu_outro_aparelho_usou(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.brizu_apagar_deste_aparelho()',
  'v_so_ele := NOT EXISTS (
    SELECT 1 FROM private.brizu_aparelhos o
      LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
      LEFT JOIN auth.sessions s ON s.id = x.session_id
     WHERE o.user_id = v_conta AND o.id <> v_aparelho AND greatest(o.visto_em, s.updated_at) >= v_desde);',
  'v_so_ele := NOT private.brizu_outro_aparelho_usou(v_conta, v_aparelho, v_desde);');

-- ── começar uma conta nova ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- só o servidor. _provado é o número que respondeu ao código: sem ele, diz se pode e o que acontece com os horários, sem mudar nada
CREATE FUNCTION public.brizu_comecar_conta_nova(_user_id uuid, _sessao uuid, _provado text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fone text;
  v_desde timestamptz;
  v_aparelho private.brizu_aparelhos%ROWTYPE;
  v_junto boolean;
  v_horarios text := 'nenhum';
  v_avisar jsonb;
BEGIN
  SELECT u.phone INTO v_fone FROM auth.users u WHERE u.id = _user_id AND u.phone_confirmed_at IS NOT NULL;
  IF coalesce(v_fone, '') = '' THEN RETURN pg_catalog.jsonb_build_object('situacao', 'nao_se_aplica'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-entrada-whatsapp:' || v_fone, 0));
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE;
  v_desde := private.brizu_sessao_da_conta_ve_desde(_user_id, _sessao::text);
  SELECT a.* INTO v_aparelho
    FROM private.brizu_sessoes_do_aparelho x
    JOIN private.brizu_aparelhos a ON a.user_id = x.user_id AND a.segredo_hash = x.segredo_hash
   WHERE x.user_id = _user_id AND x.session_id = _sessao;
  -- dois cliques, conta com papel, aparelho já confirmado, sessão que não existe mais ou número que mudou depois do código
  IF v_aparelho.id IS NULL OR v_desde IS NULL OR v_desde IN ('-infinity', 'infinity')
     OR private.brizu_conta_da_entrada_whatsapp(v_fone) IS DISTINCT FROM _user_id
     OR private.brizu_conta_tem_papel(_user_id) OR _provado <> v_fone THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'nao_se_aplica');
  END IF;
  IF (SELECT count(*) FROM private.brizu_numeros_soltos s
       WHERE s.telefone = v_fone AND s.solto_em > pg_catalog.now() - interval '30 days') >= 2 THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'limite');
  END IF;

  v_junto := NOT private.brizu_outro_aparelho_usou(_user_id, v_aparelho.id, v_desde);
  IF EXISTS (SELECT 1 FROM public.appointments a
              WHERE a.agendado_por = _user_id AND a.created_at >= v_desde
                AND a.status IN ('pending', 'confirmed') AND a.ends_at > pg_catalog.now()) THEN
    v_horarios := CASE WHEN v_junto THEN 'vao' ELSE 'ficam' END;
  END IF;
  IF _provado IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'pode', 'telefone', v_fone, 'horarios', v_horarios);
  END IF;

  IF v_junto THEN
    INSERT INTO private.brizu_mudancas_de_conta AS m (conta_antiga, telefone, desde) VALUES (_user_id, v_fone, v_desde)
    ON CONFLICT (conta_antiga) DO UPDATE SET telefone = EXCLUDED.telefone, desde = EXCLUDED.desde, ate = pg_catalog.now();
  END IF;
  PERFORM private.brizu_soltar_numero(_user_id, v_fone, 'comecou_conta_nova');
  -- este aparelho sai da conta antiga; os outros continuam nela
  DELETE FROM private.brizu_pedidos_do_numero p WHERE p.user_id = _user_id AND p.aparelho_hash = v_aparelho.segredo_hash;
  DELETE FROM auth.refresh_tokens t USING private.brizu_sessoes_do_aparelho x
   WHERE x.user_id = _user_id AND x.segredo_hash = v_aparelho.segredo_hash AND t.session_id = x.session_id;
  DELETE FROM auth.sessions s USING private.brizu_sessoes_do_aparelho x
   WHERE x.user_id = _user_id AND x.segredo_hash = v_aparelho.segredo_hash AND s.id = x.session_id;
  DELETE FROM private.brizu_aparelhos WHERE id = v_aparelho.id;
  -- a inscrição de aviso também não guarda o aparelho: cai toda a que foi usada desde que ele entrou. Se outro usou a conta, a dele cai
  -- junto, e o servidor manda o recado a essas antes de esquecê-las
  WITH saiu AS (
    DELETE FROM public.push_subscriptions p WHERE p.user_id = _user_id AND p.last_seen_at >= v_desde
    RETURNING p.id, p.endpoint, p.p256dh, p.auth
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(saiu)) INTO v_avisar FROM saiu WHERE NOT v_junto;
  RETURN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'situacao', 'solto', 'telefone', v_fone, 'horarios', v_horarios, 'avisar', v_avisar));
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_comecar_conta_nova(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comecar_conta_nova(uuid, uuid, text) TO service_role;
COMMENT ON FUNCTION public.brizu_comecar_conta_nova(uuid, uuid, text) IS
  'Brizu 3565: aparelho a confirmar tira o número da conta antiga para começar uma nova. Só o servidor, depois do código do WhatsApp.';

-- ── o que vai junto, quando a conta nova prova o número ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_levar_para_a_conta_nova(_nova uuid, _fone text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  m record;
BEGIN
  FOR m IN DELETE FROM private.brizu_mudancas_de_conta d
            WHERE d.telefone = _fone AND d.conta_antiga <> _nova AND d.ate > pg_catalog.now() - interval '1 day'
            RETURNING d.* LOOP
    INSERT INTO private.brizu_contas_separadas (conta_nova, conta_antiga) VALUES (_nova, m.conta_antiga) ON CONFLICT DO NOTHING;
    -- a ficha e o pagamento não mudam: quem marcou é que vê, remarca e cancela
    UPDATE public.appointments a SET agendado_por = _nova
     WHERE a.agendado_por = m.conta_antiga AND a.created_at >= m.desde AND a.created_at <= m.ate;
    UPDATE public.sofia_threads t SET user_id = _nova
     WHERE t.user_id = m.conta_antiga AND t.created_at >= m.desde AND t.created_at <= m.ate;
    UPDATE public.shop_reviews r SET user_id = _nova
     WHERE r.user_id = m.conta_antiga AND r.created_at >= m.desde AND r.created_at <= m.ate
       AND NOT EXISTS (SELECT 1 FROM public.shop_reviews j WHERE j.shop_id = r.shop_id AND j.user_id = _nova);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_levar_para_a_conta_nova(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  '  PERFORM private.brizu_cadastro_ligar(_user_id, ''phone'', true);',
  '  PERFORM private.brizu_cadastro_ligar(_user_id, ''phone'', true);
  PERFORM private.brizu_levar_para_a_conta_nova(_user_id, _fone);');

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''private.brizu_numeros_soltos'', ',
  '(''private.brizu_mudancas_de_conta'', ''ate < pg_catalog.now() - interval ''''1 day''''''),
      (''private.brizu_numeros_soltos'', ');

-- a conta antiga perdeu a porta sem pedir: quem ainda está dentro dela põe e-mail e senha sem entrar de novo
SELECT pg_temp.trocar(
  'public.brizu_conta_ficou_sem_porta(uuid)',
  's.motivo = ''nao_fui_eu''',
  's.motivo IN (''nao_fui_eu'', ''comecou_conta_nova'')');

-- ── a conta nova marca horário onde a ficha antiga ainda tem o número ───────────────────────────────────────────────────────────
-- as fichas deste estabelecimento com o número que saiu de uma conta, sem ninguém confirmar, para quem prova o número hoje
CREATE FUNCTION private.brizu_fichas_do_dono_anterior(_loja uuid, _conta uuid, _fone text)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(c.id), '{}')
    FROM public.clients c
    JOIN private.brizu_ficha_numero n ON n.client_id = c.id AND n.saiu_em > coalesce(n.confirmado_em, '-infinity')
   WHERE c.shop_id = _loja AND c.anonimizada_em IS NULL
     AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
     AND _conta IS DISTINCT FROM coalesce(c.auth_user_id, c.user_id)
     AND EXISTS (SELECT 1 FROM auth.users u
                  WHERE u.id = _conta AND u.phone_confirmed_at IS NOT NULL AND u.deleted_at IS NULL
                    AND NOT coalesce(u.is_anonymous, false) AND u.is_sso_user IS NOT TRUE
                    AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
                    AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone));
$$;
REVOKE ALL ON FUNCTION private.brizu_fichas_do_dono_anterior(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '  _achou boolean := false;
BEGIN',
  '  _achou boolean := false;
  -- 20261124003565: fichas de quem usava o número antes
  _do_anterior uuid[] := ''{}'';
BEGIN');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at',
  '    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
    AND c.id <> ALL (_do_anterior)
  ORDER BY c.created_at');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica',
  '  IF _conta_logada IS NOT NULL THEN
    _do_anterior := private.brizu_fichas_do_dono_anterior(_shop_id, _conta_logada, _fone);
  END IF;
  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica');
-- as fichas do dono anterior não ocupam o número para quem o recebeu. Havendo a de mais alguém, vale a ficha a conferir da 20261124003411
SELECT pg_temp.trocar(
  'private.brizu_ficha_pendente_da_reserva(uuid,text,text)',
  '_nome text)',
  '_nome text, _do_anterior uuid[])');
DROP FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text);
REVOKE ALL ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text, uuid[]) IS
  'Brizu 3411: ficha a conferir para a reserva sem login num número de quem tem conta. NULL = livre, sem contar as fichas do dono anterior (3565).';
SELECT pg_temp.trocar(
  'private.brizu_ficha_pendente_da_reserva(uuid,text,text,uuid[])',
  '     AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
   ORDER BY c.telefone_em_conciliacao, c.created_at, c.id',
  '     AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
     AND c.id <> ALL (_do_anterior)
   ORDER BY c.telefone_em_conciliacao, c.created_at, c.id');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name);',
  '      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name, _do_anterior);');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,',
  '    -- a ficha de quem usava o número antes sai do caminho; a equipe corrige o telefone dela na conciliação
    UPDATE public.clients c SET telefone_em_conciliacao = true
     WHERE c.id = ANY (_do_anterior) AND NOT c.telefone_em_conciliacao;
    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '                 THEN _conta_logada END)
    RETURNING id INTO _client;',
  '                 THEN _conta_logada END)
    RETURNING id INTO _client;
    PERFORM private.brizu_troca_de_telefone_conciliar(_shop_id, f.id, _client) FROM unnest(_do_anterior) AS f(id);');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
