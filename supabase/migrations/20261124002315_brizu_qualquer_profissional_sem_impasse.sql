-- F26, etapa 3a-bis: "qualquer profissional" sem impasse de travas.
--
-- book_appointment_any_professional e book_appointment_any_professional_admin
-- tentam os profissionais da loja um a um (em ordem sorteada) chamando
-- book_appointment_safe / book_appointment_admin, que pegam a trava do
-- profissional (private.trava_profissional, de transação). A recusa de um
-- candidato (horário ocupado, bloqueado) volta como linha, sem erro: a trava
-- dele ficava presa até o fim da transação. Duas chamadas com ordens opostas
-- (P1 depois P2, P2 depois P1) se esperavam em cruz e o Postgres derrubava
-- uma delas (40P01; achado ALTO do Codex na auditoria da 20261124002310).
--
-- Agora cada candidato roda num bloco próprio (subtransação). Se ele recusa,
-- o bloco é desfeito de propósito e a trava dele sai junto (a trava de
-- transação pega dentro de um savepoint desfeito é solta; a recusa não grava
-- nada). A transação nunca segura duas travas de profissional ao mesmo tempo:
-- sem ciclo, sem recusa falsa por trava ocupada (a espera continua normal) e
-- com o mesmo sorteio de antes. Na versão do painel, a reserva de pagamento
-- viva (horario_reservado_pagamento, 20261124002310) passa a tentar o próximo
-- profissional, como o ocupado e o bloqueado (antes parava no primeiro); se
-- ninguém aceitar e algum tiver recusado por ela, a resposta é esse código; e
-- se a reserva viva no horário for do MESMO cliente (com qualquer
-- profissional), as duas versões recusam com esse código sem tentar ninguém.
-- Depende da 20261124002310 (o código horario_reservado_pagamento vem de
-- book_appointment_admin a partir dela): vai para produção depois dela.
-- Essa guarda é leitura sem trava (mitigação): uma reserva criada pelo mesmo
-- cliente no instante entre a checagem e a marcação passa. O mesmo cliente
-- com dois atendimentos ao mesmo tempo em profissionais diferentes é uma
-- lacuna anterior e geral (nenhum caminho de marcação serializa por cliente);
-- pendência registrada no PLANO-BRIZU.md (F26).
-- Limite conhecido: a garantia de uma trava por vez vale por chamada; quem
-- chamar a função duas vezes na mesma transação (ou já segurando a trava de
-- um profissional) empilha travas. Hoje nenhum chamador faz isso.
-- Só a volta do laço muda em cada função; o resto
-- é a definição vigente (schema inicial). Prova:
-- tests/sql/agenda-caminhos-concorrencia.sh (corrida qualquer-profissional:
-- duas chamadas em ordens opostas, impasse antes, nenhum depois) e
-- tests/sql/qualquer-profissional-sem-impasse.sql (uma trava por vez e o
-- sorteio sem vício).
--
-- Não redefine reschedule_appointment_authorized, cancel_appointment nem
-- book_appointment_guest (a 20261124002330 parte da 20261124002310).
BEGIN;

CREATE OR REPLACE FUNCTION public.book_appointment_any_professional(_shop_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _prof record;
  _res record;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 IF _shop_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'shop_required'::text; RETURN;
  END IF;
  -- o MESMO cliente com pagamento online em andamento nesse horário: não
  -- marca outro profissional por cima (como na versão do painel)
  -- (horário inválido segue para a validação de sempre, na função de dentro)
  IF _starts_at IS NOT NULL AND _ends_at IS NOT NULL AND _ends_at > _starts_at THEN
    IF EXISTS (
      SELECT 1 FROM public.appointment_holds h
       WHERE h.shop_id = _shop_id
         AND h.client_id = _client_id
         AND h.expires_at > clock_timestamp()
         AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
    END IF;
  END IF;
  FOR _prof IN
    SELECT p.id
      FROM public.professionals p
     WHERE p.shop_id = _shop_id AND p.active = true
     ORDER BY (
       SELECT count(*) FROM public.appointments a
        WHERE a.professional_id = p.id
          AND a.starts_at::date = _starts_at::date
          AND a.status NOT IN ('canceled','no_show')
     ) ASC, random()
  LOOP
    -- um bloco por candidato: na recusa ele é desfeito e a trava do
    -- profissional sai junto (uma trava de profissional por vez, sem ciclo)
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_safe(
        _shop_id, _prof.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      );
      IF _res.ok THEN
        RETURN QUERY SELECT true, _res.appointment_id, _prof.id, NULL::text; RETURN;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0B15';
    EXCEPTION WHEN SQLSTATE 'P0B15' THEN
      NULL;
    END;
  END LOOP;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'no_professional_available'::text;
END; $function$;

CREATE OR REPLACE FUNCTION public.book_appointment_any_professional_admin(_shop_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _pro record; _res record; _algum_reservado boolean := false;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 -- o MESMO cliente com pagamento online em andamento nesse horário (com
  -- qualquer profissional): não marca outro profissional por cima, senão ele
  -- fica com dois atendimentos no mesmo horário quando o pagamento concluir
  -- (auditoria DeepSeek da 20261124002315)
  -- (horário inválido segue para a validação de sempre, na função de dentro)
  IF _starts_at IS NOT NULL AND _ends_at IS NOT NULL AND _ends_at > _starts_at THEN
    IF EXISTS (
      SELECT 1 FROM public.appointment_holds h
       WHERE h.shop_id = _shop_id
         AND h.client_id = _client_id
         AND h.expires_at > clock_timestamp()
         AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
    END IF;
  END IF;
 FOR _pro IN
    SELECT p.id FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
    ORDER BY random()
  LOOP
    -- um bloco por candidato: na recusa ele é desfeito e a trava do
    -- profissional sai junto (uma trava de profissional por vez, sem ciclo)
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_admin(
        _shop_id, _pro.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      );
      IF _res.ok THEN
        RETURN QUERY SELECT true, _res.appointment_id, _pro.id, NULL::text; RETURN;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0B15';
    EXCEPTION WHEN SQLSTATE 'P0B15' THEN
      NULL;
    END;
    -- horário com reserva de pagamento viva (20261124002310) neste
    -- profissional: tenta o próximo, como no ocupado
    IF _res.error NOT IN ('slot_taken','blocked','horario_reservado_pagamento') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _res.error; RETURN;
    END IF;
    _algum_reservado := _algum_reservado OR coalesce(_res.error, '') = 'horario_reservado_pagamento';
  END LOOP;
  -- ninguém aceitou: se algum recusou por reserva de pagamento viva, a equipe
  -- fica sabendo disso (e não só "ocupado")
  IF _algum_reservado THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END; $function$;

COMMIT;
