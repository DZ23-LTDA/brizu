-- Trocar só o serviço do atendimento, sem cancelar nem remarcar (item 1.162).
--
-- Antes: o cliente chegava para Corte e pedia Barba, e a equipe tinha de cancelar e marcar de novo.
-- Agora brizu_trocar_servico troca o serviço no mesmo atendimento, com o mesmo profissional e o mesmo começo:
--   - mudou valor ou duração: não grava e responde VALOR_DIFERENTE; a equipe escolhe 'manter' ou 'usar', como na 20261124003443;
--   - comanda aberta: o item do serviço antigo sai e entra o do novo, um só. O clube (20261124003486) é conferido de novo;
--   - pago pela internet: o valor segue no mesmo atendimento. Se passar do valor que fica, recusa e diz o caminho. Nada é
--     cobrado nem devolvido sozinho;
--   - recusa comanda fechada, sessão de pacote, prêmio resgatado, item mudado à mão e pagamento, devolução ou contestação
--     em aberto.
-- Pode ser feita com o atendimento já começado: é na cadeira que o cliente muda de ideia.
--
-- Depende da 20261124003443 (a conta do valor) e da 20261124003486 (o clube).
-- Desfazer: docs/deploy/rollback/20261124003549-desfaz-trocar-servico.sql
-- Prova: tests/sql/trocar-servico.sql e tests/sql/trocar-servico-concorrencia.sh
BEGIN;
SET LOCAL lock_timeout = '5s';

-- soma o evento à regra em vigor: reescrever a lista apagaria o de outra migração. O desfazer deixa a regra como está quando já
-- há troca no histórico, e por isso ela pode já ter o evento
LOCK TABLE public.appointment_status_history IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                    WHERE c.conrelid = 'public.appointment_status_history'::regclass AND c.conname = 'appointment_status_history_evento_check');
BEGIN
  IF v_regra IS NULL OR v_regra !~ '^CHECK \(\(evento = ANY \(ARRAY\[(''[a-z_]+''::text(, )?)+\]\)\)\)$' THEN
    RAISE EXCEPTION '3549: a regra de eventos do histórico não é a esperada: %', coalesce(v_regra, 'ausente');
  END IF;
  IF strpos(v_regra, '''servico''') > 0 THEN
    RETURN;
  END IF;
  ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
  EXECUTE 'ALTER TABLE public.appointment_status_history ADD CONSTRAINT appointment_status_history_evento_check '
    || replace(v_regra, '])))', ', ''servico''::text])))');
END $$;

-- o item da comanda que nasceu do atendimento, se está como nasceu. O que a equipe incluiu tem incluido_por
CREATE FUNCTION private.brizu_item_do_atendimento(_comanda_id uuid, _service_id uuid, _preco numeric) RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT i.id FROM public.comanda_items AS i
   WHERE i.comanda_id = _comanda_id AND i.kind = 'service' AND i.service_id = _service_id AND i.incluido_por IS NULL
     AND i.quantity = 1 AND i.unit_price_cents = round(_preco * 100)::integer
   ORDER BY i.created_at, i.id
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.brizu_item_do_atendimento(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;

-- por que o dinheiro do atendimento não deixa trocar o serviço agora; nulo quando deixa. Quem chama já travou o pagamento
CREATE FUNCTION private.brizu_dinheiro_em_aberto(_appointment_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
    -- a consulta do banco ainda não debitou, mas pode virar contestação
    WHEN bool_or(p.status = 'CHARGEBACK' OR EXISTS (SELECT 1 FROM public.customer_payment_disputes AS d
                                                     WHERE d.payment_id = p.id AND d.situacao IN ('consulta', 'aberta', 'perdida')))
      THEN 'CONTESTACAO_ABERTA'
    WHEN bool_or(EXISTS (SELECT 1 FROM public.customer_payment_refunds AS e
                          WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING'))) THEN 'DEVOLUCAO_ABERTA'
    WHEN bool_or(p.status IN ('PENDING', 'PROCESSING')) THEN 'PAGAMENTO_EM_ANDAMENTO'
  END
    FROM public.customer_payments AS p
   WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL';
$$;
REVOKE ALL ON FUNCTION private.brizu_dinheiro_em_aberto(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_trocar_servico(_appointment_id uuid, _service_id uuid, _servico_visto uuid,
                                            _confirmar_google boolean DEFAULT false,
                                            _confirmar_expediente boolean DEFAULT false, _valor text DEFAULT NULL,
                                            _visto jsonb DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
  a public.appointments%ROWTYPE;
  v_nova public.appointments%ROWTYPE;
  v_comanda public.comandas%ROWTYPE;
  v_loja uuid;
  v_profissional uuid;
  v_recusa text;
  v_atual numeric;
  v_preco numeric;
  v_a_confirmar boolean;
  v_pago numeric;
  v_troca jsonb;
  v_usar boolean;
  v_item uuid;
  v_coberto boolean := false;
  v_fim timestamptz;
  v_segurado timestamptz;
  v_minutos jsonb;
  v_de text;
  v_para text;
  v_centavos integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _appointment_id IS NULL OR _service_id IS NULL OR _valor NOT IN ('manter', 'usar') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava: quem não tem acesso não segura a linha de ninguém
  SELECT x.shop_id, x.professional_id INTO v_loja, v_profissional FROM public.appointments AS x WHERE x.id = _appointment_id;
  IF v_loja IS NULL OR public.brizu_operador_da_agenda(v_loja, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF v_profissional IS NOT NULL THEN
    PERFORM private.trava_profissional(v_profissional);
  END IF;
  SELECT x.* INTO a FROM public.appointments AS x WHERE x.id = _appointment_id FOR UPDATE;
  -- tudo de novo com a linha travada
  IF NOT FOUND OR a.shop_id IS DISTINCT FROM v_loja OR public.brizu_operador_da_agenda(v_loja, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF a.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', a.status::text);
  END IF;
  -- o profissional mudou enquanto esperava: a trava pega foi a do anterior
  IF a.professional_id IS DISTINCT FROM v_profissional THEN
    RETURN jsonb_build_object('ok', false, 'code', 'AGENDA_MEXIDA');
  END IF;

  -- no clube o atendimento vale zero, e o preço combinado fica no uso
  SELECT u.preco INTO v_atual FROM private.usos_do_clube AS u WHERE u.appointment_id = a.id;
  v_atual := coalesce(v_atual, a.price);

  IF a.service_id = _service_id THEN
    -- outra pessoa trocou no meio: só vale se ficou o valor que esta escolheu
    IF _valor IS NOT NULL
       AND jsonb_build_array(v_atual, a.preco_a_confirmar) IS DISTINCT FROM
           (CASE _valor WHEN 'usar' THEN jsonb_build_array(_visto -> 'valor_novo', _visto ->> 'tipo_novo' <> 'fixo')
                        ELSE jsonb_build_array(_visto -> 'valor_atual', _visto -> 'atual_a_confirmar') END) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'JA_TROCADO');
    END IF;
    RETURN jsonb_build_object('ok', true, 'idempotente', true);
  END IF;
  -- a tela mostrava outro serviço: outra pessoa trocou no meio. Repetir um pedido antigo não desfaz o trabalho dela
  IF a.service_id IS DISTINCT FROM _servico_visto THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OUTRA_PESSOA_MUDOU');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.services AS s WHERE s.id = _service_id AND s.shop_id = v_loja AND s.active) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SERVICO_INVALIDO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.professional_services AS ps
                  WHERE ps.shop_id = v_loja AND ps.professional_id = a.professional_id AND ps.service_id = _service_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_NAO_ATENDE');
  END IF;

  -- pagamento antes da comanda: a ordem de quem devolve e de quem fecha
  v_pago := private.brizu_travar_pago_online(a.id) / 100.0;
  v_recusa := private.brizu_dinheiro_em_aberto(a.id);
  IF v_recusa IS NULL AND a.payment_hold_until > clock_timestamp() THEN
    v_recusa := 'PAGAMENTO_EM_ANDAMENTO';
  END IF;
  IF v_recusa IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_recusa);
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointment_status_history AS h WHERE h.appointment_id = a.id AND h.evento = 'pacote') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SESSAO_DE_PACOTE');
  END IF;
  IF EXISTS (SELECT 1 FROM public.loyalty_redemptions AS r WHERE r.appointment_id = a.id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PREMIO_RESGATADO');
  END IF;

  SELECT c.* INTO v_comanda FROM public.comandas AS c
   WHERE c.appointment_id = a.id AND c.status <> 'canceled' FOR UPDATE;
  IF v_comanda.status = 'closed' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COMANDA_FECHADA');
  END IF;
  -- preço zero (clube ou cortesia) não vira item. Com preço, o item tem de estar como nasceu: mudar por cima apagaria um
  -- acerto que a equipe fez à mão
  IF v_comanda.id IS NOT NULL AND a.price > 0 THEN
    v_item := private.brizu_item_do_atendimento(v_comanda.id, a.service_id, a.price);
    IF v_item IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'COMANDA_ALTERADA');
    END IF;
  END IF;

  -- a conta da 3443, com o valor do clube no lugar do zero e a comanda aberta em jogo
  v_troca := private.brizu_valor_na_troca(a.id, a.professional_id, _service_id);
  v_troca := v_troca || jsonb_build_object(
    'valor_atual', v_atual,
    'muda_valor', jsonb_build_array(v_troca -> 'valor_novo', v_troca ->> 'tipo_novo' <> 'fixo')
                    IS DISTINCT FROM jsonb_build_array(v_atual, a.preco_a_confirmar)
                  -- a comanda só cobra valor definido
                  AND (v_comanda.id IS NULL OR v_troca ->> 'tipo_novo' = 'fixo'));
  v_fim := a.starts_at + make_interval(mins => (v_troca ->> 'minutos_novo')::integer);
  v_minutos := CASE WHEN (v_troca ->> 'muda_minutos')::boolean
                    THEN jsonb_build_object('minutos', v_troca -> 'minutos_novo') ELSE '{}'::jsonb END;

  -- só ocupa horário novo se ficou mais longo
  IF v_fim > a.ends_at THEN
    IF EXISTS (SELECT 1 FROM public.appointments AS o
                WHERE o.professional_id = a.professional_id AND o.id <> a.id AND o.status NOT IN ('canceled', 'no_show')
                  AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(a.ends_at, v_fim, '[)')) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO') || v_minutos;
    END IF;
    SELECT max(h.expires_at) INTO v_segurado FROM public.appointment_holds AS h
     WHERE h.professional_id = a.professional_id AND h.expires_at > clock_timestamp()
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(a.ends_at, v_fim, '[)');
    IF v_segurado IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_RESERVADO_PAGAMENTO', 'ate', v_segurado) || v_minutos;
    END IF;
    IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
                WHERE b.shop_id = v_loja AND (b.professional_id IS NULL OR b.professional_id = a.professional_id)
                  AND (b.reason IS NULL OR left(b.reason, 5) <> 'gcal:')
                  AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(a.ends_at, v_fim, '[)')) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO') || v_minutos;
    END IF;
  END IF;

  -- a escolha só vale para o que a pessoa viu
  v_usar := coalesce(_valor = 'usar', false);
  IF (_valor IS NULL AND ((v_troca ->> 'muda_valor')::boolean OR (v_troca ->> 'muda_minutos')::boolean))
     OR (_valor IS NOT NULL
         AND (_visto IS DISTINCT FROM v_troca OR (v_usar AND NOT (v_troca ->> 'muda_valor')::boolean))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_DIFERENTE', 'troca', v_troca);
  END IF;
  v_preco := CASE WHEN v_usar THEN (v_troca ->> 'valor_novo')::numeric ELSE v_atual END;
  v_a_confirmar := CASE WHEN v_usar THEN v_troca ->> 'tipo_novo' <> 'fixo' ELSE a.preco_a_confirmar END;
  IF v_pago > v_preco THEN
    -- a combinar ainda não tem valor: dizer que o cliente pagou mais seria falso
    RETURN jsonb_build_object('ok', false, 'code', CASE WHEN v_a_confirmar THEN 'PAGO_SEM_VALOR' ELSE 'PAGO_MAIOR' END,
                              'pago', v_pago);
  END IF;

  IF v_fim > a.ends_at THEN
    IF NOT coalesce(_confirmar_expediente, false) AND NOT private.brizu_no_expediente(v_loja, a.starts_at, v_fim) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'FORA_DO_EXPEDIENTE');
    END IF;
    IF NOT coalesce(_confirmar_google, false) AND (
         EXISTS (SELECT 1 FROM public.calendar_busy_blocks AS g
                  WHERE g.professional_id = a.professional_id AND g.start_time < v_fim AND g.end_time > a.ends_at)
         OR EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
                     WHERE b.professional_id = a.professional_id AND left(b.reason, 5) = 'gcal:'
                       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(a.ends_at, v_fim, '[)'))) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
    END IF;
  END IF;

  BEGIN
    -- o uso do serviço antigo sai antes: o gatilho do clube devolveria o preço antigo quando o novo também é zero
    DELETE FROM private.usos_do_clube AS u WHERE u.appointment_id = a.id;
    IF v_comanda.id IS NOT NULL THEN
      DELETE FROM public.comanda_items AS i WHERE i.id = v_item;
      -- o uso do serviço novo entra antes da gravação: o gatilho o refaz e zera o preço na mesma gravação. Conferir depois
      -- daria duas gravações, e dois avisos ao cliente
      v_nova := a;
      v_nova.service_id := _service_id;
      v_nova.price := v_preco;
      v_coberto := private.brizu_usar_o_clube(v_nova);
    END IF;
    UPDATE public.appointments AS x
       SET service_id = _service_id, ends_at = v_fim, price = v_preco, preco_a_confirmar = v_a_confirmar
     WHERE x.id = a.id;
    v_centavos := round(v_preco * 100)::integer;
    IF v_comanda.id IS NOT NULL AND NOT v_coberto AND v_centavos > 0 THEN
      INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
      SELECT v_comanda.id, v_loja, 'service', s.id, s.name, v_centavos, 1, v_centavos
        FROM public.services AS s WHERE s.id = _service_id;
    END IF;
  EXCEPTION
    -- última barreira: appointments_no_overlap. Desfaz também o item
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO') || v_minutos;
  END;

  SELECT s.name INTO v_de FROM public.services AS s WHERE s.id = a.service_id;
  SELECT s.name INTO v_para FROM public.services AS s WHERE s.id = _service_id;
  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (a.id, v_loja, 'servico', a.status, a.status, v_uid, 'equipe',
     v_de || ' para ' || v_para
       || CASE WHEN NOT (v_troca ->> 'muda_valor')::boolean THEN ''
               WHEN v_usar THEN '; valor trocado de ' || private.brizu_preco_por_extenso(v_atual, a.preco_a_confirmar)
                 || ' para ' || private.brizu_preco_por_extenso(v_preco, v_a_confirmar)
               ELSE '; valor mantido em ' || private.brizu_preco_por_extenso(v_atual, a.preco_a_confirmar)
                 || '; o do novo serviço seria '
                 || private.brizu_preco_por_extenso((v_troca ->> 'valor_novo')::numeric, v_troca ->> 'tipo_novo' <> 'fixo') END
       || CASE WHEN v_coberto THEN '; incluído no clube' ELSE '' END,
     jsonb_build_object(
       'de', jsonb_build_object('service_id', a.service_id, 'preco', v_atual, 'ends_at', a.ends_at),
       'para', jsonb_build_object('service_id', _service_id, 'preco', v_preco, 'ends_at', v_fim)));

  RETURN jsonb_build_object('ok', true, 'idempotente', false, 'ends_at', v_fim, 'coberto', v_coberto,
    'preco', v_preco, 'a_confirmar', v_a_confirmar, 'pago', v_pago,
    'falta', CASE WHEN v_coberto OR v_a_confirmar THEN NULL ELSE v_preco - v_pago END,
    -- o mesmo serviço incluído à mão (um acompanhante) impede o clube de cobrir este: a equipe confere
    'conferir_clube', NOT v_coberto
      AND EXISTS (SELECT 1 FROM public.comanda_items AS i
                   WHERE i.comanda_id = v_comanda.id AND i.service_id = _service_id AND i.incluido_por IS NOT NULL)
      AND EXISTS (SELECT 1 FROM public.subscriptions AS s
                   WHERE s.shop_id = v_loja AND s.client_id = a.client_id AND s.status = 'active'
                     AND s.benefits_snapshot @> jsonb_build_array(jsonb_build_object('service_id', _service_id))));
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_trocar_servico(uuid, uuid, uuid, boolean, boolean, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_trocar_servico(uuid, uuid, uuid, boolean, boolean, text, jsonb) TO authenticated;
COMMENT ON FUNCTION public.brizu_trocar_servico(uuid, uuid, uuid, boolean, boolean, text, jsonb) IS
  'Troca só o serviço de um atendimento em aberto, com o mesmo profissional e o mesmo começo: quem opera a agenda. Valor ou duração diferente volta VALOR_DIFERENTE, e a equipe escolhe manter ou usar. _servico_visto é o serviço que a tela mostrava: se já é outro, recusa. Acerta o item da comanda aberta e o clube. Não cobra nem devolve.';

COMMIT;
