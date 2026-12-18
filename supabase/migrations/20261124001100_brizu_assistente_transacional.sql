-- Assistente "Configure sua loja": serviços e equipe em UMA transação por loja.
--
-- Antes, o servidor lia, decidia e inseria em chamadas separadas: dois cliques,
-- duas abas ou uma repetição após falha de rede podiam criar profissional ou
-- serviço duplicado e passar do limite de profissionais do plano.
--
-- Agora:
--   * SECURITY INVOKER: roda com a sessão do dono, então o RLS de services,
--     professionals e professional_services (inclusive dz23_professional_limit
--     e dz23_write_gate) continua sendo a autoridade.
--   * Só o DONO da loja chama (owner_id = auth.uid()), e só loja do motor do
--     Brizu (business_type = 'barbearia', o mesmo de complete_barber_onboarding).
--   * pg_advisory_xact_lock por loja: chamadas simultâneas do assistente para
--     a mesma loja rodam uma de cada vez; a leitura "já existe?" e a inserção
--     ficam no mesmo lock e na mesma transação.
--   * Limite de profissionais do plano conferido EXPLICITAMENTE dentro do lock,
--     antes de cada inserção, com dz23_within_professional_limit (a mesma regra
--     da política RLS dz23_professional_limit; conta também quem acabou de
--     entrar nesta transação): quem não cabe volta em "nao_criados" e o resto
--     é gravado. A violação de RLS fica só como rede de
--     segurança (capturada por pessoa, sem desfazer as anteriores).
--   * Plano sem permissão de escrita (dz23_can_write) falha logo, com erro claro.

CREATE OR REPLACE FUNCTION public.brizu_assistente_servicos(_shop_id uuid, _servicos jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_item jsonb;
  v_nome text;
  v_duracao integer;
  v_preco numeric;
  v_criados integer := 0;
  v_id uuid;
  v_novos uuid[] := '{}';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'nao_autenticado' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND owner_id = v_uid AND business_type = 'barbearia'
  ) THEN
    RAISE EXCEPTION 'so_o_dono' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(_servicos) <> 'array' OR jsonb_array_length(_servicos) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'lista_de_servicos_invalida' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_assistente:' || _shop_id::text, 0));

  FOR v_item IN SELECT * FROM jsonb_array_elements(_servicos) LOOP
    v_nome := left(btrim(coalesce(v_item->>'nome', '')), 80);
    v_duracao := (v_item->>'duracao')::integer;
    v_preco := round((v_item->>'preco')::numeric, 2);
    IF length(v_nome) < 2 OR v_duracao IS NULL OR v_duracao NOT BETWEEN 5 AND 720
       OR v_preco IS NULL OR v_preco < 0 OR v_preco > 100000 THEN
      RAISE EXCEPTION 'servico_invalido' USING ERRCODE = '22023';
    END IF;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.services
      WHERE shop_id = _shop_id AND lower(btrim(name)) = lower(v_nome)
    );
    INSERT INTO public.services (shop_id, name, duration_minutes, price, active, public_visible)
    VALUES (_shop_id, v_nome, v_duracao, v_preco, true, true)
    RETURNING id INTO v_id;
    v_novos := array_append(v_novos, v_id);
    v_criados := v_criados + 1;
  END LOOP;

  -- Só os serviços CRIADOS AGORA ganham vínculo com quem já atende; nada que o
  -- dono já arrumou (inclusive serviço que ele deixou sem ninguém) é tocado.
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT _shop_id, p.id, sid
  FROM public.professionals p, unnest(v_novos) AS sid
  WHERE p.shop_id = _shop_id AND p.active
  ON CONFLICT (professional_id, service_id) DO NOTHING;

  RETURN v_criados;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_assistente_equipe(
  _shop_id uuid,
  _eu_atendo boolean,
  _nome_dono text,
  _outros text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_nome text;
  v_nao_criados text[] := '{}';
  v_vinculos integer;
  v_id uuid;
  v_novos uuid[] := '{}';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'nao_autenticado' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND owner_id = v_uid AND business_type = 'barbearia'
  ) THEN
    RAISE EXCEPTION 'so_o_dono' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(_outros, 1), 0) > 10 THEN
    RAISE EXCEPTION 'equipe_grande_demais' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_assistente:' || _shop_id::text, 0));

  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION 'plano_sem_escrita' USING ERRCODE = 'P0001';
  END IF;

  -- O dono como profissional: no máximo um por loja (ligado à conta dele).
  IF _eu_atendo AND NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE shop_id = _shop_id AND user_id = v_uid
  ) THEN
    v_nome := left(btrim(coalesce(_nome_dono, '')), 80);
    IF length(v_nome) < 2 THEN
      RAISE EXCEPTION 'nome_do_dono_invalido' USING ERRCODE = '22023';
    END IF;
    IF NOT public.dz23_within_professional_limit(_shop_id) THEN
      v_nao_criados := array_append(v_nao_criados, v_nome);
    ELSE
      BEGIN
        INSERT INTO public.professionals (shop_id, name, user_id, active)
        VALUES (_shop_id, v_nome, v_uid, true)
        RETURNING id INTO v_id;
        v_novos := array_append(v_novos, v_id);
      EXCEPTION WHEN insufficient_privilege OR check_violation THEN
        v_nao_criados := array_append(v_nao_criados, v_nome);
      END;
    END IF;
  END IF;

  -- Outras pessoas, sem acesso ao sistema. Nome repetido na loja é ignorado.
  FOREACH v_nome IN ARRAY coalesce(_outros, '{}'::text[]) LOOP
    v_nome := left(btrim(coalesce(v_nome, '')), 80);
    CONTINUE WHEN length(v_nome) < 2;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.professionals
      WHERE shop_id = _shop_id AND lower(btrim(name)) = lower(v_nome)
    );
    IF NOT public.dz23_within_professional_limit(_shop_id) THEN
      v_nao_criados := array_append(v_nao_criados, v_nome);
      CONTINUE;
    END IF;
    BEGIN
      INSERT INTO public.professionals (shop_id, name, user_id, active)
      VALUES (_shop_id, v_nome, NULL, true)
      RETURNING id INTO v_id;
      v_novos := array_append(v_novos, v_id);
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN
      -- Rede de segurança (RLS barrou): esta pessoa não entra; as anteriores ficam.
      v_nao_criados := array_append(v_nao_criados, v_nome);
    END;
  END LOOP;

  -- Só os profissionais CRIADOS AGORA recebem os serviços ativos. Quem já
  -- existia fica exatamente como o dono deixou (rodar o assistente de novo
  -- não religa nada que ele separou ou zerou de propósito).
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT _shop_id, pid, s.id
  FROM unnest(v_novos) AS pid
  JOIN public.services s ON s.shop_id = _shop_id AND s.active
  ON CONFLICT (professional_id, service_id) DO NOTHING;

  -- Só vínculos que tornam a loja agendável (mesmos critérios de
  -- shop_ready_for_bookings): profissional ativo e serviço ativo e público.
  SELECT count(*) INTO v_vinculos
  FROM public.professional_services ps
  JOIN public.professionals p ON p.id = ps.professional_id AND p.shop_id = _shop_id AND p.active
  JOIN public.services sv ON sv.id = ps.service_id AND sv.shop_id = _shop_id
    AND sv.active AND sv.public_visible
  WHERE ps.shop_id = _shop_id;

  -- Sem nenhum vínculo agendável a loja não funciona: falha AQUI, e a
  -- transação desfaz tudo (nenhum profissional fica gravado sem serviço).
  IF v_vinculos = 0 THEN
    RAISE EXCEPTION 'equipe_sem_servico_agendavel' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object('nao_criados', to_jsonb(v_nao_criados), 'vinculos', v_vinculos);
END;
$$;

-- Último passo: publica (agenda online + vitrine) SÓ se a loja estiver pronta,
-- conferindo e gravando na MESMA transação, com a linha da loja travada.
-- A única pendência aceita é 'bookings_disabled', que é o que este passo liga.
-- SECURITY DEFINER para poder chamar shop_ready_for_bookings (que authenticated
-- não executa); por isso confere o dono explicitamente antes de tudo.
CREATE OR REPLACE FUNCTION public.brizu_assistente_publicar(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_faltando text[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'nao_autenticado' USING ERRCODE = '42501';
  END IF;
  -- Dono confere SEM travar ainda; os locks vêm em ordem fixa para não haver
  -- impasse (deadlock) com complete_barber_onboarding, que pega
  -- 'barber-onboarding' e DEPOIS a linha da loja: aqui é assistente ->
  -- barber-onboarding -> linha da loja.
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND owner_id = v_uid AND business_type = 'barbearia'
  ) THEN
    RAISE EXCEPTION 'so_o_dono' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_assistente:' || _shop_id::text, 0));
  -- O MESMO lock que o gatilho das tabelas de serviços, equipe, vínculos e
  -- horário pega a cada escrita ('barber-onboarding:<loja>', schema inicial).
  -- Com ele, ninguém muda essas tabelas entre a conferência e o UPDATE: quem
  -- estiver escrevendo termina antes, e quem chegar depois espera. Ordem fixa
  -- (assistente -> onboarding), a mesma das outras RPCs do assistente, cujas
  -- escritas disparam o gatilho depois do lock do assistente.
  PERFORM pg_advisory_xact_lock(hashtextextended('barber-onboarding:' || _shop_id::text, 0));
  -- Só agora a linha da loja (e reconfere o dono já sob o lock).
  PERFORM 1 FROM public.shops
  WHERE id = _shop_id AND owner_id = v_uid AND business_type = 'barbearia'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'so_o_dono' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(
           array_agg(item.pendencia) FILTER (WHERE item.pendencia <> 'bookings_disabled'),
           '{}'::text[]
         )
  INTO v_faltando
  -- Mesma régua da CONCLUSÃO do onboarding (barber_onboarding_readiness):
  -- prontidão canônica + contato completo (telefone, endereço, cidade, UF,
  -- fuso). Publicar e concluir nunca divergem.
  FROM public.barber_onboarding_readiness(_shop_id) AS r,
       unnest(coalesce(r.missing, '{}'::text[])) AS item(pendencia);

  IF cardinality(v_faltando) > 0 THEN
    RETURN jsonb_build_object('ligado', false, 'faltando', to_jsonb(v_faltando));
  END IF;

  UPDATE public.shops
  SET bookings_enabled = true, marketplace_visible = true
  WHERE id = _shop_id;

  -- Conclui o onboarding NA MESMA transação: ou a loja fica publicada E
  -- concluída, ou nada muda (se a conclusão falhar, a publicação é desfeita).
  -- complete_barber_onboarding revalida a mesma régua e usa o mesmo lock
  -- 'barber-onboarding' que já seguramos (lock da própria transação).
  PERFORM public.complete_barber_onboarding(_shop_id);

  RETURN jsonb_build_object('ligado', true, 'faltando', '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_assistente_publicar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_assistente_publicar(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.brizu_assistente_servicos(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.brizu_assistente_equipe(uuid, boolean, text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_assistente_servicos(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_assistente_equipe(uuid, boolean, text, text[]) TO authenticated;

COMMENT ON FUNCTION public.brizu_assistente_servicos(uuid, jsonb) IS
  'Assistente /configurar: cria serviços do dono numa transação com lock por loja (idempotente por nome).';
COMMENT ON FUNCTION public.brizu_assistente_equipe(uuid, boolean, text, text[]) IS
  'Assistente /configurar: cria o dono como profissional e a equipe, e liga serviços, numa transação com lock por loja; respeita o limite do plano via RLS.';
