-- Desfazer uma falta marcada por engano (decisão do orquestrador, 2026-12-02).
--
-- Antes: falta era final. O status `no_show` não voltava, o evento de cobrança
-- (`barber_no_show_events`, 'registered') ficava esperando a gerência cobrar, e
-- não havia como voltar. Uma falta marcada por engano (cliente
-- estava na loja, clique errado) virava cobrança no cartão do cliente.
--
-- Agora `brizu_desfazer_falta(_appointment_id, _motivo)`:
--   * só a DONA ou a GERÊNCIA da loja do atendimento (brizu_gerencia_da_loja,
--     a mesma regra de cobrar falta); recepção NÃO desfaz;
--   * só enquanto a falta não virou cobrança: evento 'registered' ou 'failed', ou
--     'waived' de valor zero, sem PaymentIntent e sem charged_at (nunca foi ao
--     cartão). 'pending' (cobrança em andamento), 'paid' e 'failed' com
--     PaymentIntent recusam com COBRANCA_EM_ANDAMENTO (estorno é na Stripe);
--   * numa transação só, com o atendimento e o evento travados (FOR UPDATE):
--       - o status volta ao de antes da falta (guardado pelo gatilho abaixo no
--         momento em que virou no_show); sem esse registro (falta antiga ou
--         criada já como falta) recusa ORIGEM_DESCONHECIDA, sem inventar status;
--       - o evento vira 'waived' com motivo obrigatório, quem e quando;
--       - clients.total_no_shows desce sozinho: o gatilho trg_appt_reliability
--         recalcula o contador (e reliability_score) pelos status, nunca < 0;
--       - o cliente NÃO recebe WhatsApp de "confirmado" (brizu.avisar_cliente
--         = 'off' só nesta transação);
--   * idempotente: falta já desfeita responde ok com ja_desfeita = true;
--   * horário já ocupado por outro atendimento (appointments_no_overlap)
--     recusa com HORARIO_OCUPADO e não muda nada.
-- Falta sem evento de cobrança (o registro falhou) também se desfaz: volta o
-- status.
-- Respostas em jsonb: {ok, code?, ...}. Sem dado pessoal na resposta.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

-- 1) o status de antes da falta, guardado no próprio atendimento
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS status_antes_da_falta public.appointment_status;

COMMENT ON COLUMN public.appointments.status_antes_da_falta IS
  'Status do atendimento no momento em que virou no_show (gatilho brizu_guarda_status_antes_da_falta). Usado por brizu_desfazer_falta para devolver o status; limpo ao desfazer.';

CREATE OR REPLACE FUNCTION public.brizu_guarda_status_antes_da_falta()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- A coluna é SÓ deste gatilho (e de brizu_desfazer_falta, que a limpa): um valor
  -- escrito à mão decidiria para qual status o desfazer volta (achado do Codex).
  -- authenticated nem tem UPDATE em appointments (só SELECT, schema inicial), mas
  -- o servidor (service_role) grava a linha; qualquer valor mandado é ignorado.
  IF TG_OP = 'INSERT' THEN
    -- criado já como falta (importação, lançamento retroativo): não há "antes" e
    -- nada é inventado (achado do DeepSeek, rodada 7: 'confirmed' é o status de
    -- pago); o desfazer recusa ORIGEM_DESCONHECIDA
    NEW.status_antes_da_falta := NULL;
  ELSIF NEW.status = 'no_show' AND OLD.status IS DISTINCT FROM 'no_show' THEN
    NEW.status_antes_da_falta := OLD.status;
  ELSIF coalesce(current_setting('brizu.desfazendo_falta', true), '') = 'on' THEN
    NULL; -- brizu_desfazer_falta limpando a coluna
  ELSE
    NEW.status_antes_da_falta := OLD.status_antes_da_falta;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_guarda_status_antes_da_falta() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_guarda_status_antes_da_falta ON public.appointments;
CREATE TRIGGER brizu_guarda_status_antes_da_falta
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.brizu_guarda_status_antes_da_falta();
-- Sem DEFAULT na coluna, de propósito: um valor em TODO atendimento diria "esteve
-- em falta". Faltas de antes desta migração ficam NULL (nada é reescrito em
-- massa) e brizu_desfazer_falta as recusa (ORIGEM_DESCONHECIDA).

-- 2) quem desfez, quando e por quê, no próprio evento de cobrança
ALTER TABLE public.barber_no_show_events
  ADD COLUMN IF NOT EXISTS desfeita_em timestamptz,
  ADD COLUMN IF NOT EXISTS desfeita_por uuid,
  ADD COLUMN IF NOT EXISTS motivo_desfeita text;

ALTER TABLE public.barber_no_show_events
  DROP CONSTRAINT IF EXISTS barber_no_show_events_desfeita_coerente;
ALTER TABLE public.barber_no_show_events
  ADD CONSTRAINT barber_no_show_events_desfeita_coerente CHECK (
    desfeita_em IS NULL
    OR (charge_status = 'waived'
        AND length(btrim(coalesce(motivo_desfeita, ''))) >= 3)
  );
-- desfeita_por NULL = o próprio sistema (o atendimento saiu de falta por outro
-- caminho, como o check-in pelo QR; gatilho brizu_falta_dispensada_ao_sair)

-- quem/quando/motivo do desfazer só são gravados pela função (ou pelo servidor,
-- que reabre a cobrança quando a falta é marcada de novo): a política "owners
-- write no_show" deixa a dona gravar o evento pela API, e sem esta trava ela
-- poderia forjar desfeita_por ou apagar o histórico. Recusa com 42501.
CREATE OR REPLACE FUNCTION public.brizu_desfeita_so_pela_funcao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR coalesce(auth.role(), '') = 'service_role'
     OR coalesce(current_setting('brizu.desfazendo_falta', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  -- INSERT já "desfeito" também é forja (e esconderia a falta da varredura)
  IF TG_OP = 'INSERT' THEN
    IF NEW.desfeita_em IS NOT NULL OR NEW.desfeita_por IS NOT NULL
       OR NEW.motivo_desfeita IS NOT NULL THEN
      RAISE EXCEPTION 'falta só é desfeita pela função brizu_desfazer_falta'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.desfeita_em IS DISTINCT FROM OLD.desfeita_em
     OR NEW.desfeita_por IS DISTINCT FROM OLD.desfeita_por
     OR NEW.motivo_desfeita IS DISTINCT FROM OLD.motivo_desfeita THEN
    RAISE EXCEPTION 'falta só é desfeita pela função brizu_desfazer_falta'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_desfeita_so_pela_funcao() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_desfeita_so_pela_funcao ON public.barber_no_show_events;
CREATE TRIGGER trg_brizu_desfeita_so_pela_funcao
  BEFORE INSERT OR UPDATE OF desfeita_em, desfeita_por, motivo_desfeita ON public.barber_no_show_events
  FOR EACH ROW EXECUTE FUNCTION public.brizu_desfeita_so_pela_funcao();

COMMENT ON COLUMN public.barber_no_show_events.desfeita_em IS
  'Quando a falta foi desfeita (brizu_desfazer_falta). Com desfeita_em, o evento é waived e não é cobrado.';
COMMENT ON COLUMN public.barber_no_show_events.desfeita_por IS
  'auth.uid() de quem desfez a falta (dona ou gerência da loja).';
COMMENT ON COLUMN public.barber_no_show_events.motivo_desfeita IS
  'Motivo obrigatório informado ao desfazer a falta.';

-- 3) desfazer
CREATE OR REPLACE FUNCTION public.brizu_desfazer_falta(_appointment_id uuid, _motivo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _motivo_limpo text := btrim(coalesce(_motivo, ''));
  _apt record;
  _evt record;
  _tem_evento boolean;
  _evento_ja_desfeito boolean;
  _status_volta public.appointment_status;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF length(_motivo_limpo) < 3 OR length(_motivo_limpo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
  END IF;

  -- trava o atendimento: duas pessoas desfazendo (ou desfazendo enquanto alguém
  -- mexe no status) não se cruzam
  SELECT a.id, a.shop_id, a.client_id, a.status, a.status_antes_da_falta
    INTO _apt
    FROM public.appointments a
   WHERE a.id = _appointment_id
   FOR UPDATE;
  -- sem atendimento e sem permissão respondem igual: não revela o que existe
  IF NOT FOUND OR NOT public.brizu_gerencia_da_loja(_apt.shop_id, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  -- trava o evento de cobrança, se houver: a cobrança troca registered ->
  -- pending com UPDATE condicional, então não passa enquanto esta transação
  -- segura a linha, e esta não passa se a cobrança já tiver começado
  SELECT e.id, e.charge_status, e.charge_amount, e.desfeita_em,
         e.stripe_payment_intent_id, e.charged_at
    INTO _evt
    FROM public.barber_no_show_events e
   WHERE e.appointment_id = _apt.id
   FOR UPDATE;
  _tem_evento := FOUND;
  _evento_ja_desfeito := _tem_evento AND _evt.desfeita_em IS NOT NULL;

  -- o STATUS decide primeiro: fora de falta, ou já foi desfeita (idempotente) ou
  -- não há o que desfazer. Em falta com o evento já desfeito (marcada de novo e o
  -- registro ainda não reabriu), segue: volta o status e o evento fica como está.
  IF _apt.status <> 'no_show' THEN
    IF _evento_ja_desfeito THEN
      RETURN jsonb_build_object('ok', true, 'ja_desfeita', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ESTA_EM_FALTA');
  END IF;

  -- nunca foi ao cartão: status de antes da cobrança E nenhum rastro de
  -- pagamento. (A cobrança reserva registered -> pending com compara-e-troca
  -- ANTES de chamar a Stripe, em src/lib/revenue-charges.functions.ts; esta
  -- linha está travada aqui, então a reserva espera e depois não casa.)
  -- 'failed' sem PaymentIntent (cartão recusado antes de existir cobrança) também
  -- nunca moveu dinheiro: pode ser desfeita (achado do DeepSeek, rodada 6)
  IF _tem_evento AND NOT _evento_ja_desfeito AND NOT (
    (_evt.charge_status IN ('registered', 'failed')
     OR (_evt.charge_status = 'waived' AND coalesce(_evt.charge_amount, 0) = 0))
    AND _evt.stripe_payment_intent_id IS NULL
    AND _evt.charged_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COBRANCA_EM_ANDAMENTO');
  END IF;

  -- volta ao status de antes. Guardado e em aberto: volta a ele. Guardado e
  -- ENCERRADO (cancelado/concluído marcado como falta por fora): não ressuscita o
  -- atendimento. Sem registro (falta de antes desta migração, ou criada já como
  -- falta): não inventa status ('confirmed' é o de pago; achado do DeepSeek,
  -- rodada 7). Os dois casos recusam para a gerência resolver fora do desfazer.
  IF _apt.status_antes_da_falta IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORIGEM_DESCONHECIDA');
  END IF;
  IF _apt.status_antes_da_falta NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'STATUS_ANTERIOR_ENCERRADO');
  END IF;
  _status_volta := _apt.status_antes_da_falta;

  -- desfazer não avisa o cliente ("confirmado"): só nesta transação
  PERFORM set_config('brizu.avisar_cliente', 'off', true);

  -- libera as travas das colunas do desfazer (status_antes_da_falta e
  -- desfeita_*) SÓ para os dois UPDATEs abaixo
  PERFORM set_config('brizu.desfazendo_falta', 'on', true);
  BEGIN
    UPDATE public.appointments
       SET status = _status_volta,
           status_antes_da_falta = NULL
     WHERE id = _apt.id;
  EXCEPTION WHEN exclusion_violation THEN
    -- o horário foi ocupado depois da falta; nada muda (subtransação desfeita)
    PERFORM set_config('brizu.desfazendo_falta', '', true);
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END;

  IF _tem_evento AND NOT _evento_ja_desfeito THEN
    UPDATE public.barber_no_show_events
       SET charge_status = 'waived',
           desfeita_em = now(),
           desfeita_por = _uid,
           motivo_desfeita = _motivo_limpo,
           updated_at = now()
     WHERE id = _evt.id;
  END IF;
  PERFORM set_config('brizu.desfazendo_falta', '', true);
  -- clients.total_no_shows (e reliability_score) NÃO é mexido aqui: o gatilho
  -- trg_appt_reliability recalcula a partir dos status dos atendimentos quando
  -- o status volta acima; descontar à mão contaria em dobro.

  RETURN jsonb_build_object(
    'ok', true,
    'ja_desfeita', false,
    'status', _status_volta::text,
    'tinha_registro', _tem_evento AND NOT _evento_ja_desfeito
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_desfazer_falta(uuid, text) IS
  'Desfaz uma falta marcada por engano: só dona/gerência (brizu_gerencia_da_loja de auth.uid()), só antes da cobrança (registered ou waived de valor zero), motivo obrigatório; volta o status (o gatilho trg_appt_reliability recalcula total_no_shows), evento vira waived com quem/quando/motivo. Idempotente.';

REVOKE ALL ON FUNCTION public.brizu_desfazer_falta(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_falta(uuid, text) TO authenticated;

-- 4) gravar o evento de cobrança da falta com o atendimento TRAVADO
--
-- O servidor (recordNoShow) lia o status sem trava e gravava o evento depois:
-- um desfazer no meio deixava cobrança 'registered' para um atendimento já
-- restaurado (achado do Codex). Aqui o atendimento e o evento são travados na
-- mesma ordem de brizu_desfazer_falta (atendimento, depois evento), então os
-- dois se enfileiram: ou o registro vê o status já restaurado e recusa, ou o
-- desfazer vê o evento já gravado. O valor continua decidido no servidor
-- (valorDaFalta, regra única com a prévia) e chega pronto; só service_role.
CREATE OR REPLACE FUNCTION public.brizu_gravar_evento_de_falta(
  _appointment_id uuid,
  _service_value numeric,
  _charge_percent integer,
  _charge_amount numeric,
  _reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _apt record;
  _evt record;
  _tem_evento boolean;
  _id uuid;
  _percent_agora integer;
BEGIN
  IF _charge_amount IS NULL OR _charge_amount < 0 OR _charge_percent IS NULL
     OR _charge_percent < 0 OR _service_value IS NULL OR _service_value < 0 THEN
    RAISE EXCEPTION 'valores da falta inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.service_id, a.starts_at, a.status,
         a.price
    INTO _apt
    FROM public.appointments a
   WHERE a.id = _appointment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  SELECT e.id, e.charge_amount, e.charge_percent, e.desfeita_em, e.motivo_desfeita, e.notes
    INTO _evt
    FROM public.barber_no_show_events e
   WHERE e.appointment_id = _apt.id
   FOR UPDATE;
  _tem_evento := FOUND;

  -- já registrada (não desfeita): devolve o valor GRAVADO
  IF _tem_evento AND _evt.desfeita_em IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'event_id', _evt.id, 'ja_registrada', true,
      'charge_amount', _evt.charge_amount, 'charge_percent', _evt.charge_percent);
  END IF;

  -- só grava para atendimento que ESTÁ em falta (lido com a trava)
  IF _apt.status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ESTA_EM_FALTA');
  END IF;

  -- compara-e-troca do VALOR (achado do Codex): o servidor calculou com o preço e a
  -- política que leu antes desta trava. Preço (atendimento travado acima) e
  -- política (FOR SHARE: ninguém a muda até o fim desta transação) são relidos
  -- aqui; se mudaram, recusa VALOR_MUDOU e o servidor recalcula com o de agora.
  -- Política que ainda NÃO existe não é travada pelo FOR SHARE: a trava consultiva
  -- da loja (a mesma do gatilho brizu_politica_de_falta_serializa no INSERT da
  -- política) faz a criação da primeira política esperar este registro, ou este
  -- registro esperar a criação e então enxergá-la (achado do Codex, rodada 3).
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _apt.shop_id::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent_agora
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _apt.shop_id
   FOR SHARE;
  IF NOT FOUND THEN
    _percent_agora := 0;
  END IF;
  IF coalesce(_apt.price, 0) <> _service_value OR _percent_agora <> _charge_percent THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_MUDOU');
  END IF;
  -- o VALOR também é conferido aqui (achado do Codex e do DeepSeek, rodada 6): a
  -- mesma regra de valorDaFalta (centavos inteiros, meio centavo para cima; round
  -- de numeric positivo arredonda o meio para cima). Divergência é defeito do
  -- chamador, não corrida: recusa com erro.
  IF _charge_amount <> round(round(_service_value * 100) * _charge_percent / 100) / 100 THEN
    RAISE EXCEPTION 'valor da falta não confere com preço x percentual' USING ERRCODE = '22023';
  END IF;

  IF _tem_evento THEN
    -- falta desfeita e marcada de novo: reabre a MESMA linha (índice único), com o
    -- valor de agora; o registro do desfazer vai para notes
    PERFORM set_config('brizu.desfazendo_falta', 'on', true);
    UPDATE public.barber_no_show_events
       SET charge_status = 'registered',
           service_value = _service_value,
           charge_percent = _charge_percent,
           charge_amount = _charge_amount,
           scheduled_at = _apt.starts_at,
           reason = _reason,
           notes = concat_ws(E'\n', nullif(_evt.notes, ''),
                     'Falta desfeita em ' || _evt.desfeita_em::text || ': '
                     || coalesce(_evt.motivo_desfeita, '')),
           desfeita_em = NULL,
           desfeita_por = NULL,
           motivo_desfeita = NULL,
           stripe_error = NULL,
           updated_at = now()
     WHERE id = _evt.id;
    PERFORM set_config('brizu.desfazendo_falta', '', true);
    _id := _evt.id;
  ELSE
    INSERT INTO public.barber_no_show_events (
      shop_id, appointment_id, client_id, professional_id, service_id, scheduled_at,
      service_value, charge_percent, charge_amount, charge_status, reason
    ) VALUES (
      _apt.shop_id, _apt.id, _apt.client_id, _apt.professional_id, _apt.service_id,
      _apt.starts_at, _service_value, _charge_percent, _charge_amount, 'registered', _reason
    )
    RETURNING id INTO _id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'event_id', _id, 'ja_registrada', false,
    'charge_amount', _charge_amount, 'charge_percent', _charge_percent);
END;
$$;

COMMENT ON FUNCTION public.brizu_gravar_evento_de_falta(uuid, numeric, integer, numeric, text) IS
  'Grava (ou reabre, se desfeita) o evento de cobrança da falta com o atendimento travado (FOR UPDATE, mesma ordem de brizu_desfazer_falta): só para atendimento em no_show; já registrada devolve o valor gravado. Valor decidido pelo servidor (valorDaFalta). Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_gravar_evento_de_falta(uuid, numeric, integer, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_evento_de_falta(uuid, numeric, integer, numeric, text) TO service_role;

-- 5) a criação da PRIMEIRA política de faltas da loja espera um registro de falta em
-- andamento (e vice-versa), pela mesma trava consultiva por loja. Mudança de política
-- que já existe é coberta pelo FOR SHARE da função acima.
CREATE OR REPLACE FUNCTION public.brizu_politica_de_falta_serializa()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || NEW.shop_id::text, 0));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_politica_de_falta_serializa() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_politica_de_falta_serializa ON public.barber_cancellation_policies;
CREATE TRIGGER trg_brizu_politica_de_falta_serializa
  BEFORE INSERT ON public.barber_cancellation_policies
  FOR EACH ROW EXECUTE FUNCTION public.brizu_politica_de_falta_serializa();

-- 6) só se COBRA falta de atendimento que ainda ESTÁ em falta (achado do Codex,
-- rodada 4). Há caminho que tira o atendimento de no_show sem passar por
-- brizu_desfazer_falta (ex.: check-in do cliente pelo QR, que põe 'confirmed'),
-- deixando o evento 'registered'. A reserva da cobrança (charge_status ->
-- 'pending', feita pelo servidor antes da Stripe) trava o atendimento e recusa se
-- ele não está mais em no_show: o cliente que estava na loja não é cobrado. Vale
-- para TODOS os papéis, inclusive o servidor. A leitura do status é SEM trava, de
-- propósito: o UPDATE da reserva já segura o evento, e o desfazer trava o
-- atendimento e depois o evento; travar o atendimento aqui (evento -> atendimento)
-- faria um ciclo com ele. Com o desfazer, a consistência vem da trava do evento:
-- se a reserva grava 'pending' primeiro, o desfazer espera e recusa
-- COBRANCA_EM_ANDAMENTO; se o desfazer grava primeiro, a reserva não casa.
CREATE OR REPLACE FUNCTION public.brizu_cobra_so_falta_em_aberto()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _status public.appointment_status;
BEGIN
  IF NEW.charge_status = 'pending' AND OLD.charge_status IS DISTINCT FROM 'pending'
     AND NEW.appointment_id IS NOT NULL THEN
    SELECT a.status INTO _status
      FROM public.appointments a
     WHERE a.id = NEW.appointment_id;
    IF _status IS DISTINCT FROM 'no_show' THEN
      RAISE EXCEPTION 'falta não cobrada: o atendimento não está mais marcado como falta'
        USING ERRCODE = '42501';
    END IF;
    -- o VALOR que vai à Stripe confere com a fórmula sobre o preço e o percentual
    -- gravados no próprio evento (achado do Codex, rodada 7: evento antigo ou
    -- gravado com outra regra não pode ser cobrado com valor errado)
    IF NEW.charge_amount IS DISTINCT FROM
       round(round(NEW.service_value * 100) * NEW.charge_percent / 100) / 100 THEN
      RAISE EXCEPTION 'falta não cobrada: o valor gravado não confere com preço x percentual'
        USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_cobra_so_falta_em_aberto() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_cobra_so_falta_em_aberto ON public.barber_no_show_events;
CREATE TRIGGER trg_brizu_cobra_so_falta_em_aberto
  BEFORE UPDATE OF charge_status ON public.barber_no_show_events
  FOR EACH ROW EXECUTE FUNCTION public.brizu_cobra_so_falta_em_aberto();

-- 7) FALTA SÓ SAI PELO DESFAZER (achados do Codex e do DeepSeek, rodadas 5 a 7).
-- O atendimento em no_show não volta por nenhum outro caminho, para NENHUM papel
-- (equipe, servidor, check-in do cliente pelo QR): só brizu_desfazer_falta, que
-- confere dona/gerência, exige motivo, recusa cobrança em andamento ou feita e
-- grava quem/quando (marca brizu.desfazendo_falta = 'on' só na sua transação).
-- Assim nenhuma saída sem autorização dispensa a cobrança, nenhum evento fica
-- órfão e o check-in de quem foi marcado como falta é recusado (a gerência
-- desfaz, se for o caso). Sessões de manutenção do banco (postgres,
-- supabase_admin) ficam de fora: não são caminho do app.
CREATE OR REPLACE FUNCTION public.brizu_falta_so_sai_pelo_desfazer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'no_show' AND NEW.status IS DISTINCT FROM 'no_show'
     AND coalesce(current_setting('brizu.desfazendo_falta', true), '') <> 'on'
     AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'atendimento marcado como falta só volta pelo desfazer (dona ou gerência)'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_falta_so_sai_pelo_desfazer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_falta_so_sai_pelo_desfazer ON public.appointments;
CREATE TRIGGER trg_brizu_falta_so_sai_pelo_desfazer
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.brizu_falta_so_sai_pelo_desfazer();

-- 7b) o evento de cobrança da falta NÃO é gravado pela API (achado do Codex e do
-- DeepSeek, rodada 8). A política "owners write no_show" com INSERT/UPDATE/DELETE
-- para authenticated deixava a dona trocar valor, percentual e status do evento
-- direto (cobrar outro valor, dispensar sem o desfazer, apagar). O app só LÊ esta
-- tabela pela sessão do usuário; toda escrita é do servidor (service_role) ou das
-- funções SECURITY DEFINER desta migração. Leitura ("members read no_show") segue.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.barber_no_show_events FROM PUBLIC, anon, authenticated;

-- 8) dados de antes desta migração (achado do DeepSeek, rodada 7). Aqui ainda não há
-- produção; o ajuste deixa o banco coerente com as regras acima:
--  a) falta ainda não cobrada cujo atendimento JÁ não estava em falta (check-in
--     antigo pelo QR) vira desfeita pelo sistema: não fica cobrável e impossível
--     de cobrar;
--  b) falta ainda não cobrada, em falta, com valor gravado pela regra antiga
--     (ponto flutuante) passa a ter o valor da regra atual (centavos inteiros).
-- Só 'registered' e 'failed' sem PaymentIntent e sem charged_at (nunca foi à Stripe).
DO $$
BEGIN
PERFORM set_config('brizu.desfazendo_falta', 'on', true);
UPDATE public.barber_no_show_events e
   SET charge_status = 'waived',
       desfeita_em = now(),
       desfeita_por = NULL,
       motivo_desfeita = 'migração 20261124001880: o atendimento já não estava em falta',
       updated_at = now()
  FROM public.appointments a
 WHERE a.id = e.appointment_id
   AND a.status <> 'no_show'
   AND e.desfeita_em IS NULL
   AND e.charge_status IN ('registered', 'failed')
   AND e.stripe_payment_intent_id IS NULL
   AND e.charged_at IS NULL;
UPDATE public.barber_no_show_events e
   SET charge_amount = round(round(e.service_value * 100) * e.charge_percent / 100) / 100,
       updated_at = now()
 WHERE e.desfeita_em IS NULL
   AND e.charge_status IN ('registered', 'failed')
   AND e.stripe_payment_intent_id IS NULL
   AND e.charged_at IS NULL
   AND e.charge_amount IS DISTINCT FROM round(round(e.service_value * 100) * e.charge_percent / 100) / 100;
PERFORM set_config('brizu.desfazendo_falta', '', true);
END
$$;

COMMIT;
