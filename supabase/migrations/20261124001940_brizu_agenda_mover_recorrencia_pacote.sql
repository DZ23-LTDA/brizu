-- Agenda: as últimas escritas em appointments pela sessão do usuário viram funções
-- do banco (pedido do orquestrador, 2026-12-03). A janela do QR e o "desfazer
-- chegada" ficam na 20261124001950.
--
-- `authenticated` só tem SELECT em `appointments` (o squash e42e366 perdeu o
-- UPDATE; ver 20261124001920). Levantamento de 2026-12-03 (grep de
-- from("appointments") seguido de update/upsert/delete/insert): restavam 3
-- escritas pela sessão, que falhavam com "permission denied" para todo mundo:
--   * arrastar/mover na Agenda (src/routes/_authenticated/admin/agenda.tsx);
--   * recorrência (src/lib/agenda-v2.functions.ts, createRecurringAppointments:
--     marca do pai pela sessão; os filhos eram ligados pelo cliente admin);
--   * preço/observação de volta quando o pacote não é aplicado
--     (src/components/agenda/quick-booking-dialog.tsx); o próprio consumo do
--     pacote (consume_package_session) nem tinha EXECUTE para authenticated.
-- As demais escritas em appointments são do servidor (service_role) e ficam como
-- estão. A correção NÃO devolve o UPDATE amplo da tabela.
--
-- Funções novas (SECURITY DEFINER, search_path fixo, só authenticated; todas
-- autorizam antes, travam a linha e AUTORIZAM DE NOVO com ela travada; loja em
-- modo leitura recusa LOJA_SOMENTE_LEITURA; histórico em
-- appointment_status_history, com detalhes):
--   brizu_mover_atendimento(_appointment_id, _professional_id, _starts_at)
--     * operadores da loja (dona; owner/admin/manager/reception);
--     * só atendimento em aberto (pending|confirmed); a duração é a do próprio
--       atendimento (calculada aqui, não vem da tela);
--     * profissional ativo da mesma loja; não move para o passado;
--     * choque de horário conferido NO BANCO com a trava consultiva do
--       profissional (a mesma de book_appointment_admin) e a restrição
--       appointments_no_overlap como última barreira; bloqueio da agenda recusa.
--   brizu_criar_recorrencia(_parent_id, _freq, _count)
--     * operadores ou o profissional do atendimento (antes: qualquer membro);
--     * cada repetição pelo mesmo caminho de book_appointment_admin (choque e
--       bloqueio conferidos lá); pai e filhos ligados na MESMA transação;
--     * série só uma vez por atendimento (JA_RECORRENTE); sem nenhuma repetição
--       criada o pai não fica marcado;
--     * atendimento pago por pacote (evento 'pacote' no histórico) não vira série
--       (PACOTE_SEM_RECORRENCIA), nem atendimento com preço zero, que é como
--       todo caminho de pacote o deixa, inclusive a reserva da Sofia
--       (PRECO_ZERO_SEM_RECORRENCIA): as repetições sairiam de graça sem gastar sessão.
--   brizu_agendar_com_pacote(loja, profissional, serviço, cliente, início, fim, pacote)
--     * a regra de quem agenda de book_appointment_admin_authorized;
--     * o fim tem de ser início + duração do serviço cadastrado (DURACAO_INVALIDA);
--     * cria o atendimento (preço 0) E consome a sessão do pacote do cliente na
--       MESMA transação: os dois ou nenhum (substitui criar + consumir + "voltar o
--       preço" em três chamadas); grava o evento 'pacote' com o client_package_id.
--   gatilho trg_brizu_sessao_de_pacote_ao_cancelar: cancelou atendimento pago por
--     pacote, a sessão volta (uma vez só, evento 'pacote_estorno'); falta consome;
--   gatilho trg_brizu_pacote_devolvido_nao_reativa: com a sessão devolvida, o
--     atendimento cancelado não sai de 'canceled' (PACOTE_DEVOLVIDO).
-- O agendamento rápido da Agenda sem pacote (bookAppointmentAdmin) passa a chamar
-- book_appointment_admin_authorized (só TS; ver o arquivo): a book_appointment_admin
-- não tem EXECUTE para ninguém, e continua sem.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- 1) histórico: novos eventos e detalhes
ALTER TABLE public.appointment_status_history
  ADD COLUMN IF NOT EXISTS detalhes jsonb;
ALTER TABLE public.appointment_status_history
  DROP CONSTRAINT IF EXISTS appointment_status_history_evento_check;
ALTER TABLE public.appointment_status_history
  ADD CONSTRAINT appointment_status_history_evento_check
  CHECK (evento IN ('status', 'checkin', 'horario', 'recorrencia', 'pacote', 'pacote_estorno'));
-- uma sessão consumida e no máximo uma devolução por atendimento, garantido pelo
-- banco (além da conferência nas funções)
CREATE UNIQUE INDEX IF NOT EXISTS appointment_status_history_um_pacote_idx
  ON public.appointment_status_history (appointment_id) WHERE evento = 'pacote';
CREATE UNIQUE INDEX IF NOT EXISTS appointment_status_history_um_estorno_idx
  ON public.appointment_status_history (appointment_id) WHERE evento = 'pacote_estorno';

COMMENT ON COLUMN public.appointment_status_history.detalhes IS
  'Antes/depois de mudanças que não são de status (horário, profissional, recorrência) e o pacote usado (evento pacote: client_package_id). Sem dado pessoal.';

-- 2) mover (arrastar na Agenda)
CREATE OR REPLACE FUNCTION public.brizu_mover_atendimento(
  _appointment_id uuid,
  _professional_id uuid,
  _starts_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _ends timestamptz;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _appointment_id IS NULL OR _professional_id IS NULL OR _starts_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava (quem não tem acesso não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _apt.status::text);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  IF _starts_at = _apt.starts_at AND _professional_id = _apt.professional_id THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true,
      'starts_at', _apt.starts_at, 'ends_at', _apt.ends_at, 'professional_id', _apt.professional_id);
  END IF;
  -- como book_appointment_admin: não agenda no passado
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DATA_INVALIDA');
  END IF;

  -- choque de horário: a MESMA trava consultiva do profissional que
  -- book_appointment_admin usa (reservas e movimentos se enfileiram)
  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments o
     WHERE o.professional_id = _professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
     WHERE b.shop_id = _shop AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO');
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, professional_id = _professional_id
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'horario', _apt.status, _apt.status, _uid, 'equipe', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at,
                                'professional_id', _apt.professional_id),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends,
                                  'professional_id', _professional_id)));

  RETURN jsonb_build_object('ok', true, 'idempotente', false,
    'starts_at', _starts_at, 'ends_at', _ends, 'professional_id', _professional_id);
END;
$$;

COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz) IS
  'Mover atendimento (arrastar na Agenda): operadores da loja; só em aberto; mesma duração; choque de horário e bloqueio conferidos no banco com a trava do profissional; histórico.';

REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz) TO authenticated;

-- 3) recorrência (pai e repetições numa transação só)
CREATE OR REPLACE FUNCTION public.brizu_criar_recorrencia(_parent_id uuid, _freq text, _count integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _pai record;
  _dias integer;
  _i integer;
  _ini timestamptz;
  _fim timestamptz;
  _res record;
  _criados integer := 0;
  _pulados jsonb := '[]'::jsonb;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _parent_id IS NULL OR _freq IS NULL OR _freq NOT IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY')
     OR _count IS NULL OR _count < 1 OR _count > 52 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _parent_id;
  IF _shop IS NULL OR NOT (
       public.brizu_operador_da_agenda(_shop, _uid)
    OR public.brizu_profissional_do_atendimento(_parent_id, _uid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- Plano Vitrine: sem agenda, sem recorrência
  IF public.brizu_recurso_liberado(_shop, 'agenda') IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PLANO_SEM_AGENDA');
  END IF;

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id, a.service_id,
         a.client_id, a.price, a.notes, a.recurrence_rule
    INTO _pai
    FROM public.appointments a WHERE a.id = _parent_id FOR UPDATE;
  IF NOT FOUND OR _pai.shop_id IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_parent_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _pai.status IN ('canceled', 'no_show') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _pai.status::text);
  END IF;
  IF _pai.service_id IS NULL OR _pai.client_id IS NULL OR _pai.professional_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INCOMPLETOS');
  END IF;
  -- uma série por atendimento: repetir o pedido não duplica as repetições
  IF _pai.recurrence_rule IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_RECORRENTE');
  END IF;
  -- atendimento pago por pacote não vira série: cada repetição copiaria o preço 0
  -- sem consumir sessão (auditoria, rodada 3). A ligação é o evento 'pacote' do
  -- histórico, gravado só por brizu_agendar_com_pacote (a tabela não tem escrita
  -- para authenticated), e não o texto da observação.
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = _pai.id AND h.evento = 'pacote') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_SEM_RECORRENCIA');
  END IF;
  -- e pelo que o PRÓPRIO atendimento carrega (auditoria, rodada 4): a reserva da
  -- Sofia com pacote (sofia_reservar_por_mensagem, 20261124001770) consome a
  -- sessão e zera o preço sem gravar o evento acima; qualquer outro caminho que
  -- pague por pacote também zera o preço. Pai com preço zero (ou sem preço) não
  -- vira série: cada repetição sairia de graça sem gastar sessão. Cortesia em
  -- série, se a loja quiser, é agendada uma a uma.
  IF coalesce(_pai.price, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRECO_ZERO_SEM_RECORRENCIA');
  END IF;

  -- mesma regra de antes (agenda-v2.functions.ts): mensal = 30 dias
  _dias := CASE _freq WHEN 'WEEKLY' THEN 7 WHEN 'BIWEEKLY' THEN 14 ELSE 30 END;
  FOR _i IN 1.._count LOOP
    _ini := _pai.starts_at + make_interval(days => _dias * _i);
    _fim := _pai.ends_at + make_interval(days => _dias * _i);
    -- o mesmo caminho da reserva pela equipe: choque, bloqueio e trava do
    -- profissional conferidos em book_appointment_admin
    SELECT * INTO _res FROM public.book_appointment_admin(
      _pai.shop_id, _pai.professional_id, _pai.service_id, _pai.client_id,
      _ini, _fim, _pai.price, _pai.notes);
    IF _res.ok IS TRUE AND _res.appointment_id IS NOT NULL THEN
      UPDATE public.appointments
         SET recurrence_parent_id = _pai.id, recurrence_rule = 'FREQ=' || _freq
       WHERE id = _res.appointment_id;
      _criados := _criados + 1;
    ELSE
      _pulados := _pulados || jsonb_build_array(jsonb_build_object(
        'starts_at', _ini, 'reason', coalesce(_res.error, 'unknown')));
    END IF;
  END LOOP;

  -- nenhuma repetição criada (todas as datas ocupadas ou bloqueadas): o pai NÃO
  -- fica marcado como recorrente, e a loja pode tentar de novo depois (auditoria,
  -- rodada 1)
  IF _criados = 0 THEN
    RETURN jsonb_build_object('ok', true, 'created', 0, 'skipped', _pulados);
  END IF;

  UPDATE public.appointments
     SET recurrence_rule = 'FREQ=' || _freq || ';COUNT=' || _count
   WHERE id = _pai.id;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_pai.id, _shop, 'recorrencia', _pai.status, _pai.status, _uid, 'equipe', NULL,
     jsonb_build_object('freq', _freq, 'count', _count, 'criados', _criados,
                        'pulados', jsonb_array_length(_pulados)));

  RETURN jsonb_build_object('ok', true, 'created', _criados, 'skipped', _pulados);
END;
$$;

COMMENT ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) IS
  'Cria as repetições de um atendimento (WEEKLY/BIWEEKLY/MONTHLY, 1 a 52) pelo caminho de book_appointment_admin e liga pai e filhos na mesma transação; operadores ou o profissional do atendimento; uma série por atendimento.';

REVOKE ALL ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) TO authenticated;

-- 4) agendar usando um pacote: o atendimento e o consumo da sessão do pacote numa
-- transação só (achado ALTO do Codex). Antes o agendamento rápido criava o
-- atendimento com preço 0 e consumia a sessão numa SEGUNDA chamada
-- (consume_package_session, que nem tem EXECUTE para authenticated: falhava sempre)
-- e tentava voltar o preço por um UPDATE pelo navegador (permission denied). Agora
-- ou existem os dois (atendimento pago pelo pacote e sessão consumida) ou nenhum.
CREATE OR REPLACE FUNCTION public.brizu_agendar_com_pacote(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _client_package_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _pac record;
  _res record;
  _restantes integer;
  _duracao integer;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _shop_id IS NULL OR _professional_id IS NULL OR _service_id IS NULL OR _client_id IS NULL
     OR _starts_at IS NULL OR _ends_at IS NULL OR _client_package_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  -- quem pode agendar nesta agenda: a MESMA regra do agendamento rápido
  -- (book_appointment_admin_authorized): dona, owner/admin/manager/reception, ou o
  -- profissional só na própria agenda. Antes, vínculo com a loja: o super_admin da
  -- plataforma passa no escopo, mas a reserva da equipe (book_appointment_admin,
  -- chamada aqui pela sessão) exige membro da loja; o caminho sem pacote
  -- (bookAppointmentAdmin) também confere is_shop_member antes. Mesma regra nos dois
  -- caminhos, recusada logo aqui (auditoria, rodada 9)
  IF public.is_shop_member(_shop_id, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END IF;
  BEGIN
    PERFORM public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- a duração é a do serviço cadastrado, conferida no banco (auditoria, rodada 3):
  -- um fim mais curto deixaria a agenda livre por cima do resto do serviço, um mais
  -- longo bloquearia horário à toa. Mesma comparação exata da reserva pública.
  SELECT s.duration_minutes INTO _duracao
    FROM public.services s WHERE s.id = _service_id AND s.shop_id = _shop_id;
  IF _duracao IS NULL OR _duracao <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SERVICO_INVALIDO');
  END IF;
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _duracao)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DURACAO_INVALIDA');
  END IF;

  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o
  -- mesmo pacote se enfileiram e não gastam a mesma sessão)
  SELECT cp.id, cp.status, cp.expires_at, cp.sessions_used, cp.total_sessions, sp.service_ids
    INTO _pac
    FROM public.client_packages cp
    JOIN public.service_packages sp ON sp.id = cp.package_id
   WHERE cp.id = _client_package_id AND cp.shop_id = _shop_id AND cp.client_id = _client_id
     FOR UPDATE OF cp;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INVALIDO');
  END IF;
  IF _pac.status = 'depleted' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  IF _pac.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INATIVO');
  END IF;
  IF _pac.expires_at IS NOT NULL AND _pac.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_VENCIDO');
  END IF;
  IF _pac.sessions_used >= _pac.total_sessions THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  -- pacote sem lista de serviços vale para todos (como listClientPackagesForService)
  IF coalesce(cardinality(_pac.service_ids), 0) > 0 AND NOT (_service_id = ANY (_pac.service_ids)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_NAO_COBRE');
  END IF;

  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do
  -- profissional), com preço 0: pago pelo pacote
  SELECT * INTO _res FROM public.book_appointment_admin(
    _shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 0,
    'Pago via pacote (sessão consumida)');
  IF _res.ok IS NOT TRUE OR _res.appointment_id IS NULL THEN
    -- nada foi gravado: a sessão do pacote não é consumida
    RETURN jsonb_build_object('ok', false, 'code', coalesce(_res.error, 'internal_error'));
  END IF;

  UPDATE public.client_packages
     SET sessions_used = sessions_used + 1,
         status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
   WHERE id = _client_package_id;
  _restantes := _pac.total_sessions - _pac.sessions_used - 1;

  -- a ligação atendimento -> pacote consumido (auditoria; também impede série
  -- de atendimento pago por pacote em brizu_criar_recorrencia)
  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  SELECT _res.appointment_id, _shop_id, 'pacote', a.status, a.status, _uid, 'equipe', NULL,
         jsonb_build_object('client_package_id', _client_package_id,
                            'sessions_used', _pac.sessions_used + 1,
                            'total_sessions', _pac.total_sessions)
    FROM public.appointments a WHERE a.id = _res.appointment_id;

  RETURN jsonb_build_object('ok', true, 'appointment_id', _res.appointment_id,
    'sessions_left', _restantes);
END;
$$;

COMMENT ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid) IS
  'Agendamento rápido usando pacote: cria o atendimento (preço 0, pelo caminho de book_appointment_admin) e consome a sessão do pacote do cliente na MESMA transação; quem: a regra de lock_appointment_actor_scope; pacote do cliente nesta loja, ativo, no prazo, com sessão e que cubra o serviço.';

REVOKE ALL ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid) TO authenticated;

-- 5) cancelou o atendimento pago por pacote: a sessão volta ao pacote (decisão do
-- orquestrador, 2026-12-03, achado ALTO do DeepSeek, rodada 5). Regra no BANCO,
-- num gatilho do cancelamento: vale para qualquer caminho (gerência, cliente,
-- servidor), na MESMA transação do cancelamento.
--   * só atendimentos com o evento 'pacote' (os de brizu_agendar_com_pacote); a
--     reserva da Sofia com pacote não tem a ligação e fica para a 20261124001970;
--   * falta (no_show) continua consumindo: só 'canceled' devolve, e só vindo de
--     pendente/confirmado (falta ou concluído levado a 'canceled' não devolve);
--   * uma vez só: entrar em 'canceled' de novo não devolve outra (evento
--     'pacote_estorno' + índice único); dois cancelamentos ao mesmo tempo se
--     enfileiram na trava da linha do atendimento, e duas devoluções no mesmo
--     pacote na trava da linha do pacote;
--   * pacote vencido, cancelado ou expirado (ou apagado) não recebe a sessão de
--     volta: o motivo fica no evento e o cancelamento segue sem erro.
CREATE OR REPLACE FUNCTION public.brizu_devolve_sessao_de_pacote_ao_cancelar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _pacote_id uuid;
  _pac record;
  _motivo text;
  _devolvida boolean := false;
BEGIN
  SELECT (h.detalhes ->> 'client_package_id')::uuid INTO _pacote_id
    FROM public.appointment_status_history h
   WHERE h.appointment_id = NEW.id AND h.evento = 'pacote';
  IF _pacote_id IS NULL THEN
    RETURN NULL;
  END IF;
  -- a trava do pacote vem ANTES da conferência "já devolvida": duas devoluções
  -- do mesmo atendimento não passam juntas pela conferência
  SELECT cp.id, cp.status, cp.expires_at, cp.sessions_used
    INTO _pac
    FROM public.client_packages cp WHERE cp.id = _pacote_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = NEW.id AND h.evento = 'pacote_estorno') THEN
    RETURN NULL;
  END IF;

  IF _pac.id IS NULL THEN
    _motivo := 'PACOTE_APAGADO';
  ELSIF _pac.status NOT IN ('active', 'depleted') THEN
    _motivo := 'PACOTE_INATIVO';
  ELSIF _pac.expires_at IS NOT NULL AND _pac.expires_at < now() THEN
    _motivo := 'PACOTE_VENCIDO';
  ELSIF _pac.sessions_used <= 0 THEN
    _motivo := 'NADA_A_DEVOLVER';
  ELSE
    UPDATE public.client_packages
       SET sessions_used = sessions_used - 1, status = 'active'
     WHERE id = _pacote_id;
    _devolvida := true;
  END IF;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (NEW.id, NEW.shop_id, 'pacote_estorno', OLD.status, NEW.status, auth.uid(),
     CASE
       WHEN coalesce(auth.role(), '') = 'service_role' THEN 'servidor'
       WHEN auth.uid() IS NOT NULL THEN 'sessao'
       ELSE 'sistema'
     END,
     _motivo,
     jsonb_build_object('client_package_id', _pacote_id, 'devolvida', _devolvida,
                        'pacote_status', _pac.status,
                        'sessions_used', CASE WHEN _devolvida THEN _pac.sessions_used - 1
                                              ELSE _pac.sessions_used END));
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.brizu_devolve_sessao_de_pacote_ao_cancelar() IS
  'Gatilho: atendimento pago por pacote (evento pacote) que entra em canceled devolve a sessão ao pacote, uma vez só (evento pacote_estorno); pacote vencido/inativo não recebe e o motivo fica no evento. Falta não devolve.';

REVOKE ALL ON FUNCTION public.brizu_devolve_sessao_de_pacote_ao_cancelar() FROM PUBLIC, anon, authenticated, service_role;

-- depois de trg_brizu_registra_historico_status (ordem alfabética): no histórico,
-- a linha do status vem antes da devolução
DROP TRIGGER IF EXISTS trg_brizu_sessao_de_pacote_ao_cancelar ON public.appointments;
CREATE TRIGGER trg_brizu_sessao_de_pacote_ao_cancelar
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  -- só cancelamento de atendimento EM ABERTO devolve: falta ou concluído levado a
  -- 'canceled' por qualquer caminho (cancel_appointment não confere o status
  -- anterior) não devolve a sessão usada (auditoria, rodada 8)
  WHEN (NEW.status = 'canceled' AND OLD.status IN ('pending', 'confirmed'))
  EXECUTE FUNCTION public.brizu_devolve_sessao_de_pacote_ao_cancelar();

-- 6) atendimento cancelado com a sessão JÁ devolvida não sai de 'canceled'
-- (auditoria, rodada 6): reativado, ele ficaria com preço 0 e sem sessão gasta
-- (atendido de graça), e virar falta furaria a regra "a falta consome". Para
-- atender, agenda-se de novo (pelo pacote, gastando a sessão). Sem devolução (sem
-- pacote, ou pacote vencido que não recebeu), nada muda.
CREATE OR REPLACE FUNCTION public.brizu_pacote_devolvido_nao_reativa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = OLD.id AND h.evento = 'pacote_estorno'
                AND (h.detalhes ->> 'devolvida')::boolean IS TRUE) THEN
    RAISE EXCEPTION 'PACOTE_DEVOLVIDO: atendimento cancelado com a sessão do pacote devolvida não volta; agende de novo'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.brizu_pacote_devolvido_nao_reativa() IS
  'Gatilho: atendimento cancelado cuja sessão de pacote já foi devolvida (pacote_estorno devolvida) não sai de canceled; agenda-se de novo.';

REVOKE ALL ON FUNCTION public.brizu_pacote_devolvido_nao_reativa() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_brizu_pacote_devolvido_nao_reativa ON public.appointments;
CREATE TRIGGER trg_brizu_pacote_devolvido_nao_reativa
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (OLD.status = 'canceled' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.brizu_pacote_devolvido_nao_reativa();

COMMIT;
