-- 3563 (item 1.213, F2): os horários de quem não vem, para resolver.
--
--  1. Quem opera a agenda vê, de uma ausência, cada horário em aberto: cliente, serviço, hora, sinal e quem pode assumir.
--  2. Passar para outro e cancelar usam as rotinas de sempre (brizu_mover_atendimento, cancel_appointment).
--  3. Durante a ausência, horário com sinal pago só é cancelado pela equipe com dona ou sócia: o botão comum deixa de contornar a
--     lista (decisão 9).
-- Depois da 20261124003473 e da 20261124003373.
-- Desfazer: docs/deploy/rollback/20261124003563-desfaz-horarios-para-resolver.sql
-- Prova: tests/sql/horarios-para-resolver.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3563: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 'andamento': alguém está pagando agora; 'pago': há dinheiro do cliente com o estabelecimento (inclusive contestado); vazio: nada
CREATE FUNCTION private.brizu_sinal_do_atendimento(_appointment_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.id = _appointment_id AND a.payment_hold_until > clock_timestamp()) THEN 'andamento'
    WHEN EXISTS (SELECT 1 FROM public.customer_payments AS p
                  WHERE p.appointment_id = _appointment_id
                    AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK')
                    AND p.amount_cents > p.refunded_cents) THEN 'pago'
  END
$$;
REVOKE ALL ON FUNCTION private.brizu_sinal_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_horarios_da_ausencia(_ausencia_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  u private.brizu_ausencias%ROWTYPE;
  v_horarios jsonb;
BEGIN
  SELECT * INTO u FROM private.brizu_ausencias WHERE id = _ausencia_id;
  -- o que não existe, o de outro estabelecimento e quem não opera a agenda respondem igual
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_operador_da_agenda(u.shop_id, auth.uid()) IS NOT TRUE
     OR u.situacao <> 'ativa' OR u.bloqueio_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'inicio', a.starts_at, 'fim', a.ends_at,
           'cliente', coalesce(c.name, a.atendido_nome), 'servico', s.name,
           'sinal', private.brizu_sinal_do_atendimento(a.id),
           'para', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nome', p.name) ORDER BY p.name), '[]'::jsonb)
                      FROM public.professionals AS p
                      JOIN public.professional_services AS ps
                        ON ps.professional_id = p.id AND ps.shop_id = p.shop_id AND ps.service_id = a.service_id
                     WHERE p.shop_id = u.shop_id AND p.active AND p.id <> a.professional_id
                       -- só quem está livre; o mover confere tudo de novo na hora
                       AND NOT EXISTS (SELECT 1 FROM public.appointments AS o
                                        WHERE o.professional_id = p.id AND o.status NOT IN ('canceled', 'no_show')
                                          AND o.starts_at < a.ends_at AND o.ends_at > a.starts_at)
                       AND NOT EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
                                        WHERE b.shop_id = u.shop_id AND (b.professional_id IS NULL OR b.professional_id = p.id)
                                          AND b.starts_at < a.ends_at AND b.ends_at > a.starts_at)
                       AND NOT EXISTS (SELECT 1 FROM public.appointment_holds AS h
                                        WHERE h.professional_id = p.id AND h.expires_at > clock_timestamp()
                                          AND h.starts_at < a.ends_at AND h.ends_at > a.starts_at)))
           ORDER BY a.starts_at, a.id), '[]'::jsonb)
    INTO v_horarios
    FROM public.appointments AS a
    LEFT JOIN public.clients AS c ON c.id = a.client_id
    LEFT JOIN public.services AS s ON s.id = a.service_id
   WHERE a.professional_id = u.professional_id AND a.status IN ('pending', 'confirmed')
     AND a.ends_at > now() AND a.starts_at >= u.inicio AND a.starts_at < u.fim;
  RETURN jsonb_build_object('ok', true, 'dona', public.brizu_dona_da_loja(u.shop_id, auth.uid()) IS TRUE,
                            'horarios', v_horarios);
END;
$$;
COMMENT ON FUNCTION public.brizu_horarios_da_ausencia(uuid) IS
  'Os horários em aberto de uma ausência ativa, com o sinal e quem pode assumir. Só quem opera a agenda. Código: NAO_ENCONTRADO.';
REVOKE ALL ON FUNCTION public.brizu_horarios_da_ausencia(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_horarios_da_ausencia(uuid) TO authenticated;

SELECT pg_temp.trocar('public.cancel_appointment(uuid,text)',
  $de$  -- o gatilho de status lê isto: aviso ao cliente só quando a equipe cancela
$de$,
  $para$  -- durante a ausência, o sinal pago é da dona ou da sócia: a devolução passa por elas (20261124003563)
  if _equipe and private.brizu_de_ausente(_appointment_id)
     and private.brizu_sinal_do_atendimento(_appointment_id) = 'pago'
     and public.brizu_dona_da_loja(_shop, auth.uid()) is not true then
    return query select false, 'signal_owner_only'::text; return;
  end if;

  -- o gatilho de status lê isto: aviso ao cliente só quando a equipe cancela
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
