-- Confirmar o número pelo WhatsApp ao marcar sem conta (item 1.188). Depois da 20261124003411 e da 20261124003436.
-- A página mostra um código, a pessoa o manda ao WhatsApp do estabelecimento, e o número de quem mandou é a prova.
-- Desligado de fábrica. A exigência fica dentro da reserva: chamar a rota ou a função direto não escapa.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3448: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- Valores de partida, num lugar só. Ninguém mediu uso real ainda.
CREATE FUNCTION private.brizu_prazos_da_prova() RETURNS TABLE (para_confirmar interval, para_usar interval)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT interval '10 minutes', interval '30 minutes' $$;
COMMENT ON FUNCTION private.brizu_prazos_da_prova() IS
  'Brizu 3448: quanto tempo a pessoa tem para mandar a mensagem e, depois de confirmada, para marcar.';

-- A linha existe = ligado. no_ar é o que o servidor viu na última consulta ao vivo; sem conexão a exigência fica suspensa.
CREATE TABLE private.brizu_prova_ligada (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  ligada_em timestamptz NOT NULL DEFAULT now(),
  ligada_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  no_ar boolean NOT NULL DEFAULT false,
  numero text CHECK (numero ~ '^[0-9]{8,15}$'),
  conferida_em timestamptz,
  caiu_em timestamptz,
  CHECK (NOT no_ar OR (numero IS NOT NULL AND caiu_em IS NULL))
);
CREATE INDEX brizu_prova_ligada_por_idx ON private.brizu_prova_ligada (ligada_por);
COMMENT ON TABLE private.brizu_prova_ligada IS
  'Brizu 3448: estabelecimentos que pedem a confirmação do número. numero = o WhatsApp do estabelecimento, para abrir a conversa.';

-- Segredo e código só em resumo. O telefone sai 1 hora depois de a prova não servir mais (brizu_descartar_vencidos).
CREATE TABLE private.brizu_prova_do_numero (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  fone text NOT NULL,
  segredo_hash text NOT NULL,
  codigo_hash text NOT NULL,
  vence_em timestamptz NOT NULL,
  confirmada_em timestamptz,
  outro_numero_em timestamptz,
  sem_numero_em timestamptz,
  usada_em timestamptz
);
CREATE INDEX brizu_prova_do_numero_codigo_idx ON private.brizu_prova_do_numero (shop_id, codigo_hash);
CREATE INDEX brizu_prova_do_numero_vence_idx ON private.brizu_prova_do_numero (vence_em);
COMMENT ON TABLE private.brizu_prova_do_numero IS
  'Brizu 3448: pedidos de confirmação do número. O segredo fica no navegador; o código vai na mensagem.';
ALTER TABLE private.brizu_prova_ligada ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_prova_do_numero ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_prova_ligada, private.brizu_prova_do_numero FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE private.brizu_reserva_sem_login ADD COLUMN numero_provado boolean NOT NULL DEFAULT false;

CREATE FUNCTION private.brizu_resumo_da_prova(_texto text) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$ SELECT encode(sha256(convert_to(_texto, 'UTF8')), 'hex') $$;

-- o código dentro da mensagem, ou NULL. Sem I, O, 0 e 1, que se confundem ao copiar à mão
CREATE FUNCTION private.brizu_codigo_da_prova(_texto text) RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT upper((regexp_match(_texto, '\mBZ-?([2-9A-HJ-NP-Z]{8})\M', 'i'))[1]) $$;

-- A mensagem é uma confirmação pedida por este estabelecimento? Texto parecido sem pedido é mensagem comum.
CREATE FUNCTION private.brizu_e_prova_do_numero(_shop uuid, _texto text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_prova_do_numero p
     WHERE p.shop_id = _shop
       AND p.codigo_hash = private.brizu_resumo_da_prova(private.brizu_codigo_da_prova(_texto)));
$$;

CREATE FUNCTION private.brizu_prova_exigida(_shop uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT EXISTS (SELECT 1 FROM private.brizu_prova_ligada l WHERE l.shop_id = _shop AND l.no_ar) $$;

-- Gasta a prova que este navegador apresentou (brizu_reservar_com_prova pôs o id na transação). Duas reservas ao mesmo
-- tempo com a mesma prova: a segunda espera a primeira e não a encontra mais.
CREATE FUNCTION private.brizu_gastar_prova(_shop uuid, _fone text) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE private.brizu_prova_do_numero p
     SET usada_em = now()
    FROM private.brizu_prazos_da_prova() z
   WHERE p.id = nullif(current_setting('brizu.prova_apresentada', true), '')::uuid
     AND p.shop_id = _shop AND p.fone = _fone
     AND p.usada_em IS NULL AND p.confirmada_em > now() - z.para_usar;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION private.brizu_prazos_da_prova(), private.brizu_resumo_da_prova(text), private.brizu_codigo_da_prova(text),
  private.brizu_e_prova_do_numero(uuid, text), private.brizu_prova_exigida(uuid), private.brizu_gastar_prova(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- A. Dentro da reserva. Horário, bloqueio e limite já foram conferidos: ninguém confirma o número à toa.
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$de$    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;
$de$,
$para$    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  -- 20261124003448: só a página, e só para quem não entrou na conta (book_appointment_guest_com_reserva liga o sinal)
  IF coalesce(current_setting('brizu.confere_numero', true), '') = 'sim' THEN
    IF private.brizu_gastar_prova(_shop_id, _fone) THEN
      PERFORM set_config('brizu.numero_provado', 'sim', true);
    ELSIF private.brizu_prova_exigida(_shop_id) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'confirmar_numero'::text;
      RETURN;
    END IF;
  END IF;
$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
$de$,
$para$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  PERFORM set_config('brizu.confere_numero', CASE WHEN _auth_user_id IS NULL THEN 'sim' ELSE '' END, true);
  PERFORM set_config('brizu.numero_provado', '', true);
$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$  PERFORM set_config('brizu.agendamento_conta', '', true);
$de$,
$para$  PERFORM set_config('brizu.agendamento_conta', '', true);
  PERFORM set_config('brizu.confere_numero', '', true);
$para$);
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$de$    INSERT INTO private.brizu_reserva_sem_login (appointment_id)
    SELECT _r.appointment_id
$de$,
$para$    INSERT INTO private.brizu_reserva_sem_login (appointment_id, numero_provado)
    SELECT _r.appointment_id, coalesce(current_setting('brizu.numero_provado', true), '') = 'sim'
$para$);
-- com a confirmação valendo, só conta contra o número o que foi marcado com prova ou pelo WhatsApp: reservas falsas de antes
-- não gastam o limite do dono do número
SELECT pg_temp.trocar(
  'private.brizu_freio_do_numero(uuid,text,uuid,timestamptz,timestamptz)',
$de$     WHERE a.shop_id = _shop AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
$de$,
$para$     WHERE a.shop_id = _shop AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
       AND (r.numero_provado OR NOT r.pela_pagina OR NOT (SELECT private.brizu_prova_exigida(_shop)))
$para$);

-- B. O pedido, a mensagem e a espera. Só o servidor chama.
CREATE FUNCTION public.brizu_pedir_prova_do_numero(_shop_id uuid, _telefone text) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_segredo text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_codigo text;
  v_id uuid;
  v_vence timestamptz;
  v_numero text;
BEGIN
  SELECT l.numero INTO v_numero FROM private.brizu_prova_ligada l WHERE l.shop_id = _shop_id AND l.no_ar;
  IF NOT FOUND OR NOT private.brizu_fone_nacional_valido(_telefone) THEN
    RETURN NULL;
  END IF;
  -- 32 símbolos: cada byte vira um deles sem favorecer nenhum
  SELECT string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', (get_byte(b.v, i) % 32) + 1, 1), '' ORDER BY i) INTO v_codigo
    FROM (SELECT extensions.gen_random_bytes(8) AS v) b, generate_series(0, 7) i;
  INSERT INTO private.brizu_prova_do_numero (shop_id, fone, segredo_hash, codigo_hash, vence_em)
  SELECT _shop_id, private.brizu_cadastro_fone_nacional(_telefone), private.brizu_resumo_da_prova(v_segredo),
         private.brizu_resumo_da_prova(v_codigo), now() + z.para_confirmar
    FROM private.brizu_prazos_da_prova() z
  RETURNING id, vence_em INTO v_id, v_vence;
  RETURN jsonb_build_object('pedido', v_id, 'segredo', v_segredo, 'codigo', 'BZ-' || v_codigo, 'vence_em', v_vence, 'numero', v_numero);
END $$;
COMMENT ON FUNCTION public.brizu_pedir_prova_do_numero(uuid, text) IS
  'Brizu 3448: abre um pedido de confirmação do número. O segredo e o código só existem nesta resposta. NULL = não se aplica. Só o servidor.';

-- NULL = mensagem comum. _telefone NULL = o WhatsApp não disse o número de quem mandou.
CREATE FUNCTION public.brizu_receber_prova_do_numero(_shop_id uuid, _texto text, _telefone text) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  p private.brizu_prova_do_numero;
BEGIN
  SELECT * INTO p
    FROM private.brizu_prova_do_numero x
   WHERE x.shop_id = _shop_id
     AND x.codigo_hash = private.brizu_resumo_da_prova(private.brizu_codigo_da_prova(_texto))
   ORDER BY x.vence_em DESC LIMIT 1
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF p.confirmada_em IS NOT NULL OR p.vence_em <= now() THEN
    RETURN 'sem_efeito';
  END IF;
  IF nullif(regexp_replace(coalesce(_telefone, ''), '[^0-9]', '', 'g'), '') IS NULL THEN
    UPDATE private.brizu_prova_do_numero SET sem_numero_em = now() WHERE id = p.id;
    RETURN 'sem_numero';
  END IF;
  -- o WhatsApp manda sempre o DDI: só o 55 prova número do Brasil (um estrangeiro pode ter os mesmos dígitos)
  IF regexp_replace(_telefone, '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
     AND private.brizu_cadastro_fone_nacional(_telefone) = p.fone THEN
    UPDATE private.brizu_prova_do_numero SET confirmada_em = now() WHERE id = p.id;
    RETURN 'confirmada';
  END IF;
  UPDATE private.brizu_prova_do_numero SET outro_numero_em = now() WHERE id = p.id;
  RETURN 'outro_numero';
END $$;
COMMENT ON FUNCTION public.brizu_receber_prova_do_numero(uuid, text, text) IS
  'Brizu 3448: a mensagem recebida confirma um pedido deste estabelecimento? _telefone é o de quem mandou, dito pelo WhatsApp. Só o servidor.';

-- pedido que não existe, segredo errado, vencido e já usado respondem igual
CREATE FUNCTION public.brizu_situacao_da_prova(_pedido uuid, _segredo text, _shop_id uuid DEFAULT NULL) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT CASE
             WHEN p.usada_em IS NOT NULL THEN 'vencida'
             WHEN p.confirmada_em IS NOT NULL THEN CASE WHEN p.confirmada_em > now() - z.para_usar THEN 'confirmada' ELSE 'vencida' END
             WHEN p.vence_em <= now() THEN 'vencida'
             WHEN p.outro_numero_em IS NOT NULL AND p.outro_numero_em >= coalesce(p.sem_numero_em, p.outro_numero_em) THEN 'outro_numero'
             WHEN p.sem_numero_em IS NOT NULL THEN 'sem_numero'
             ELSE 'esperando'
           END
      FROM private.brizu_prova_do_numero p CROSS JOIN private.brizu_prazos_da_prova() z
     WHERE p.id = _pedido AND p.segredo_hash = private.brizu_resumo_da_prova(_segredo)
       AND (_shop_id IS NULL OR p.shop_id = _shop_id)), 'vencida');
$$;
COMMENT ON FUNCTION public.brizu_situacao_da_prova(uuid, text, uuid) IS
  'Brizu 3448: o que a página mostra enquanto espera. Só responde a quem tem o segredo do pedido; com _shop_id, só se for desse estabelecimento. Só o servidor.';

-- a reserva da página com a prova deste navegador. Prova que não serve não é erro aqui: a reserva decide se ela era precisa
CREATE FUNCTION public.brizu_reservar_com_prova(
  _pedido uuid, _segredo text,
  _shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamptz, _ends_at timestamptz,
  _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL, _notes text DEFAULT NULL, _idempotency_key text DEFAULT NULL,
  _auth_user_id uuid DEFAULT NULL, _atendido_nome text DEFAULT NULL, _declaracao_versao text DEFAULT NULL)
RETURNS TABLE (ok boolean, appointment_id uuid, client_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM set_config('brizu.prova_apresentada', coalesce((
    SELECT p.id::text FROM private.brizu_prova_do_numero p
     WHERE p.id = _pedido AND p.segredo_hash = private.brizu_resumo_da_prova(_segredo)), ''), true);
  RETURN QUERY SELECT r.ok, r.appointment_id, r.client_id, r.error
    FROM public.book_appointment_guest_com_reserva(
      _shop_id, _professional_id, _service_id, _starts_at, _ends_at, _guest_name, _guest_phone, _guest_email, _notes,
      _idempotency_key, _auth_user_id, _atendido_nome, _declaracao_versao) r;
  PERFORM set_config('brizu.prova_apresentada', '', true);
END $$;
COMMENT ON FUNCTION public.brizu_reservar_com_prova(uuid, text, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text) IS
  'Brizu 3448: book_appointment_guest_com_reserva apresentando a confirmação do número. Só o servidor.';

-- C. A conexão, vista pelo servidor antes de cada reserva sem conta. NULL = o estabelecimento não pede confirmação.
CREATE FUNCTION public.brizu_conexao_da_prova(_shop_id uuid) RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT coalesce(l.conferida_em, '-infinity') FROM private.brizu_prova_ligada l WHERE l.shop_id = _shop_id $$;
COMMENT ON FUNCTION public.brizu_conexao_da_prova(uuid) IS
  'Brizu 3448: quando a conexão foi vista pela última vez. NULL = o estabelecimento não pede confirmação. Só o servidor.';

-- _numero NULL = o WhatsApp do estabelecimento está desconectado
CREATE FUNCTION public.brizu_gravar_conexao_da_prova(_shop_id uuid, _numero text) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE private.brizu_prova_ligada l
     SET no_ar = _numero IS NOT NULL, numero = coalesce(_numero, l.numero), conferida_em = now(),
         -- a mesma queda guarda a primeira hora: um aviso por queda
         caiu_em = CASE WHEN _numero IS NULL THEN coalesce(l.caiu_em, now()) END
   WHERE l.shop_id = _shop_id;
$$;
COMMENT ON FUNCTION public.brizu_gravar_conexao_da_prova(uuid, text) IS
  'Brizu 3448: o que o servidor viu ao vivo. Sem conexão a exigência fica suspensa e volta sozinha. Só o servidor.';

REVOKE ALL ON FUNCTION public.brizu_pedir_prova_do_numero(uuid, text), public.brizu_receber_prova_do_numero(uuid, text, text),
  public.brizu_situacao_da_prova(uuid, text, uuid), public.brizu_conexao_da_prova(uuid), public.brizu_gravar_conexao_da_prova(uuid, text),
  public.brizu_reservar_com_prova(uuid, text, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_prova_do_numero(uuid, text), public.brizu_receber_prova_do_numero(uuid, text, text),
  public.brizu_situacao_da_prova(uuid, text, uuid), public.brizu_conexao_da_prova(uuid), public.brizu_gravar_conexao_da_prova(uuid, text),
  public.brizu_reservar_com_prova(uuid, text, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)
  TO service_role;

-- D. Configurações: a gerência vê; dona, sócia e administração ligam.
CREATE FUNCTION public.brizu_confirmacao_do_numero(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_gerencia_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT jsonb_build_object('ligada_em', l.ligada_em, 'no_ar', coalesce(l.no_ar, false), 'numero', l.numero, 'caiu_em', l.caiu_em,
                              'pode_mudar', public.is_shop_owner(_shop_id, auth.uid()) IS TRUE)
      FROM (SELECT 1) um LEFT JOIN private.brizu_prova_ligada l ON l.shop_id = _shop_id);
END $$;
COMMENT ON FUNCTION public.brizu_confirmacao_do_numero(uuid) IS
  'Brizu 3448: se o estabelecimento pede a confirmação do número e se ela está valendo. Dona, sócia, administração e gerência.';

-- ligar aqui não basta para exigir: a exigência só vale depois que o servidor vir o WhatsApp conectado
CREATE FUNCTION public.brizu_ligar_confirmacao_do_numero(_shop_id uuid, _ligar boolean) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ligar IS NULL THEN
    RAISE EXCEPTION 'escolha inválida' USING ERRCODE = '22023';
  END IF;
  IF _ligar THEN
    IF NOT EXISTS (SELECT 1 FROM private.brizu_plano_acesso(_shop_id) p WHERE p.access IN ('FULL', 'TRIAL', 'GRACE')) THEN
      RAISE EXCEPTION 'plano_sem_acesso' USING ERRCODE = '55000';
    END IF;
    INSERT INTO private.brizu_prova_ligada (shop_id, ligada_por) VALUES (_shop_id, auth.uid()) ON CONFLICT (shop_id) DO NOTHING;
  ELSE
    DELETE FROM private.brizu_prova_ligada l WHERE l.shop_id = _shop_id;
  END IF;
  IF FOUND THEN
    INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, entity_id)
    VALUES (_shop_id, auth.uid(), CASE WHEN _ligar THEN 'confirmacao_do_numero.ligada' ELSE 'confirmacao_do_numero.desligada' END, 'shops', _shop_id);
  END IF;
  RETURN public.brizu_confirmacao_do_numero(_shop_id);
END $$;
COMMENT ON FUNCTION public.brizu_ligar_confirmacao_do_numero(uuid, boolean) IS
  'Brizu 3448: liga ou desliga a confirmação do número. Dona, sócia e administração. Desligar vale mesmo com o plano vencido.';
REVOKE ALL ON FUNCTION public.brizu_confirmacao_do_numero(uuid), public.brizu_ligar_confirmacao_do_numero(uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmacao_do_numero(uuid), public.brizu_ligar_confirmacao_do_numero(uuid, boolean) TO authenticated;

-- o aviso fica no sino enquanto a queda durar, com a hora em que ela começou
SELECT pg_temp.trocar(
  'public.brizu_avisos_do_sino(uuid)',
  'WHERE p.quando IS NOT NULL;',
  'WHERE p.quando IS NOT NULL
  UNION ALL
  SELECT ''reserva.confirmacao_suspensa'', l.caiu_em
    FROM private.brizu_prova_ligada l
   WHERE l.shop_id = _shop_id AND l.caiu_em IS NOT NULL AND public.brizu_gerencia_da_loja(_shop_id, auth.uid());');

-- E. A confirmação aparece na conversa, mas não é conversa: não soma não lida e não chama a equipe.
SELECT pg_temp.trocar(
  'public.bump_wa_conversation()',
  'CASE WHEN NEW.direction = ''inbound'' THEN',
  'CASE WHEN NEW.direction = ''inbound'' AND NOT private.brizu_e_prova_do_numero(NEW.shop_id, NEW.body) THEN');
SELECT pg_temp.trocar(
  'public.detect_human_handoff()',
  'IF NEW.direction <> ''inbound'' OR NEW.body IS NULL THEN',
  'IF NEW.direction <> ''inbound'' OR NEW.body IS NULL OR private.brizu_e_prova_do_numero(NEW.shop_id, NEW.body) THEN');

-- F. 1 hora depois de a prova não servir mais: confirmada no último segundo, ela ainda vale para_usar
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_prova_do_numero'', ''vence_em + (SELECT z.para_usar FROM private.brizu_prazos_da_prova() z) < pg_catalog.now() - interval ''''1 hour''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
