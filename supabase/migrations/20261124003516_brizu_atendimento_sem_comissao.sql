-- Atendimento concluído sem comissão (item 1.254). A 20261124003474 deixa questionar a comissão que existe; quando nenhuma
-- nasceu, não havia linha para questionar nem aviso para ninguém.
--  1. O profissional vê os próprios atendimentos dos últimos 90 dias sem comissão, com o motivo, e pede. Um pedido em aberto por
--     atendimento e no máximo dois respondidos. Atendimento sem valor aparece, mas não dá para pedir: não há sobre o que calcular.
--  2. A dona e a sócia veem quantos são, por motivo, e respondem os pedidos: criam a comissão ou mantêm sem, com explicação.
--  3. Nada é criado sozinho nem para trás. A comissão criada nasce pendente e ligada ao atendimento, e a explicação entra no
--     histórico dela, como numa correção da 3474.
--  4. Um lugar só diz o motivo: private.brizu_atendimentos_sem_comissao. Ele olha o cadastro de HOJE; se hoje geraria comissão, o
--     motivo é 'na_epoca'.
-- Administração, gerência e recepção continuam sem ver comissões; quem delas atende pede só as próprias.
-- Desfazer: docs/deploy/rollback/20261124003516-desfaz-atendimento-sem-comissao.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_pedidos_de_comissao (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  appointment_id uuid NOT NULL REFERENCES public.appointments (id) ON DELETE CASCADE,
  professional_id uuid NOT NULL REFERENCES public.professionals (id) ON DELETE CASCADE,
  -- 'encerrado': o atendimento deixou de estar concluído com o pedido em aberto
  situacao text NOT NULL DEFAULT 'aberto' CHECK (situacao IN ('aberto', 'retirado', 'mantido', 'criada', 'encerrado')),
  texto text CHECK (length(texto) <= 300),
  aberto_em timestamp with time zone NOT NULL DEFAULT now(),
  aberto_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  resposta text CHECK (length(resposta) <= 300),
  respondido_em timestamp with time zone,
  respondido_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  -- o atendimento foi desfeito depois: não conta no limite
  desfeito_em timestamp with time zone,
  CHECK ((situacao IN ('mantido', 'criada')) = (resposta IS NOT NULL AND respondido_em IS NOT NULL))
);
COMMENT ON TABLE private.brizu_pedidos_de_comissao IS
  'Pedido do profissional por um atendimento que ficou sem comissão, e a resposta. Só as rotinas do banco leem e gravam.';
CREATE UNIQUE INDEX brizu_pedidos_de_comissao_um_aberto ON private.brizu_pedidos_de_comissao (appointment_id)
  WHERE situacao = 'aberto';
CREATE INDEX brizu_pedidos_de_comissao_atendimento_idx ON private.brizu_pedidos_de_comissao (appointment_id);
CREATE INDEX brizu_pedidos_de_comissao_profissional_idx ON private.brizu_pedidos_de_comissao (professional_id);
CREATE INDEX brizu_pedidos_de_comissao_aberto_por_idx ON private.brizu_pedidos_de_comissao (aberto_por) WHERE aberto_por IS NOT NULL;
CREATE INDEX brizu_pedidos_de_comissao_respondido_por_idx ON private.brizu_pedidos_de_comissao (respondido_por)
  WHERE respondido_por IS NOT NULL;
ALTER TABLE private.brizu_pedidos_de_comissao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_pedidos_de_comissao FROM PUBLIC, anon, authenticated, service_role;

-- os concluídos com profissional e sem comissão valendo, desde _desde. _atendimento: só aquele
CREATE FUNCTION private.brizu_atendimentos_sem_comissao(_shop_id uuid, _desde timestamp with time zone, _atendimento uuid DEFAULT NULL)
RETURNS TABLE (id uuid, professional_id uuid, service_id uuid, inicio timestamp with time zone, base_centavos bigint, motivo text,
               sugestao_centavos bigint, client_package_id uuid, sessao integer, subscription_id uuid)
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT a.id, a.professional_id, a.service_id, a.starts_at, b.centavos,
         CASE WHEN b.centavos <= 0 THEN CASE WHEN b.da_sessao THEN 'pacote_sem_valor' WHEN b.do_clube THEN 'clube_sem_valor' ELSE 'sem_preco' END
              WHEN b.da_sessao AND NOT s.comissao_em_pacote THEN 'pacote_desligado'
              -- o clube (003486) segue a mesma chave da sessão de pacote
              WHEN b.do_clube AND NOT s.comissao_em_pacote THEN 'clube_desligado'
              WHEN sv.commission_pct = 0 THEN 'servico_zero'
              WHEN sv.commission_pct IS NULL AND pr.commission_pct = 0 THEN 'sem_percentual'
              ELSE 'na_epoca' END,
         -- o serviço em 0% cai no percentual do profissional: é só uma sugestão, quem decide é a dona
         nullif(round(greatest(b.centavos, 0) * coalesce(nullif(sv.commission_pct, 0), pr.commission_pct) / 100), 0)::bigint,
         CASE WHEN b.da_sessao THEN x.client_package_id END,
         CASE WHEN b.da_sessao THEN x.numero END,
         CASE WHEN b.do_clube THEN k.subscription_id END
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    JOIN public.professionals pr ON pr.id = a.professional_id AND pr.shop_id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN private.sessoes_atendidas_do_pacote x ON x.appointment_id = a.id
    LEFT JOIN private.usos_do_clube k ON k.appointment_id = a.id
   -- com preço, vale o preço, como em on_appointment_completed; sem ele, o valor da sessão do pacote ou do uso do clube
   CROSS JOIN LATERAL (
     SELECT x.numero IS NOT NULL AND coalesce(a.price, 0) = 0 AS da_sessao,
            x.numero IS NULL AND k.appointment_id IS NOT NULL AND coalesce(a.price, 0) = 0 AS do_clube,
            CASE WHEN x.numero IS NOT NULL AND coalesce(a.price, 0) = 0
                 THEN coalesce(private.brizu_valor_da_sessao(x.client_package_id, x.numero), 0)
                 WHEN k.appointment_id IS NOT NULL AND coalesce(a.price, 0) = 0 THEN k.base_centavos
                 ELSE round(coalesce(a.price, 0) * 100) END::bigint AS centavos) b
   WHERE a.shop_id = _shop_id AND a.status = 'completed' AND a.starts_at >= _desde
     AND (_atendimento IS NULL OR a.id = _atendimento)
     AND NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.appointment_id = a.id AND c.status <> 'canceled')
$$;
COMMENT ON FUNCTION private.brizu_atendimentos_sem_comissao(uuid, timestamp with time zone, uuid) IS
  'Atendimentos concluídos sem comissão valendo, com o motivo pelo cadastro de hoje. O único lugar que decide o motivo.';
REVOKE ALL ON FUNCTION private.brizu_atendimentos_sem_comissao(uuid, timestamp with time zone, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o prazo está só aqui
CREATE FUNCTION private.brizu_desde_do_pedido_de_comissao() RETURNS timestamp with time zone
LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $$ SELECT statement_timestamp() - interval '90 days' $$;
REVOKE ALL ON FUNCTION private.brizu_desde_do_pedido_de_comissao() FROM PUBLIC, anon, authenticated, service_role;

-- por que não dá para pedir a comissão deste atendimento agora, ou NULL. O limite está só aqui
CREATE FUNCTION private.brizu_bloqueio_do_pedido_de_comissao(_appointment_id uuid, _motivo text) RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE WHEN _motivo IS NULL THEN 'fora_da_lista'
              WHEN _motivo IN ('sem_preco', 'pacote_sem_valor', 'clube_sem_valor') THEN 'sem_valor'
              WHEN count(*) FILTER (WHERE p.situacao = 'aberto') > 0 THEN 'ja_aberto'
              WHEN count(*) FILTER (WHERE p.situacao IN ('mantido', 'criada') AND p.desfeito_em IS NULL) >= 2 THEN 'limite' END
    FROM private.brizu_pedidos_de_comissao p WHERE p.appointment_id = _appointment_id
$$;
REVOKE ALL ON FUNCTION private.brizu_bloqueio_do_pedido_de_comissao(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_sem_comissao_minhas(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_fuso text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.my_professional_records() m WHERE m.shop_id = _shop_id) THEN
    RAISE EXCEPTION 'comissoes: leitura não autorizada' USING ERRCODE = '42501';
  END IF;
  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;
  RETURN (
    WITH meus AS MATERIALIZED (
      SELECT x.* FROM private.brizu_atendimentos_sem_comissao(_shop_id, private.brizu_desde_do_pedido_de_comissao()) x
        JOIN public.my_professional_records() m ON m.id = x.professional_id AND m.shop_id = _shop_id
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM meus),
      'itens', coalesce(jsonb_agg(jsonb_build_object(
        'atendimento', x.id, 'dia', to_char(x.inicio AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'), 'servico', sv.name,
        'base_centavos', x.base_centavos, 'motivo', x.motivo,
        'pode_pedir', public.brizu_dona_da_loja(_shop_id, auth.uid()) IS FALSE
                      AND private.brizu_bloqueio_do_pedido_de_comissao(x.id, x.motivo) IS NULL,
        'pedidos', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', p.id, 'situacao', p.situacao, 'texto', p.texto,
                   'aberto_em', to_char(p.aberto_em AT TIME ZONE v_fuso, 'DD/MM/YYYY'), 'resposta', p.resposta,
                   'respondido_em', to_char(p.respondido_em AT TIME ZONE v_fuso, 'DD/MM/YYYY'),
                   'respondido_por', CASE WHEN p.respondido_em IS NOT NULL
                                          THEN coalesce(nullif(btrim(u.full_name), ''), 'Gestão') END) ORDER BY p.id), '[]'::jsonb)
            FROM private.brizu_pedidos_de_comissao p LEFT JOIN public.profiles u ON u.id = p.respondido_por
           WHERE p.appointment_id = x.id AND p.professional_id = x.professional_id)
        ) ORDER BY x.inicio DESC, x.id), '[]'::jsonb))
      FROM (SELECT * FROM meus ORDER BY inicio DESC, id LIMIT 50) x
      LEFT JOIN public.services sv ON sv.id = x.service_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_sem_comissao_minhas(uuid) IS
  'Os próprios atendimentos concluídos nos últimos 90 dias sem comissão, com o motivo e os pedidos. Os 50 mais novos e o total.';

CREATE FUNCTION public.brizu_sem_comissao_da_loja(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_fuso text;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;
  RETURN jsonb_build_object(
    'por_motivo', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('motivo', t.motivo, 'quantos', t.quantos) ORDER BY t.quantos DESC, t.motivo), '[]'::jsonb)
        FROM (SELECT x.motivo, count(*) AS quantos
                FROM private.brizu_atendimentos_sem_comissao(_shop_id, private.brizu_desde_do_pedido_de_comissao()) x
               GROUP BY x.motivo) t),
    -- quem pediu dentro do prazo é respondido mesmo depois dele
    'pedidos', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id, 'profissional', pr.name, 'dia', to_char(a.starts_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
               'servico', sv.name, 'base_centavos', x.base_centavos, 'motivo', x.motivo, 'sugestao_centavos', x.sugestao_centavos,
               'texto', p.texto, 'aberto_em', to_char(p.aberto_em AT TIME ZONE v_fuso, 'DD/MM/YYYY')) ORDER BY p.id), '[]'::jsonb)
        FROM private.brizu_pedidos_de_comissao p
        JOIN public.appointments a ON a.id = p.appointment_id AND a.shop_id = _shop_id
        JOIN public.professionals pr ON pr.id = p.professional_id
        LEFT JOIN public.services sv ON sv.id = a.service_id
        LEFT JOIN LATERAL private.brizu_atendimentos_sem_comissao(_shop_id, '-infinity', a.id) x ON true
       WHERE p.situacao = 'aberto'));
END;
$$;
COMMENT ON FUNCTION public.brizu_sem_comissao_da_loja(uuid) IS
  'Quantos atendimentos dos últimos 90 dias ficaram sem comissão, por motivo, e os pedidos em aberto. Só a dona e a sócia (42501).';

CREATE FUNCTION public.brizu_pedir_comissao(_appointment_id uuid, _texto text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_profissional uuid;
  v_texto text;
  v_motivo text;
  v_bloqueio text;
BEGIN
  SELECT a.shop_id INTO v_loja
    FROM public.appointments a JOIN public.my_professional_records() m ON m.id = a.professional_id AND m.shop_id = a.shop_id
   WHERE a.id = _appointment_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT FALSE THEN
    RAISE EXCEPTION 'comissoes: pedido não autorizado' USING ERRCODE = '42501';
  END IF;
  v_texto := private.brizu_texto_da_comissao(_texto, false);
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;

  -- desfazer a conclusão, trocar quem atendeu e um segundo clique esperam esta linha
  SELECT a.professional_id INTO v_profissional FROM public.appointments a WHERE a.id = _appointment_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.my_professional_records() m WHERE m.id = v_profissional AND m.shop_id = v_loja) THEN
    RAISE EXCEPTION 'comissoes: pedido não autorizado' USING ERRCODE = '42501';
  END IF;
  SELECT x.motivo INTO v_motivo
    FROM private.brizu_atendimentos_sem_comissao(v_loja, private.brizu_desde_do_pedido_de_comissao(), _appointment_id) x;
  v_bloqueio := private.brizu_bloqueio_do_pedido_de_comissao(_appointment_id, v_motivo);
  IF v_bloqueio IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_bloqueio);
  END IF;
  INSERT INTO private.brizu_pedidos_de_comissao (appointment_id, professional_id, texto, aberto_por)
  VALUES (_appointment_id, v_profissional, v_texto, auth.uid());
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_pedir_comissao(uuid, text) IS
  'O profissional pede a comissão de um atendimento próprio que ficou sem. Não cria nada: a dona responde. Só o próprio (42501).';

CREATE FUNCTION public.brizu_retirar_pedido_de_comissao(_pedido_id bigint) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT m.shop_id INTO v_loja
    FROM private.brizu_pedidos_de_comissao p JOIN public.my_professional_records() m ON m.id = p.professional_id
   WHERE p.id = _pedido_id;
  IF auth.uid() IS NULL OR v_loja IS NULL THEN
    RAISE EXCEPTION 'comissoes: pedido não autorizado' USING ERRCODE = '42501';
  END IF;
  -- retirar encerra: vale com o plano vencido, não com o estabelecimento suspenso
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE private.brizu_pedidos_de_comissao p SET situacao = 'retirado' WHERE p.id = _pedido_id AND p.situacao = 'aberto';
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_retirar_pedido_de_comissao(bigint) IS
  'O profissional desiste do próprio pedido em aberto. Falso se ele já foi respondido.';

-- _centavos nulo: mantém sem comissão
CREATE FUNCTION public.brizu_responder_pedido_de_comissao(_pedido_id bigint, _resposta text, _centavos integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_atendimento uuid;
  v_resposta text;
  v_profissional uuid;
  v_comissao uuid;
  p record;
  x record;
BEGIN
  SELECT a.shop_id, a.id INTO v_loja, v_atendimento
    FROM private.brizu_pedidos_de_comissao q JOIN public.appointments a ON a.id = q.appointment_id WHERE q.id = _pedido_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _centavos NOT BETWEEN 1 AND 10000000 THEN
    RAISE EXCEPTION 'comissoes: valor inválido' USING ERRCODE = '22023';
  END IF;
  v_resposta := private.brizu_texto_da_comissao(_resposta, true);
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;

  -- o atendimento primeiro, como quem desfaz a conclusão
  SELECT a.professional_id INTO v_profissional FROM public.appointments a WHERE a.id = v_atendimento FOR NO KEY UPDATE;
  SELECT q.professional_id INTO p FROM private.brizu_pedidos_de_comissao q WHERE q.id = _pedido_id AND q.situacao = 'aberto' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ja_respondido');
  END IF;

  IF _centavos IS NOT NULL THEN
    SELECT s.* INTO x FROM private.brizu_atendimentos_sem_comissao(v_loja, '-infinity', v_atendimento) s;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'code', 'ja_tem');
    ELSIF v_profissional IS DISTINCT FROM p.professional_id THEN
      RETURN jsonb_build_object('ok', false, 'code', 'atendimento_mudou');
    ELSIF x.base_centavos <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'code', 'sem_valor');
    END IF;
    -- a da sessão de pacote e a do clube levam a própria marca: desfazer o atendimento as cancela, como as outras
    INSERT INTO public.commissions AS c
      (shop_id, professional_id, appointment_id, amount, status, client_package_id, sessao_do_pacote, subscription_id,
       base_centavos, percentual)
    VALUES (v_loja, v_profissional, v_atendimento, _centavos / 100.0, 'pending', x.client_package_id, x.sessao, x.subscription_id,
            CASE WHEN coalesce(x.client_package_id, x.subscription_id) IS NOT NULL THEN x.base_centavos END,
            CASE WHEN coalesce(x.client_package_id, x.subscription_id) IS NOT NULL THEN round(_centavos * 100.0 / x.base_centavos, 2) END)
    -- só sobra aqui a cancelada (a lista acima não traz atendimento com comissão valendo)
    ON CONFLICT (appointment_id) DO UPDATE
       SET professional_id = excluded.professional_id, amount = excluded.amount, status = 'pending', paid_at = NULL,
           client_package_id = excluded.client_package_id, sessao_do_pacote = excluded.sessao_do_pacote,
           subscription_id = excluded.subscription_id, base_centavos = excluded.base_centavos, percentual = excluded.percentual, desfeita_em = NULL, created_at = now()
     WHERE c.status = 'canceled'
    RETURNING c.id INTO v_comissao;
    IF v_comissao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'ja_tem');
    END IF;
    -- a explicação fica no histórico da comissão, onde o profissional a lê
    INSERT INTO private.brizu_questionamentos_de_comissao
      (commission_id, situacao, resposta, respondido_em, respondido_por, antes_centavos, depois_centavos)
    VALUES (v_comissao, 'corrigida', v_resposta, now(), auth.uid(), 0, _centavos);
  END IF;

  UPDATE private.brizu_pedidos_de_comissao q
     SET situacao = CASE WHEN _centavos IS NULL THEN 'mantido' ELSE 'criada' END,
         resposta = v_resposta, respondido_em = now(), respondido_por = auth.uid()
   WHERE q.id = _pedido_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_responder_pedido_de_comissao(bigint, text, integer) IS
  'Cria a comissão pedida, com o valor dado, ou mantém sem (valor nulo). A explicação é obrigatória. Só a dona e a sócia (42501).';

REVOKE ALL ON FUNCTION public.brizu_sem_comissao_minhas(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_sem_comissao_da_loja(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_pedir_comissao(uuid, text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_retirar_pedido_de_comissao(bigint) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_responder_pedido_de_comissao(bigint, text, integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sem_comissao_minhas(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_sem_comissao_da_loja(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_comissao(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_retirar_pedido_de_comissao(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_responder_pedido_de_comissao(bigint, text, integer) TO authenticated;

-- desfez a conclusão: o pedido em aberto se encerra, e o respondido deixa de contar no limite
CREATE FUNCTION private.brizu_pedido_segue_o_atendimento() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  UPDATE private.brizu_pedidos_de_comissao p
     SET situacao = CASE p.situacao WHEN 'aberto' THEN 'encerrado' ELSE p.situacao END, desfeito_em = now()
   WHERE p.appointment_id = NEW.id AND p.desfeito_em IS NULL AND p.situacao <> 'retirado';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_pedido_segue_o_atendimento() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_pedido_de_comissao_segue_o_atendimento
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW WHEN (OLD.status = 'completed' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION private.brizu_pedido_segue_o_atendimento();

COMMIT;

NOTIFY pgrst, 'reload schema';
