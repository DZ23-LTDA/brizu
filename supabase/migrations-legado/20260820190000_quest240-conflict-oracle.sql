-- Migration 240: check_slot_conflict / check_appointment_conflict eram um
-- oraculo de agenda aberto ao publico.
--
-- As duas sao SECURITY DEFINER, aceitam um `_professional_id` vindo do chamador
-- e nunca conferem se quem pergunta tem alguma relacao com aquela loja. E o
-- EXECUTE estava concedido a `anon` e a PUBLIC — o historico de migracoes mostra
-- um vai-e-vem: 20260620235401 e 20260730201048 devolveram o GRANT para `anon`
-- depois de revogacoes anteriores.
--
-- O id do profissional e publico DE PROPOSITO: sai de `public_professionals`,
-- que a pagina de agendamento consome. Entao basta pegar o id na vitrine e
-- sondar intervalos. Provado no ensaio, como anon:
--
--   O0 id do profissional obtido da vitrine publica = bbbb0003-...
--   O1 sondagem 10d+0h  -> true   (ocupado)
--   O2 sondagem 10d+3h  -> false  (livre)
--   O4 leitura direta de appointments = 0 linhas
--
-- Ou seja: a RLS de `appointments` segurava a tabela, e a funcao entregava o
-- mesmo conteudo por outro caminho. Varrendo de 30 em 30 minutos sai o mapa da
-- agenda:
--
--   30/08 10:30  livre
--   30/08 11:00  OCUPADO
--   30/08 11:30  OCUPADO
--   30/08 12:00  OCUPADO
--   30/08 12:30  livre
--
-- Nao e so "ocupado ou nao": repetindo a varredura sai o horario exato de inicio
-- e fim de cada atendimento, por profissional, em qualquer data, de qualquer
-- loja do marketplace, sem login. Taxa de ocupacao, horario de pico e volume de
-- um concorrente viram consulta publica.
--
-- A disponibilidade legitima da pagina publica NAO passa por aqui: quem calcula
-- e `computeShopAvailability` (availability.server.ts), no servidor, com
-- service_role. As duas unicas chamadas destas funcoes no codigo sao do painel
-- administrativo (`agenda-v2.functions.ts` e `admin/agenda.tsx`), com o usuario
-- logado — que e membro da loja.
--
-- Correcao: mesma preambulo de autorizacao das RPCs de tenant (quest232) —
-- service_role passa, membro da loja passa, o resto leva `forbidden`. E o
-- EXECUTE sai de anon/PUBLIC de novo, agora junto com a checagem, para que
-- reconceder o grant sozinho nao volte a abrir o oraculo.

CREATE OR REPLACE FUNCTION public.check_appointment_conflict(
  _professional_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _exclude_id uuid DEFAULT NULL::uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _shop uuid;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND current_user <> 'service_role' THEN
    SELECT p.shop_id INTO _shop FROM public.professionals p WHERE p.id = _professional_id;
    IF _shop IS NULL OR NOT public.is_shop_member(_shop, auth.uid()) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND status NOT IN ('canceled','no_show')
       AND (_exclude_id IS NULL OR id <> _exclude_id)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_slot_conflict(
  _shop_id uuid,
  _professional_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _exclude_appt uuid DEFAULT NULL::uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND current_user <> 'service_role' THEN
    IF NOT public.is_shop_member(_shop_id, auth.uid()) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    -- O profissional tem de ser desta loja: senao bastava informar a propria
    -- loja como `_shop_id` e sondar o profissional de outra.
    IF NOT EXISTS (
      SELECT 1 FROM public.professionals p
       WHERE p.id = _professional_id AND p.shop_id = _shop_id
    ) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND status NOT IN ('canceled','no_show')
       AND (_exclude_appt IS NULL OR id <> _exclude_appt)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE shop_id = _shop_id
       AND (professional_id IS NULL OR professional_id = _professional_id)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid)
  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)
  TO authenticated, service_role;
