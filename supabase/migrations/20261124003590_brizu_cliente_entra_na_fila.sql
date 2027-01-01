-- 20261124003590: o cliente entra na lista de espera, vê os pedidos dele e sai (R62 A4, roteiro item 1.158)
--
-- Antes: só a equipe punha alguém na lista. Quem achava o dia cheio ia embora.
--
-- Agora, para quem entrou na conta e tem o telefone confirmado nela:
--   - no dia sem horário, pede o aviso, com o serviço e o profissional (ou qualquer um);
--   - vê os próprios pedidos e sai quando quiser, também com o plano do estabelecimento vencido.
-- O aviso, a ordem e "a vaga é de quem reservar primeiro" continuam os da 20261124003417.
--
-- Sem conta não entra: ninguém põe o telefone de outra pessoa para receber mensagem. A tabela continua fechada ao cliente,
-- que passa por estas rotinas. Os limites estão só em private.brizu_limites_da_fila.
-- Desfazer: docs/deploy/rollback/20261124003590-desfaz-cliente-entra-na-fila.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3590: o trecho não aparece uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- quem pediu. Nulo = a equipe pôs. A conta excluída leva os pedidos dela
ALTER TABLE public.barber_waiting_list ADD COLUMN pedido_por uuid REFERENCES auth.users (id) ON DELETE CASCADE;
CREATE INDEX barber_waiting_list_pedido_por_idx ON public.barber_waiting_list (pedido_por) WHERE pedido_por IS NOT NULL;
COMMENT ON COLUMN public.barber_waiting_list.pedido_por IS
  'A conta de quem pediu o aviso pelo app (brizu_entrar_na_fila). Nulo: a equipe pôs a pessoa na lista. A API não escolhe este valor.';

-- a tabela só entrega à API coluna a coluna, e a equipe lê pela visão (20261124003514): a nova entra nas duas
GRANT SELECT (pedido_por) ON public.barber_waiting_list TO authenticated;
CREATE OR REPLACE VIEW public.fila_de_espera WITH (security_barrier = true, security_invoker = false) AS
SELECT f.id, f.shop_id, f.client_id, f.service_id, f.professional_id, f.window_start, f.window_end, f.status, f.offered_at,
       f.offered_appointment_id,
       CASE WHEN NOT (SELECT private.brizu_em_suporte()) THEN f.notes END AS notes,
       f.created_at, f.updated_at, f.pedido_por
  FROM public.barber_waiting_list f
 WHERE public.is_shop_staff(f.shop_id, (SELECT auth.uid()));

-- a equipe mexe na linha pela API, mas não diz quem pediu
CREATE FUNCTION private.brizu_fila_quem_pediu_nao_muda() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  NEW.pedido_por := CASE WHEN TG_OP = 'UPDATE' THEN OLD.pedido_por END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_fila_quem_pediu_nao_muda() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_fila_quem_pediu_nao_muda
  BEFORE INSERT OR UPDATE ON public.barber_waiting_list
  FOR EACH ROW WHEN (current_user IN ('authenticated', 'anon'))
  EXECUTE FUNCTION private.brizu_fila_quem_pediu_nao_muda();

-- dias: os mesmos que a página de agendamento oferece (DIAS_NA_ETAPA_DE_DATA)
CREATE FUNCTION private.brizu_limites_da_fila(OUT pedidos_abertos integer, OUT dias integer)
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$ SELECT 3, 14 $$;
COMMENT ON FUNCTION private.brizu_limites_da_fila() IS
  'Quantos pedidos em aberto uma pessoa pode ter em cada estabelecimento, e para quantos dias a contar de hoje.';
REVOKE ALL ON FUNCTION private.brizu_limites_da_fila() FROM PUBLIC, anon, authenticated, service_role;

-- a página diz antes se há aviso: agenda aberta, plano em dia e WhatsApp ligado (a mesma escolha de canal do envio)
CREATE FUNCTION public.brizu_fila_disponivel(_shop_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT private.shop_is_bookable(_shop_id) IS TRUE
     AND private.brizu_loja_aceita_escrita(_shop_id) IS TRUE
     AND EXISTS (
       SELECT 1 FROM public.shops AS s
        WHERE s.id = _shop_id
          AND CASE WHEN s.active_whatsapp_provider = 'meta'
                   THEN EXISTS (SELECT 1 FROM public.integration_providers AS i
                                 WHERE i.shop_id = s.id AND i.kind = 'whatsapp' AND i.provider = 'cloud_api' AND i.enabled)
                   ELSE s.whatsapp_status = 'connected' END)
$$;
COMMENT ON FUNCTION public.brizu_fila_disponivel(uuid) IS
  'O estabelecimento avisa por WhatsApp quando abre vaga? Só sim ou não, para a página de agendamento.';
REVOKE ALL ON FUNCTION public.brizu_fila_disponivel(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_fila_disponivel(uuid) TO anon, authenticated;

CREATE FUNCTION public.brizu_entrar_na_fila(_shop_id uuid, _dia date, _service_id uuid, _professional_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_fone text;
  v_fuso text;
  v_hoje date;
  v_inicio timestamptz;
  v_fim timestamptz;
  v_ficha uuid;
  v_nome text;
  v_limite record;
  -- fichas de quem usava o número antes (20261124003565)
  v_anteriores uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'entre na sua conta' USING ERRCODE = '42501';
  END IF;
  -- a mesma prova da reserva com conta: confirmado, e com a prova gravada para o número atual
  SELECT private.brizu_cadastro_fone_da_conta(u.phone) INTO v_fone
    FROM auth.users AS u
   WHERE u.id = v_uid AND u.phone_confirmed_at IS NOT NULL AND u.deleted_at IS NULL
     AND NOT coalesce(u.is_anonymous, false) AND u.is_sso_user IS NOT TRUE;
  IF v_fone IS NULL OR private.brizu_cadastro_tem_prova(v_uid, 'phone', v_fone) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'telefone_sem_confirmar');
  END IF;
  IF public.brizu_fila_disponivel(_shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'indisponivel');
  END IF;

  SELECT * INTO v_limite FROM private.brizu_limites_da_fila();
  SELECT s.timezone INTO v_fuso FROM public.shops AS s WHERE s.id = _shop_id;
  v_hoje := (now() AT TIME ZONE v_fuso)::date;
  IF _dia IS NULL OR _dia < v_hoje OR _dia >= v_hoje + v_limite.dias THEN
    RETURN jsonb_build_object('ok', false, 'code', 'dia_fora');
  END IF;
  -- o serviço e quem atende são deste estabelecimento, estão no cadastro e combinam
  IF NOT EXISTS (
       SELECT 1 FROM public.services AS sv
         JOIN public.professional_services AS ps ON ps.service_id = sv.id
         JOIN public.professionals AS p ON p.id = ps.professional_id AND p.shop_id = sv.shop_id AND p.active
        WHERE sv.id = _service_id AND sv.shop_id = _shop_id AND sv.active
          AND (_professional_id IS NULL OR p.id = _professional_id)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'oferta_mudou');
  END IF;

  -- um pedido por vez da mesma pessoa neste estabelecimento: dois cliques não viram dois, nem furam o limite
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_entrar_na_fila:' || _shop_id::text || ':' || v_uid::text, 0));
  -- como na reserva: a ficha deste número que é da conta, ou a que ainda não é de ninguém. O aviso vai para o número provado
  v_anteriores := private.brizu_fichas_do_dono_anterior(_shop_id, v_uid, v_fone);
  SELECT c.id INTO v_ficha FROM public.clients AS c
   WHERE c.shop_id = _shop_id
     AND private.brizu_cadastro_fone_nacional(c.phone) = v_fone AND private.brizu_fone_nacional_valido(c.phone)
     AND c.id <> ALL (v_anteriores)
     AND (c.auth_user_id = v_uid OR c.user_id = v_uid
          OR (c.auth_user_id IS NULL AND c.user_id IS NULL AND NOT c.telefone_em_conciliacao))
   ORDER BY (c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL) DESC, c.created_at, c.id LIMIT 1;
  -- ficha arquivada não recebe a oferta de vaga (20261124003417): entrar seria esperar um aviso que não vem
  IF private.brizu_numero_bloqueado(_shop_id, v_fone, v_ficha)
     OR EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = v_ficha AND c.archived_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'fale_com_o_estabelecimento');
  END IF;

  v_inicio := _dia::timestamp AT TIME ZONE v_fuso;
  v_fim := (_dia + 1)::timestamp AT TIME ZONE v_fuso;
  IF EXISTS (
       SELECT 1 FROM public.barber_waiting_list AS w
        WHERE w.pedido_por = v_uid AND w.shop_id = _shop_id AND w.status = 'waiting' AND w.window_end = v_fim
          AND w.service_id = _service_id AND w.professional_id IS NOT DISTINCT FROM _professional_id) THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF (SELECT count(*) FROM public.barber_waiting_list AS w
       WHERE w.pedido_por = v_uid AND w.shop_id = _shop_id AND w.status = 'waiting' AND w.window_end > now())
     >= v_limite.pedidos_abertos THEN
    RETURN jsonb_build_object('ok', false, 'code', 'limite');
  END IF;

  IF v_ficha IS NULL THEN
    SELECT coalesce(nullif(btrim(p.full_name), ''), 'Cliente') INTO v_nome FROM public.profiles AS p WHERE p.id = v_uid;
    v_nome := coalesce(v_nome, 'Cliente');
    -- número na ficha de outra conta: o pedido entra numa ficha a conferir. Livre: nasce ligada a esta conta
    v_ficha := private.brizu_ficha_pendente_da_reserva(_shop_id, v_fone, v_nome, v_anteriores);
    IF v_ficha IS NULL THEN
      -- como na reserva (20261124003565): a ficha de quem usava o número antes sai do caminho e vai para a conferência
      UPDATE public.clients AS c SET telefone_em_conciliacao = true
       WHERE c.id = ANY (v_anteriores) AND NOT c.telefone_em_conciliacao;
      INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
      VALUES (_shop_id, v_nome, v_fone,
              CASE WHEN NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.shop_id = _shop_id AND c.auth_user_id = v_uid)
                   THEN v_uid END)
      RETURNING id INTO v_ficha;
      PERFORM private.brizu_troca_de_telefone_conciliar(_shop_id, f.id, v_ficha) FROM unnest(v_anteriores) AS f(id);
    ELSIF EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = v_ficha AND c.archived_at IS NOT NULL) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'fale_com_o_estabelecimento');
    END IF;
  END IF;

  INSERT INTO public.barber_waiting_list (shop_id, client_id, service_id, professional_id, window_start, window_end, pedido_por)
  VALUES (_shop_id, v_ficha, _service_id, _professional_id, greatest(v_inicio, now()), v_fim, v_uid);
  RETURN jsonb_build_object('ok', true);
EXCEPTION
  -- a ficha deste número nasceu em outro pedido no mesmo instante
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code', 'tente_de_novo');
END;
$$;
COMMENT ON FUNCTION public.brizu_entrar_na_fila(uuid, date, uuid, uuid) IS
  'A pessoa logada, com telefone confirmado, pede aviso de vaga num dia. Repetir o mesmo pedido não cria outro.';
REVOKE ALL ON FUNCTION public.brizu_entrar_na_fila(uuid, date, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_entrar_na_fila(uuid, date, uuid, uuid) TO authenticated;

CREATE FUNCTION public.brizu_minhas_esperas() RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'entre na sua conta' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', w.id,
             'dia', to_char((w.window_end - interval '1 second') AT TIME ZONE s.timezone, 'YYYY-MM-DD'),
             'estabelecimento', s.name, 'slug', s.slug, 'servico', sv.name, 'profissional', p.name,
             'avisada', w.offered_at IS NOT NULL) ORDER BY w.window_end, w.created_at), '[]'::jsonb)
      FROM public.barber_waiting_list AS w
      JOIN public.shops AS s ON s.id = w.shop_id
      LEFT JOIN public.services AS sv ON sv.id = w.service_id
      LEFT JOIN public.professionals AS p ON p.id = w.professional_id
     WHERE w.pedido_por = auth.uid() AND w.status = 'waiting' AND w.window_end > now()
       -- aparelho ainda por confirmar só vê o que foi pedido depois de entrar (20261124003479)
       AND public.brizu_sessao_ve(w.client_id, w.created_at)
       AND w.id NOT IN (SELECT public.brizu_fila_quem_reservou(w.shop_id)));
END;
$$;
COMMENT ON FUNCTION public.brizu_minhas_esperas() IS
  'Os pedidos de aviso de vaga ainda em aberto de quem está logado. Só os que a própria pessoa fez.';
REVOKE ALL ON FUNCTION public.brizu_minhas_esperas() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_minhas_esperas() TO authenticated;

CREATE FUNCTION public.brizu_sair_da_fila(_id uuid) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'entre na sua conta' USING ERRCODE = '42501';
  END IF;
  -- pedido de outra pessoa e pedido que não existe respondem igual
  DELETE FROM public.barber_waiting_list AS w WHERE w.id = _id AND w.pedido_por = auth.uid();
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_sair_da_fila(uuid) IS
  'A pessoa logada desiste do próprio pedido de aviso. Livre também com o plano do estabelecimento vencido.';
REVOKE ALL ON FUNCTION public.brizu_sair_da_fila(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sair_da_fila(uuid) TO authenticated;

-- a cópia do titular traz também o pedido que caiu numa ficha a conferir, ainda sem ligação com a conta
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  $de$   WHERE w.client_id = ANY (v_fichas) AND w.created_at >= private.brizu_ficha_corte(w.client_id, _user_id);$de$,
  $para$   WHERE (w.client_id = ANY (v_fichas) AND w.created_at >= private.brizu_ficha_corte(w.client_id, _user_id)) OR w.pedido_por = _user_id;$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
