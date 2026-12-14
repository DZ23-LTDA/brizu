-- F27, fatia 5: "Clientes que sumiram" (lista da gerência).
--
-- Visita = dia, no fuso da loja, com atendimento concluído. Ciclo da pessoa,
-- com 3 ou mais visitas: (última − primeira) ÷ (visitas − 1), no mínimo 7
-- dias. Com 1 ou 2 visitas vale o padrão da loja: a mediana dos ciclos de quem
-- tem 3+, ou 45 dias quando a loja ainda não tem ninguém assim. Sumiu = dias
-- desde a última visita MAIOR que o ciclo.
--
-- Fora da lista: quem tem horário marcado de hoje em diante, ficha arquivada,
-- quem revogou o consentimento de marketing e quem pediu a exclusão da conta.
--
-- O pedido de exclusão precisa de marca própria: a exclusão imediata apaga a
-- conta e a chave vira NULL na ficha, sem sobrar como saber que aquela pessoa
-- pediu para sair. O gatilho anota a ficha no momento do pedido (a conta ainda
-- está ligada); cancelar o pedido tira a marca. Exclusões concluídas ANTES
-- desta migração não têm como ser reconstituídas. O banco não tem
-- anonimização de ficha.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS private.brizu_fichas_com_pedido_de_exclusao (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  -- apagar o registro do pedido não devolve a pessoa à lista: só o cancelamento
  pedido_id uuid REFERENCES public.account_deletion_requests(id) ON DELETE SET NULL
);
REVOKE ALL ON private.brizu_fichas_com_pedido_de_exclusao FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.brizu_marcar_fichas_do_pedido_de_exclusao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'cancelada' THEN
    -- outro pedido da mesma conta, ainda válido, fica com a marca
    UPDATE private.brizu_fichas_com_pedido_de_exclusao m
       SET pedido_id = (
         SELECT p.id FROM public.account_deletion_requests p
          WHERE p.user_id = NEW.user_id AND p.status <> 'cancelada'
          ORDER BY p.requested_at DESC, p.id
          LIMIT 1
       )
     WHERE m.pedido_id = NEW.id
       AND EXISTS (
         SELECT 1 FROM public.account_deletion_requests p
          WHERE p.user_id = NEW.user_id AND p.status <> 'cancelada'
       );
    DELETE FROM private.brizu_fichas_com_pedido_de_exclusao WHERE pedido_id = NEW.id;
  ELSE
    INSERT INTO private.brizu_fichas_com_pedido_de_exclusao (client_id, pedido_id)
    SELECT c.id, NEW.id
      FROM public.clients c
     WHERE c.auth_user_id = NEW.user_id OR c.user_id = NEW.user_id
    ON CONFLICT (client_id) DO UPDATE SET pedido_id = EXCLUDED.pedido_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_marcar_fichas_do_pedido_de_exclusao()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS account_deletion_requests_marca_fichas ON public.account_deletion_requests;
CREATE TRIGGER account_deletion_requests_marca_fichas
  AFTER INSERT OR UPDATE OF status ON public.account_deletion_requests
  FOR EACH ROW EXECUTE FUNCTION private.brizu_marcar_fichas_do_pedido_de_exclusao();

-- Ficha ligada à conta DEPOIS do pedido não passou pelo gatilho acima; quando
-- ela perde o vínculo (a exclusão apaga a conta), esta é a última chance de
-- saber de quem era.
CREATE OR REPLACE FUNCTION private.brizu_marcar_ficha_que_perdeu_a_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  INSERT INTO private.brizu_fichas_com_pedido_de_exclusao (client_id, pedido_id)
  SELECT NEW.id, p.id
    FROM public.account_deletion_requests p
   WHERE p.status <> 'cancelada' AND p.user_id IN (OLD.auth_user_id, OLD.user_id)
   ORDER BY p.requested_at DESC
   LIMIT 1
  ON CONFLICT (client_id) DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION private.brizu_marcar_ficha_que_perdeu_a_conta()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS clients_marca_pedido_de_exclusao ON public.clients;
CREATE TRIGGER clients_marca_pedido_de_exclusao
  AFTER UPDATE ON public.clients
  FOR EACH ROW
  WHEN (OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id
        OR OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION private.brizu_marcar_ficha_que_perdeu_a_conta();

-- pedidos já abertos (ou concluídos com a ficha ainda ligada)
INSERT INTO private.brizu_fichas_com_pedido_de_exclusao (client_id, pedido_id)
SELECT DISTINCT ON (c.id) c.id, p.id
  FROM public.account_deletion_requests p
  JOIN public.clients c ON c.auth_user_id = p.user_id OR c.user_id = p.user_id
 WHERE p.status <> 'cancelada'
 ORDER BY c.id, p.requested_at DESC
ON CONFLICT (client_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.brizu_clientes_que_sumiram(
  _shop_id uuid,
  _apos_ultima date DEFAULT NULL,
  _apos_id uuid DEFAULT NULL,
  _limite integer DEFAULT 30
)
RETURNS TABLE (
  client_id uuid,
  nome text,
  telefone text,
  visitas integer,
  ultima_visita date,
  dias_desde_ultima integer,
  dias_desde_primeira integer,
  ciclo_dias integer,
  ciclo_proprio boolean,
  ultimo_servico text,
  ultimo_profissional text,
  conversa_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  _fuso text;
  _hoje date;
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja vê esta lista' USING ERRCODE = '42501';
  END IF;
  -- cursor pela metade voltaria à primeira página e repetiria a lista
  IF (_apos_ultima IS NULL) <> (_apos_id IS NULL) THEN
    RAISE EXCEPTION 'cursor incompleto' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo') INTO _fuso
    FROM public.shops s WHERE s.id = _shop_id;
  _hoje := (now() AT TIME ZONE _fuso)::date;

  RETURN QUERY
  WITH dias AS (
    SELECT DISTINCT a.client_id AS ficha, (a.starts_at AT TIME ZONE _fuso)::date AS dia
      FROM public.appointments a
     WHERE a.shop_id = _shop_id AND a.status = 'completed' AND a.client_id IS NOT NULL
       AND a.starts_at <= now()
  ),
  resumo AS (
    SELECT d.ficha,
           count(*)::integer AS visitas,
           min(d.dia) AS primeira,
           max(d.dia) AS ultima,
           CASE WHEN count(*) >= 3
             THEN greatest(7, round((max(d.dia) - min(d.dia))::numeric / (count(*) - 1))::integer)
           END AS proprio
      FROM dias d
     GROUP BY d.ficha
  ),
  loja AS (
    SELECT coalesce(
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY r.proprio))::integer, 45
           ) AS padrao
      FROM resumo r
     WHERE r.proprio IS NOT NULL
  ),
  sumidos AS (
    SELECT r.ficha, r.visitas, r.primeira, r.ultima,
           coalesce(r.proprio, l.padrao) AS ciclo,
           r.proprio IS NOT NULL AS proprio,
           c.name AS nome, c.phone AS telefone
      FROM resumo r
     CROSS JOIN loja l
      JOIN public.clients c
        ON c.id = r.ficha AND c.shop_id = _shop_id AND c.archived_at IS NULL
     WHERE _hoje - r.ultima > coalesce(r.proprio, l.padrao)
       AND (_apos_ultima IS NULL
            OR r.ultima < _apos_ultima
            OR (r.ultima = _apos_ultima AND r.ficha > _apos_id))
       AND NOT EXISTS (
         SELECT 1 FROM public.appointments f
          WHERE f.client_id = r.ficha AND f.shop_id = _shop_id
            AND f.status IN ('pending', 'confirmed')
            AND f.starts_at >= (_hoje::timestamp AT TIME ZONE _fuso)
       )
       AND NOT EXISTS (
         SELECT 1 FROM private.brizu_fichas_com_pedido_de_exclusao x
          WHERE x.client_id = r.ficha
       )
       -- ficha ligada à conta DEPOIS do pedido, ainda aberto
       AND NOT EXISTS (
         SELECT 1 FROM public.account_deletion_requests p
          WHERE p.status = 'pendente' AND p.user_id IN (c.auth_user_id, c.user_id)
       )
       -- o registro de marketing mais recente é o que vale
       AND coalesce((
         SELECT m.status <> 'revoked'
           FROM public.client_consents m
          WHERE m.shop_id = _shop_id AND m.client_id = r.ficha
            AND m.consent_type = 'marketing'
          ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
          LIMIT 1
       ), true)
     ORDER BY r.ultima DESC, r.ficha
     LIMIT least(greatest(coalesce(_limite, 30), 1), 100)
  )
  SELECT s.ficha,
         s.nome,
         s.telefone,
         s.visitas,
         s.ultima,
         _hoje - s.ultima,
         _hoje - s.primeira,
         s.ciclo,
         s.proprio,
         u.servico,
         u.profissional,
         w.id
    FROM sumidos s
    LEFT JOIN LATERAL (
      SELECT sv.name AS servico, pr.name AS profissional
        FROM public.appointments a
        LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = _shop_id
        LEFT JOIN public.professionals pr ON pr.id = a.professional_id AND pr.shop_id = _shop_id
       WHERE a.shop_id = _shop_id AND a.client_id = s.ficha AND a.status = 'completed'
         AND a.starts_at <= now()
       ORDER BY a.starts_at DESC, a.id
       LIMIT 1
    ) u ON true
    LEFT JOIN LATERAL (
      SELECT k.id
        FROM public.whatsapp_conversations k
       -- pelo telefone, só conversa sem ficha: a de outra ficha é de outra pessoa
       WHERE k.shop_id = _shop_id AND (k.client_id = s.ficha
             OR (k.client_id IS NULL AND k.phone = s.telefone))
       ORDER BY (k.client_id = s.ficha) DESC NULLS LAST, k.last_message_at DESC NULLS LAST, k.id
       LIMIT 1
    ) w ON true
   ORDER BY s.ultima DESC, s.ficha;
END $$;

REVOKE ALL ON FUNCTION public.brizu_clientes_que_sumiram(uuid, date, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_clientes_que_sumiram(uuid, date, uuid, integer)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.brizu_clientes_que_sumiram(uuid, date, uuid, integer) IS
  'Clientes que passaram do ciclo de volta (F27-5). Só a gerência da loja. Paginação por (ultima_visita, client_id).';

-- "Não chamar mais": o contato de retorno é manual, sobre legítimo interesse,
-- e tem de ter saída fácil. Grava a revogação do consentimento de marketing
-- (a mesma que as campanhas leem), com quem fez (actor_user_id) e quando.
-- Função, e não INSERT direto pela API, para o autor e a data não virem do
-- navegador e para valer mesmo com a escrita da loja suspensa pelo plano.
CREATE OR REPLACE FUNCTION public.brizu_nao_chamar_mais(_shop_id uuid, _client_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja registra este pedido' USING ERRCODE = '42501';
  END IF;

  -- a trava na ficha serializa dois cliques: um registro só
  PERFORM 1 FROM public.clients c
    WHERE c.id = _client_id AND c.shop_id = _shop_id
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cliente não é desta loja' USING ERRCODE = '42501';
  END IF;

  IF (SELECT m.status FROM public.client_consents m
       WHERE m.shop_id = _shop_id AND m.client_id = _client_id
         AND m.consent_type = 'marketing'
       ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
       LIMIT 1) = 'revoked' THEN
    RETURN;
  END IF;

  INSERT INTO public.client_consents
    (shop_id, client_id, consent_type, document_reference, document_version,
     status, revoked_at, actor_user_id, notes)
  VALUES
    (_shop_id, _client_id, 'marketing', 'pedido-para-nao-ser-chamado', '1',
     'revoked', now(), auth.uid(), 'Marcado em Clientes que sumiram: não chamar mais.');
END $$;

REVOKE ALL ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) TO authenticated, service_role;

COMMIT;
