-- Recibo da comanda na conta do cliente (item 1.170, 2º commit da 3277).
--   * posse: só a conta que FEZ o agendamento (appointments.agendado_por), a mesma regra do comprovante
--     (3272). Ficha ligada pelo telefone não dá posse: quem herdou o número e entra com OUTRA conta não lê.
--     NÃO cobre a conta nascida do WhatsApp (sem e-mail): hoje o código entrega a quem recebeu o número a
--     MESMA conta, e agendado_por confere. Quem fecha isso é a 3378 (número que pode ter mudado de dono abre
--     conta nova); esta migração não vai ao principal sem ela ou sem barreira própria.
--   * situação de agora: devoluções do balcão que não foram desfeitas e estornos pela internet.
--   * sai o que o cliente precisa: itens, somas, forma, quem atendeu e os dados do estabelecimento. Não sai nome
--     de cliente, motivo de devolução nem quem da equipe registrou.
--   * plano vencido não esconde: é leitura, sem o portão de escrita.
--   * sessão de pacote: o atendimento de preço zero não vira item. O recibo leva o nome do pacote para a tela
--     escrever a linha de R$ 0,00. Há também o comprovante da sessão, sem valor nenhum (só atendimento
--     concluído, não devolvido), para quem não tem o recibo desse atendimento: com item cobrado, o papel só
--     diz que os outros itens estão no recibo do estabelecimento. O número é o da sessão ATENDIDA (private.sessoes_atendidas_do_pacote, 003179),
--     gravado na conclusão; o sessions_used do evento é o da reserva e pode repetir. Sem linha lá, nada sai.
--   * depende da 003179 aplicada antes.
--   * posse do comprovante da sessão: a conta da ficha, com o corte do histórico (003336), porque quem agenda
--     pacote é a equipe e agendado_por não é a conta do cliente. O recibo com valores continua só para quem
--     agendou: agendado_por só é preenchido para a conta que marcou como cliente (002330, 003272), nunca pela
--     marcação da equipe.
-- Prova: tests/sql/recibo-do-cliente.sql e tests/sql/comprovante-de-sessao.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('private.sessoes_atendidas_do_pacote') IS NULL THEN
    RAISE EXCEPTION '3430: aplique antes a 003179 (private.sessoes_atendidas_do_pacote)';
  END IF;
END $$;

-- a linha do recibo: serviço e pacote; NULL sem pacote, cancelado, devolvido ou com valor
CREATE OR REPLACE FUNCTION private.brizu_sessao_de_pacote(_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
      'servico', coalesce(sv.name, 'Serviço'),
      'pacote', coalesce(sp.name, 'Pacote'))
    FROM public.appointments ap
    JOIN public.appointment_status_history h
      ON h.appointment_id = ap.id AND h.shop_id = ap.shop_id AND h.evento = 'pacote'
    JOIN public.client_packages cp
      ON cp.id = (h.detalhes ->> 'client_package_id')::uuid AND cp.shop_id = ap.shop_id
    LEFT JOIN public.service_packages sp ON sp.id = cp.package_id AND sp.shop_id = cp.shop_id
    LEFT JOIN public.services sv ON sv.id = ap.service_id AND sv.shop_id = ap.shop_id
   WHERE ap.id = _appointment_id
     -- a linha vale antes da conclusão (a sessão foi gasta na reserva); falta não é atendimento
     AND ap.status NOT IN ('canceled', 'no_show')
     AND ap.price = 0
     AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history e
                      WHERE e.appointment_id = ap.id AND e.evento = 'pacote_estorno'
                        AND e.detalhes ->> 'devolvida' = 'true')
$$;
REVOKE ALL ON FUNCTION private.brizu_sessao_de_pacote(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a regra de existir comprovante, num lugar só: concluído, sessão que vale e numerada. Sem fuso nem texto
CREATE OR REPLACE FUNCTION private.brizu_tem_comprovante_de_sessao(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.appointments ap
      JOIN private.sessoes_atendidas_do_pacote n ON n.appointment_id = ap.id
      JOIN public.client_packages cp ON cp.id = n.client_package_id AND cp.shop_id = ap.shop_id
     WHERE ap.id = _appointment_id
       AND ap.status = 'completed'
       AND private.brizu_sessao_de_pacote(ap.id) IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION private.brizu_tem_comprovante_de_sessao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o papel: nenhum valor e nenhum nome de item; outros_itens só diz que há algo cobrado à parte
CREATE OR REPLACE FUNCTION private.brizu_comprovante_de_sessao(_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_emitente(ap.shop_id) || private.brizu_sessao_de_pacote(ap.id) || jsonb_build_object(
      'sessao', n.numero,
      'total', cp.total_sessions,
      'fuso', CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = s.timezone)
                   THEN s.timezone ELSE 'America/Sao_Paulo' END,
      'inicio', ap.starts_at,
      'profissional', (SELECT p.name FROM public.professionals p WHERE p.id = ap.professional_id),
      'outros_itens', EXISTS (SELECT 1 FROM public.comandas k
                                JOIN public.comanda_items i ON i.comanda_id = k.id
                               WHERE k.appointment_id = ap.id AND k.shop_id = ap.shop_id AND k.status <> 'canceled'))
    FROM public.appointments ap
    JOIN public.shops s ON s.id = ap.shop_id
    JOIN private.sessoes_atendidas_do_pacote n ON n.appointment_id = ap.id
    JOIN public.client_packages cp ON cp.id = n.client_package_id AND cp.shop_id = ap.shop_id
   WHERE ap.id = _appointment_id
     AND private.brizu_tem_comprovante_de_sessao(ap.id)
$$;
REVOKE ALL ON FUNCTION private.brizu_comprovante_de_sessao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- balcão: os mesmos papéis do recibo da equipe (003427)
CREATE OR REPLACE FUNCTION private.brizu_atende_no_balcao(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.shop_members m
                WHERE m.shop_id = _shop_id AND m.user_id = auth.uid()
                  AND m.role IN ('owner', 'admin', 'manager', 'reception')))
$$;
REVOKE ALL ON FUNCTION private.brizu_atende_no_balcao(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_sessao_da_comanda(_comanda_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_sessao_de_pacote(k.appointment_id)
    FROM public.comandas k
   WHERE k.id = _comanda_id AND k.status = 'closed' AND private.brizu_atende_no_balcao(k.shop_id)
$$;
COMMENT ON FUNCTION public.brizu_sessao_da_comanda(uuid) IS
  'Brizu 3430: sessão de pacote do atendimento de uma comanda fechada, para o balcão; NULL para os demais.';
REVOKE ALL ON FUNCTION public.brizu_sessao_da_comanda(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_da_comanda(uuid) TO authenticated;

-- balcão: com comanda fechada o recibo já leva a linha do pacote, então não há um segundo papel
CREATE OR REPLACE FUNCTION private.brizu_sessao_no_balcao(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments ap
     WHERE ap.id = _appointment_id
       AND private.brizu_atende_no_balcao(ap.shop_id)
       AND private.brizu_tem_comprovante_de_sessao(ap.id)
       AND NOT EXISTS (SELECT 1 FROM public.comandas k
                        WHERE k.appointment_id = ap.id AND k.shop_id = ap.shop_id AND k.status = 'closed'))
$$;
REVOKE ALL ON FUNCTION private.brizu_sessao_no_balcao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- cliente: só a conta da ficha (quem marcou pela equipe não lê por aqui); quem já tem o recibo não ganha outro
CREATE OR REPLACE FUNCTION private.brizu_sessao_do_cliente(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments ap
     WHERE auth.uid() IS NOT NULL
       AND ap.id = _appointment_id
       AND public.eh_cliente_do_usuario(ap.client_id)
       AND public.brizu_horario_mostra(ap.id)
       AND private.brizu_tem_comprovante_de_sessao(ap.id)
       AND NOT (ap.agendado_por IS NOT DISTINCT FROM auth.uid()
                AND EXISTS (SELECT 1 FROM public.comandas k
                             WHERE k.appointment_id = ap.id AND k.shop_id = ap.shop_id AND k.status = 'closed')))
$$;
REVOKE ALL ON FUNCTION private.brizu_sessao_do_cliente(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_sessao_pela_equipe(_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_comprovante_de_sessao(_appointment_id)
   WHERE private.brizu_sessao_no_balcao(_appointment_id)
$$;
COMMENT ON FUNCTION public.brizu_sessao_pela_equipe(uuid) IS
  'Brizu 3430: comprovante da sessão de pacote para o balcão; NULL para os demais.';
REVOKE ALL ON FUNCTION public.brizu_sessao_pela_equipe(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_pela_equipe(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_ha_sessao_pela_equipe(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_sessao_no_balcao(_appointment_id)
$$;
COMMENT ON FUNCTION public.brizu_ha_sessao_pela_equipe(uuid) IS
  'Brizu 3430: se o balcão tem comprovante de sessão a mostrar, sem montar o papel.';
REVOKE ALL ON FUNCTION public.brizu_ha_sessao_pela_equipe(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ha_sessao_pela_equipe(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_minha_sessao(_appointment_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_comprovante_de_sessao(_appointment_id)
   WHERE private.brizu_sessao_do_cliente(_appointment_id)
$$;
COMMENT ON FUNCTION public.brizu_minha_sessao(uuid) IS
  'Brizu 3430: comprovante da sessão de pacote para a conta da ficha, sem valores.';
REVOKE ALL ON FUNCTION public.brizu_minha_sessao(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_minha_sessao(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_minhas_sessoes(_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[])
    FROM (SELECT DISTINCT unnest(_ids[1:100]) AS id) u
   WHERE private.brizu_sessao_do_cliente(u.id)
$$;
COMMENT ON FUNCTION public.brizu_minhas_sessoes(uuid[]) IS
  'Brizu 3430: quais destes atendimentos têm comprovante de sessão para a conta de quem chama.';
REVOKE ALL ON FUNCTION public.brizu_minhas_sessoes(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_minhas_sessoes(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_meus_recibos(_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(array_agg(DISTINCT ap.id), ARRAY[]::uuid[])
    FROM public.appointments ap
    JOIN public.comandas k
      ON k.appointment_id = ap.id AND k.shop_id = ap.shop_id AND k.status = 'closed'
   WHERE auth.uid() IS NOT NULL
     AND ap.id = ANY (_ids[1:100])
     AND ap.agendado_por = auth.uid()
$$;
COMMENT ON FUNCTION public.brizu_meus_recibos(uuid[]) IS
  'Brizu 3430: quais destes agendamentos, feitos pela conta de quem chama, têm comanda fechada.';
REVOKE ALL ON FUNCTION public.brizu_meus_recibos(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_meus_recibos(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.brizu_meu_recibo(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  k public.comandas%ROWTYPE;
  s public.shops%ROWTYPE;
  v_fuso text;
BEGIN
  SELECT c.* INTO k
    FROM public.appointments ap
    JOIN public.comandas c
      ON c.appointment_id = ap.id AND c.shop_id = ap.shop_id AND c.status = 'closed'
   WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
   ORDER BY c.closed_at DESC, c.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO s FROM public.shops WHERE id = k.shop_id;
  v_fuso := s.timezone;
  IF v_fuso IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = v_fuso) THEN
    v_fuso := 'America/Sao_Paulo';
  END IF;

  -- nome, razão social e CNPJ pela mesma regra do recibo da equipe (003427)
  RETURN private.brizu_emitente(k.shop_id) || jsonb_build_object(
    'fuso', v_fuso,
    'pacote', private.brizu_sessao_de_pacote(k.appointment_id),
    'comanda', jsonb_build_object(
      'id', k.id,
      'closed_at', k.closed_at,
      'total_cents', k.total_cents,
      'discount_cents', k.discount_cents,
      'pago_online_cents', k.pago_online_cents,
      'payment_method', k.payment_method,
      'profissional', (SELECT p.name FROM public.professionals p WHERE p.id = k.professional_id)),
    'itens', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', i.name, 'quantity', i.quantity, 'total_cents', i.total_cents)
                       ORDER BY i.created_at, i.id)
        FROM public.comanda_items i WHERE i.comanda_id = k.id), '[]'::jsonb),
    'devolucoes', coalesce((
      SELECT jsonb_agg(jsonb_build_object('centavos', d.valor_cents, 'forma', d.forma) ORDER BY d.feita_em, d.id)
        FROM private.brizu_devolucoes_de_balcao d
       WHERE d.comanda_id = k.id AND d.desfeita_em IS NULL), '[]'::jsonb),
    'estornado_cents', (
      SELECT coalesce(sum(cp.refunded_cents), 0)::integer
        FROM public.customer_payments cp
       WHERE cp.appointment_id = k.appointment_id AND cp.shop_id = k.shop_id AND cp.provider = 'STRIPE'
         AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')),
    'em_andamento_cents', (
      SELECT coalesce(sum(r.amount_cents), 0)::integer
        FROM public.customer_payments cp
        JOIN public.customer_payment_refunds r ON r.payment_id = cp.id AND r.status IN ('RESERVED', 'PENDING')
       WHERE cp.appointment_id = k.appointment_id AND cp.shop_id = k.shop_id AND cp.provider = 'STRIPE'));
END;
$$;
COMMENT ON FUNCTION public.brizu_meu_recibo(uuid) IS
  'Brizu 3430: recibo da comanda fechada de um agendamento, para a conta que o fez; NULL para os demais.';
REVOKE ALL ON FUNCTION public.brizu_meu_recibo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_meu_recibo(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
