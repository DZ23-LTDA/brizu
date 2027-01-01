-- Lista de espera que continua (R62 A3, roteiro item 1.157).
-- Antes: quem recebia uma oferta ia para "oferecida" e nunca mais era avisado; a vaga era oferecida mesmo já ocupada,
-- bloqueada ou passada; e com o plano vencido a equipe não conseguia nem tirar alguém da lista.
-- Agora a pessoa fica aguardando até a janela dela acabar. public.brizu_ofertas_da_vaga escolhe quem avisar e já marca o
-- aviso, uma vaga por vez em cada estabelecimento: até 5 por vaga, quem nunca foi avisado primeiro, no máximo um aviso por hora para a mesma
-- pessoa (a mensagem leva o link da agenda, que mostra todas as vagas) e nunca a mesma vaga de novo.
-- Quem já reservou dentro da janela não é avisado. Isso é conferido na leitura: nenhum gatilho novo no caminho da reserva.
-- Rollback: docs/deploy/rollback/20261124003417-desfaz-fila-de-espera-continua.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- quem ficou preso em "oferecida" volta a aguardar (offered_at guarda que já foi avisado)
UPDATE public.barber_waiting_list
   SET status = 'waiting', offered_at = coalesce(offered_at, updated_at)
 WHERE status = 'offered';

-- Quem já conseguiu o que esperava: reservou, depois de entrar na lista e dentro da janela, o serviço e o profissional
-- pedidos (vazio = qualquer um). Regra única: a tela mostra "Reservou" e a oferta pula. Com a sessão e a RLS de quem lê.
CREATE FUNCTION public.brizu_fila_quem_reservou(_shop_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
  SELECT w.id
    FROM public.barber_waiting_list AS w
   WHERE w.shop_id = _shop_id AND w.status = 'waiting'
     AND EXISTS (
       SELECT 1 FROM public.appointments AS r
        WHERE r.client_id = w.client_id AND r.shop_id = w.shop_id AND r.status NOT IN ('canceled', 'no_show')
          AND r.created_at > w.created_at AND r.starts_at >= w.window_start AND r.starts_at < w.window_end
          AND (w.service_id IS NULL OR r.service_id = w.service_id)
          AND (w.professional_id IS NULL OR r.professional_id = w.professional_id))
$$;
COMMENT ON FUNCTION public.brizu_fila_quem_reservou(uuid) IS
  'Quem está na lista de espera e já reservou o que pediu, dentro da janela.';
REVOKE ALL ON FUNCTION public.brizu_fila_quem_reservou(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_fila_quem_reservou(uuid) TO authenticated;

CREATE FUNCTION public.brizu_ofertas_da_vaga(_shop_id uuid, _appointment_id uuid)
RETURNS TABLE(espera_id uuid, cliente uuid, nome text, telefone text, servico text, inicio timestamptz, fuso text, slug text, reserva_online boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  _vaga record;
BEGIN
  SELECT a.professional_id, a.client_id, a.starts_at, a.ends_at, s.timezone, s.slug AS endereco
    INTO _vaga
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
   WHERE a.id = _appointment_id AND a.shop_id = _shop_id
     AND a.status = 'canceled' AND a.starts_at > now();
  -- com o plano vencido ninguém reserva: não se oferece
  IF NOT FOUND OR private.brizu_loja_aceita_escrita(_shop_id) IS NOT TRUE THEN
    RETURN;
  END IF;
  -- uma vaga por vez em cada estabelecimento: duas ao mesmo tempo não avisam a mesma pessoa
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_ofertas_da_vaga:' || _shop_id::text, 0));
  -- a vaga já foi ocupada, segurada ou bloqueada de novo
  IF EXISTS (
       SELECT 1 FROM public.appointments AS o
        WHERE o.professional_id = _vaga.professional_id AND o.status NOT IN ('canceled', 'no_show')
          AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_vaga.starts_at, _vaga.ends_at, '[)'))
     OR EXISTS (
       SELECT 1 FROM public.appointment_holds AS h
        WHERE h.professional_id = _vaga.professional_id AND h.expires_at > clock_timestamp()
          AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_vaga.starts_at, _vaga.ends_at, '[)'))
     OR EXISTS (
       SELECT 1 FROM public.barber_schedule_blocks AS b
        WHERE b.shop_id = _shop_id AND (b.professional_id IS NULL OR b.professional_id = _vaga.professional_id)
          AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_vaga.starts_at, _vaga.ends_at, '[)')) THEN
    RETURN;
  END IF;

  -- a fila repetiu (o processo caiu no meio dos envios): devolve as mesmas pessoas em vez de escolher outras. A chave
  -- durável do envio (pessoa na lista + vaga) impede a mensagem dobrada.
  IF NOT EXISTS (
       SELECT 1 FROM public.barber_waiting_list AS m
        WHERE m.shop_id = _shop_id AND m.offered_appointment_id = _appointment_id
          AND m.offered_at >= now() - interval '1 hour') THEN
    WITH candidatos AS (
      -- uma linha por pessoa: ela pode estar na lista mais de uma vez
      SELECT DISTINCT ON (w.client_id) w.id, w.offered_at, w.created_at
        FROM public.barber_waiting_list AS w
        JOIN public.clients AS c ON c.id = w.client_id
        LEFT JOIN public.services AS sv ON sv.id = w.service_id
       CROSS JOIN LATERAL (
         SELECT _vaga.starts_at + coalesce(make_interval(mins => sv.duration_minutes), _vaga.ends_at - _vaga.starts_at) AS fim
       ) AS cabe
       WHERE w.shop_id = _shop_id AND w.status = 'waiting'
         -- quem acabou de desmarcar não é chamado para a própria vaga
         AND w.client_id IS DISTINCT FROM _vaga.client_id
         AND nullif(btrim(c.phone), '') IS NOT NULL
         -- ficha arquivada não é chamada
         AND c.archived_at IS NULL
         -- nem número bloqueado pela gerência (3436): escolhido, ele gastaria a vez de quem pode reservar
         AND NOT private.brizu_numero_bloqueado(_shop_id, private.brizu_cadastro_fone_nacional(c.phone), c.id)
         AND cabe.fim <= _vaga.ends_at
         AND w.window_start <= _vaga.starts_at AND w.window_end >= cabe.fim
         AND (w.professional_id IS NULL OR w.professional_id = _vaga.professional_id)
         AND (w.service_id IS NULL OR (sv.active AND EXISTS (
               SELECT 1 FROM public.professional_services AS ps
                WHERE ps.service_id = w.service_id AND ps.professional_id = _vaga.professional_id)))
         AND NOT EXISTS (
               SELECT 1 FROM public.barber_waiting_list AS j
                WHERE j.shop_id = _shop_id AND j.client_id = w.client_id
                  AND (j.offered_appointment_id = _appointment_id OR j.offered_at >= now() - interval '1 hour'))
         AND w.id NOT IN (SELECT public.brizu_fila_quem_reservou(_shop_id))
         -- já tem outro horário marcado nesse mesmo momento
         AND NOT EXISTS (
               SELECT 1 FROM public.appointments AS r
                WHERE r.client_id = w.client_id AND r.shop_id = _shop_id AND r.status NOT IN ('canceled', 'no_show')
                  AND tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(_vaga.starts_at, cabe.fim, '[)'))
       ORDER BY w.client_id, w.offered_at DESC NULLS LAST, w.created_at, w.id
    ), escolhidos AS (
      SELECT k.id FROM candidatos AS k
       ORDER BY k.offered_at NULLS FIRST, k.created_at, k.id
       LIMIT 5
    )
    UPDATE public.barber_waiting_list AS w
       SET offered_at = now(), offered_appointment_id = _appointment_id
      FROM escolhidos AS e
     WHERE w.id = e.id AND w.status = 'waiting';
  END IF;

  RETURN QUERY
  SELECT m.id, c.id, c.name, c.phone, sv.name, _vaga.starts_at, _vaga.timezone, _vaga.endereco,
         private.shop_is_bookable(_shop_id)
    FROM public.barber_waiting_list AS m
    JOIN public.clients AS c ON c.id = m.client_id
    LEFT JOIN public.services AS sv ON sv.id = m.service_id
   WHERE m.shop_id = _shop_id AND m.status = 'waiting' AND m.offered_appointment_id = _appointment_id
     AND m.offered_at >= now() - interval '1 hour'
     -- conferido na hora do envio: a ficha pode ter sido arquivada depois de escolhida
     AND c.archived_at IS NULL;
END;
$$;
COMMENT ON FUNCTION public.brizu_ofertas_da_vaga(uuid, uuid) IS
  'Quem avisar da vaga que um cancelamento abriu, já marcado como avisado. Só o servidor (lista-espera.server.ts).';
REVOKE ALL ON FUNCTION public.brizu_ofertas_da_vaga(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ofertas_da_vaga(uuid, uuid) TO service_role;

-- entrar e mudar pedem plano em dia; sair é livre também com o plano vencido (não com o estabelecimento suspenso)
DROP POLICY "staff write waiting" ON public.barber_waiting_list;
CREATE POLICY "equipe poe na lista de espera" ON public.barber_waiting_list
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "equipe muda a lista de espera" ON public.barber_waiting_list
  FOR UPDATE TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "equipe tira da lista de espera" ON public.barber_waiting_list
  FOR DELETE TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()) AND private.brizu_pode_encerrar(shop_id));

COMMIT;

NOTIFY pgrst, 'reload schema';
