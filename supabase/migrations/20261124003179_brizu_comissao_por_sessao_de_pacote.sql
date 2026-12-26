-- Atendimento pago com pacote passa a gerar comissão, por sessão atendida (decisão da dona, 26/12/2026).
--
-- Antes: o atendimento de pacote nasce com preço 0 e on_appointment_completed só cria comissão com preço
-- maior que 0 (20261124003149). Quem atendia pacote recebia zero, sem aviso.
--
-- Agora, um gatilho próprio na mudança de status (on_appointment_completed não muda):
-- 1. Concluir dá à sessão o menor número livre do pacote (private.sessoes_atendidas_do_pacote), com o pacote
--    travado. O número gravado na reserva se repete quando uma reserva é cancelada; este não.
-- 2. Base da sessão = preço PAGO dividido pelas sessões; a de número final leva o resto dos centavos. A taxa é
--    a do serviço e, sem ela, a do profissional que atendeu.
-- 3. Sem comissão: pacote de valor 0 (cortesia, ou venda antiga sem valor registrado), falta, cancelamento,
--    taxa vazia ou zero e regra desligada. O número conta mesmo assim, porque a sessão foi atendida.
-- 4. Desfazer a conclusão cancela a comissão pendente e devolve o número. A já paga continua paga e ganha
--    desfeita_em, para a dona acertar com a pessoa. Concluir de novo não cria uma segunda.
-- 5. A sessão guarda quem atendeu (professional_id), com ou sem comissão. Quem tem sessão atendida não é excluído, só
--    desativado, como quem tem atendimento ou comissão (20261124003146).
-- 6. shops.comissao_em_pacote liga e desliga; é lida na conclusão, então não muda o passado. Só a dona e a
--    sócia mudam, por brizu_definir_comissao_em_pacote (a coluna não entra no UPDATE da API: 20261124003331).
--
-- A receita não muda: entrou inteira na venda. Nenhuma comissão é criada para o que já foi concluído. A
-- migração só numera as sessões já usadas, para a próxima sair com o número certo.
-- Ordem das travas: atendimento e depois pacote, a mesma do gatilho que devolve a sessão no cancelamento.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.shops ADD COLUMN comissao_em_pacote boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.shops.comissao_em_pacote IS
  'Sessão de pacote atendida gera comissão. Lida na conclusão. Só muda por brizu_definir_comissao_em_pacote (dona e sócia).';

ALTER TABLE public.commissions
  ADD COLUMN client_package_id uuid REFERENCES public.client_packages (id) ON DELETE SET NULL,
  ADD COLUMN sessao_do_pacote integer,
  ADD COLUMN base_centavos integer,
  ADD COLUMN percentual numeric,
  ADD COLUMN desfeita_em timestamp with time zone;
COMMENT ON COLUMN public.commissions.sessao_do_pacote IS
  'Comissão de sessão de pacote: a ordem da sessão entre as atendidas. NULL na comissão de atendimento com preço.';
COMMENT ON COLUMN public.commissions.desfeita_em IS
  'Comissão já paga cujo atendimento deixou de estar concluído: continua paga e aparece marcada no extrato.';
CREATE INDEX commissions_client_package_idx ON public.commissions (client_package_id)
  WHERE client_package_id IS NOT NULL;

-- uma linha por sessão atendida. Sem atendimento: baixa manual, ou atendimento apagado depois
CREATE TABLE private.sessoes_atendidas_do_pacote (
  client_package_id uuid NOT NULL REFERENCES public.client_packages (id) ON DELETE CASCADE,
  numero integer NOT NULL CHECK (numero > 0),
  appointment_id uuid UNIQUE REFERENCES public.appointments (id) ON DELETE SET NULL,
  -- quem atendeu. NULL: "ninguém da equipe", ou baixa manual anterior a esta migração, que não registrava
  professional_id uuid REFERENCES public.professionals (id) ON DELETE SET NULL,
  criada_em timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (client_package_id, numero)
);
COMMENT ON TABLE private.sessoes_atendidas_do_pacote IS
  'O número de cada sessão de pacote atendida e quem atendeu. Só as rotinas do banco leem e gravam.';
ALTER TABLE private.sessoes_atendidas_do_pacote ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sessoes_atendidas_do_pacote FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX sessoes_atendidas_do_pacote_professional_idx ON private.sessoes_atendidas_do_pacote (professional_id)
  WHERE professional_id IS NOT NULL;

-- as sessões já usadas: as concluídas e as baixas manuais (usadas sem atendimento ligado). Reserva em
-- aberto e falta gastam sessão, mas não foram atendidas
WITH ligados AS (
  SELECT (h.detalhes ->> 'client_package_id')::uuid AS pacote, a.id, a.professional_id, a.status::text AS status, a.starts_at,
         EXISTS (SELECT 1 FROM public.appointment_status_history e
                  WHERE e.appointment_id = a.id AND e.evento = 'pacote_estorno'
                    AND (e.detalhes ->> 'devolvida')::boolean) AS devolvida
    FROM public.appointment_status_history h
    JOIN public.appointments a ON a.id = h.appointment_id
   WHERE h.evento = 'pacote'
), usadas AS (
  SELECT l.pacote, l.id AS atendimento, l.professional_id, l.starts_at FROM ligados l
   WHERE l.status = 'completed' AND NOT l.devolvida
  UNION ALL
  SELECT cp.id, NULL, NULL, NULL
    FROM public.client_packages cp
   CROSS JOIN LATERAL generate_series(1, cp.sessions_used
         - (SELECT count(*)::integer FROM ligados l WHERE l.pacote = cp.id AND NOT l.devolvida))
), numeradas AS (
  SELECT u.pacote, u.atendimento, u.professional_id,
         row_number() OVER (PARTITION BY u.pacote ORDER BY u.starts_at NULLS FIRST, u.atendimento) AS numero
    FROM usadas u
)
INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id, professional_id)
SELECT n.pacote, n.numero, n.atendimento, pr.id
  FROM numeradas n
  JOIN public.client_packages cp ON cp.id = n.pacote AND n.numero <= cp.total_sessions
  LEFT JOIN public.professionals pr ON pr.id = n.professional_id AND pr.shop_id = cp.shop_id;

CREATE FUNCTION private.brizu_profissional_com_sessao_nao_se_apaga() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- a ficha já está travada aqui: quem grava sessão dela espera (chave estrangeira), e o que confirmou antes aparece
  -- nesta leitura. Estabelecimento que já não existe: a exclusão é dele inteiro, e o histórico sai junto
  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id)
     AND EXISTS (SELECT 1 FROM private.sessoes_atendidas_do_pacote s WHERE s.professional_id = OLD.id) THEN
    RAISE EXCEPTION 'Este profissional tem sessões de pacote no histórico. Desative em vez de excluir.'
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_profissional_com_sessao_nao_se_apaga() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER professionals_06_sessao_de_pacote_nao_se_apaga
  BEFORE DELETE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_profissional_com_sessao_nao_se_apaga();

-- quem chama já travou o pacote. NULL se todas as sessões já têm número.
-- Profissional de outro estabelecimento não é gravado
CREATE FUNCTION private.brizu_numerar_sessao_do_pacote(
  _client_package_id uuid, _appointment_id uuid, _professional_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_numero integer;
BEGIN
  SELECT s.numero INTO v_numero
    FROM private.sessoes_atendidas_do_pacote s WHERE s.appointment_id = _appointment_id;
  IF FOUND THEN
    RETURN v_numero;
  END IF;
  INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id, professional_id)
  SELECT cp.id, min(g.n), _appointment_id,
         (SELECT pr.id FROM public.professionals pr WHERE pr.id = _professional_id AND pr.shop_id = cp.shop_id)
    FROM public.client_packages cp
   CROSS JOIN LATERAL generate_series(1, cp.total_sessions) AS g(n)
   WHERE cp.id = _client_package_id
     AND NOT EXISTS (SELECT 1 FROM private.sessoes_atendidas_do_pacote s
                      WHERE s.client_package_id = cp.id AND s.numero = g.n)
   GROUP BY cp.id
  RETURNING numero INTO v_numero;
  RETURN v_numero;
END;
$$;

-- quanto vale uma sessão, em centavos (regra 2): a única conta, para a comissão e para quem somar sessões
CREATE FUNCTION private.brizu_valor_da_sessao(_client_package_id uuid, _numero integer)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT cp.price_paid_cents / cp.total_sessions
         + CASE WHEN _numero = cp.total_sessions THEN cp.price_paid_cents % cp.total_sessions ELSE 0 END
    FROM public.client_packages cp
   WHERE cp.id = _client_package_id
$$;

-- a comissão de uma sessão já numerada, ou nada (regra 3)
CREATE FUNCTION private.brizu_comissao_da_sessao(
  _client_package_id uuid, _numero integer, _professional_id uuid, _service_id uuid, _appointment_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  p record;
  v_taxa numeric;
  v_base integer;
  v_valor numeric;
BEGIN
  SELECT cp.shop_id, s.comissao_em_pacote
    INTO p
    FROM public.client_packages cp JOIN public.shops s ON s.id = cp.shop_id
   WHERE cp.id = _client_package_id;
  IF _numero IS NULL OR _professional_id IS NULL OR NOT p.comissao_em_pacote THEN
    RETURN;
  END IF;
  v_taxa := coalesce(
    (SELECT sv.commission_pct FROM public.services sv WHERE sv.id = _service_id AND sv.shop_id = p.shop_id),
    (SELECT pr.commission_pct FROM public.professionals pr WHERE pr.id = _professional_id AND pr.shop_id = p.shop_id));
  v_base := private.brizu_valor_da_sessao(_client_package_id, _numero);
  v_valor := round(v_base * v_taxa / 100) / 100;
  IF v_valor IS NULL OR v_valor <= 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.commissions AS c
    (shop_id, professional_id, appointment_id, amount, status, client_package_id, sessao_do_pacote, base_centavos, percentual)
  VALUES
    (p.shop_id, _professional_id, _appointment_id, v_valor, 'pending', _client_package_id, _numero, v_base, v_taxa)
  -- concluído de novo: volta a mesma linha, com a data de agora. A paga e a pendente não são tocadas
  ON CONFLICT (appointment_id) DO UPDATE
     SET professional_id = excluded.professional_id, amount = excluded.amount, status = 'pending', paid_at = NULL,
         client_package_id = excluded.client_package_id, sessao_do_pacote = excluded.sessao_do_pacote,
         base_centavos = excluded.base_centavos, percentual = excluded.percentual,
         desfeita_em = NULL, created_at = now()
   WHERE c.status = 'canceled';
END;
$$;

CREATE FUNCTION private.brizu_comissao_segue_a_sessao_de_pacote()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_pacote uuid;
  v_numero integer;
BEGIN
  SELECT (h.detalhes ->> 'client_package_id')::uuid INTO v_pacote
    FROM public.appointment_status_history h
   WHERE h.appointment_id = NEW.id AND h.evento = 'pacote';
  IF v_pacote IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.client_packages cp WHERE cp.id = v_pacote AND cp.shop_id = NEW.shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW.status <> 'completed' THEN
    DELETE FROM private.sessoes_atendidas_do_pacote s WHERE s.appointment_id = NEW.id;
    UPDATE public.commissions c SET status = 'canceled'
     WHERE c.appointment_id = NEW.id AND c.sessao_do_pacote IS NOT NULL AND c.status = 'pending';
    -- lida depois da anterior: um pagamento que entrou no meio é visto aqui
    UPDATE public.commissions c SET desfeita_em = now()
     WHERE c.appointment_id = NEW.id AND c.sessao_do_pacote IS NOT NULL AND c.status = 'paid' AND c.desfeita_em IS NULL;
    RETURN NULL;
  END IF;

  -- a sessão voltou ao pacote: este atendimento não gasta mais nenhuma
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = NEW.id AND h.evento = 'pacote_estorno' AND (h.detalhes ->> 'devolvida')::boolean) THEN
    RETURN NULL;
  END IF;
  v_numero := private.brizu_numerar_sessao_do_pacote(v_pacote, NEW.id, NEW.professional_id);
  UPDATE public.commissions c SET desfeita_em = NULL WHERE c.appointment_id = NEW.id AND c.desfeita_em IS NOT NULL;
  -- com preço, a comissão é a do atendimento comum (on_appointment_completed)
  IF coalesce(NEW.price, 0) = 0 THEN
    PERFORM private.brizu_comissao_da_sessao(v_pacote, v_numero, NEW.professional_id, NEW.service_id, NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_numerar_sessao_do_pacote(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_valor_da_sessao(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comissao_da_sessao(uuid, integer, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comissao_segue_a_sessao_de_pacote() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_comissao_da_sessao_de_pacote
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN ((NEW.status = 'completed') IS DISTINCT FROM (OLD.status = 'completed'))
  EXECUTE FUNCTION private.brizu_comissao_segue_a_sessao_de_pacote();

CREATE FUNCTION public.brizu_definir_comissao_em_pacote(_shop_id uuid, _ligada boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _ligada IS NULL THEN
    RAISE EXCEPTION 'comissoes: escolha ligada ou desligada' USING ERRCODE = '22023';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE public.shops s SET comissao_em_pacote = _ligada
   WHERE s.id = _shop_id AND s.comissao_em_pacote <> _ligada;
  RETURN _ligada;
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_comissao_em_pacote(uuid, boolean) IS
  'Liga ou desliga a comissão de sessão de pacote. Só a dona e a sócia (42501). Vale para as próximas conclusões.';
REVOKE ALL ON FUNCTION public.brizu_definir_comissao_em_pacote(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_comissao_em_pacote(uuid, boolean) TO authenticated;

-- o corpo é o da 20261124003146; entram a origem (pacote) e a marca de desfeita
CREATE OR REPLACE FUNCTION public.brizu_comissoes_lista(
  _shop_id uuid,
  _professional_id uuid DEFAULT NULL,
  _situacao text DEFAULT NULL,
  _antes_de timestamp with time zone DEFAULT NULL,
  _antes_id uuid DEFAULT NULL,
  _limite integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_de_quem uuid[];
  v_fuso text;
BEGIN
  IF _professional_id IS NULL THEN
    -- as próprias: sem ficha de profissional nesta loja, lista vazia
    SELECT coalesce(array_agg(m.id), '{}') INTO v_de_quem
      FROM public.my_professional_records() m
     WHERE m.shop_id = _shop_id;
  ELSIF public.brizu_dona_da_loja(_shop_id, auth.uid()) THEN
    v_de_quem := ARRAY[_professional_id];
  END IF;
  IF auth.uid() IS NULL OR v_de_quem IS NULL THEN
    RAISE EXCEPTION 'comissoes: leitura não autorizada' USING ERRCODE = '42501';
  END IF;
  IF _limite IS NULL OR _limite < 1 OR _limite > 100
     OR (_antes_de IS NULL) <> (_antes_id IS NULL)
     OR _situacao NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'comissoes: parâmetros da lista inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH pagina AS (
      -- uma linha a mais do que a página: diz se há próxima
      SELECT c.id, c.status, c.created_at, c.paid_at, c.appointment_id,
             c.client_package_id, c.sessao_do_pacote, c.base_centavos, c.percentual, c.desfeita_em,
             round(c.amount * 100)::bigint AS centavos,
             row_number() OVER (ORDER BY c.created_at DESC, c.id DESC) AS n
        FROM public.commissions c
       WHERE c.shop_id = _shop_id
         AND c.professional_id = ANY (v_de_quem)
         AND c.created_at <= statement_timestamp()
         AND (_situacao IS NULL OR c.status = _situacao)
         AND (_antes_de IS NULL OR (c.created_at, c.id) < (_antes_de, _antes_id))
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT _limite + 1
    )
    SELECT jsonb_build_object(
             'itens', coalesce(
               jsonb_agg(jsonb_build_object(
                 'id', p.id,
                 'situacao', p.status,
                 'centavos', p.centavos,
                 'atendimento', p.appointment_id,
                 'criada_em', to_char(p.created_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'paga_em', to_char(p.paid_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'pacote', CASE WHEN p.sessao_do_pacote IS NOT NULL THEN jsonb_build_object(
                   'nome', sp.name,
                   'sessao', p.sessao_do_pacote,
                   'sessoes', cp.total_sessions,
                   'base_centavos', p.base_centavos,
                   'percentual', p.percentual) END,
                 'desfeita', p.desfeita_em IS NOT NULL
               ) ORDER BY p.n) FILTER (WHERE p.n <= _limite),
               '[]'::jsonb),
             'proximo', CASE WHEN count(*) > _limite THEN
               (SELECT jsonb_build_object('antes_de', u.created_at, 'antes_id', u.id)
                  FROM pagina u WHERE u.n = _limite)
             END)
      FROM pagina p
      LEFT JOIN public.client_packages cp ON cp.id = p.client_package_id
      LEFT JOIN public.service_packages sp ON sp.id = cp.package_id
  );
END;
$$;

COMMIT;
