-- Segundo lote da blindagem de contato (roteiro item 1.192, segue a 20261124003661).
--
-- 1) whatsapp_campaign_recipients.phone: a lista de alvos de uma campanha é, na prática, os telefones do cadastro.
--    A gestão lia a tabela inteira por GET /rest/v1/whatsapp_campaign_recipients?select=phone — porta de cópia em
--    massa. Ninguém no navegador precisa desse telefone (a tela de campanhas lê só a CONTAGEM de recipients; o envio
--    roda no servidor, service_role). Escondemos a coluna de authenticated/anon (revoga a tabela e devolve o SELECT
--    das outras colunas, como a 3661 fez em clients). O telefone da conversa (whatsapp_conversations.phone) FICA como
--    está, só para a equipe (20261124003360): é a identidade visível do thread do inbox, lida o tempo todo por várias
--    telas; o teto (anti-cópia-em-massa) brigaria com um inbox. A prova tests/sql/conversas-por-papel.sql registra
--    esse motivo e confere que o suporte e o profissional sem papel de recepção não leem a conversa.
--
-- 2) brizu_clientes_que_sumiram entra no MESMO volume do teto (20261124003661): devolve o telefone de muitas fichas à
--    gerência (lista de recuperação), paginada, até 100 por página — outra porta de leitura de contato em massa. Passa
--    a contar no registro por (pessoa, loja, dia) pela página pedida, e acima do teto de login exige login recente.
--
-- 3) Prova de governança tests/sql/contato-so-com-teto.sql: toda função concedida a authenticated/anon que devolve
--    telefone ou e-mail de mais de uma pessoa (no tipo de retorno ou num jsonb) passa pelo teto OU tem motivo escrito.
--    Função nova sem decisão reprova; motivo que sobrou também.
--
-- Rollback: docs/deploy/rollback/20261124003662-desfaz-contato-so-com-teto.sql.

BEGIN;

-- ------------------------------------------------------------------ 1) esconde o telefone dos alvos de campanha
REVOKE SELECT ON public.whatsapp_campaign_recipients FROM PUBLIC, anon, authenticated;
-- as outras colunas seguem para a equipe (a gestão lê status/contagem); só phone some. anon nunca teve;
-- service_role e postgres mantêm o acesso total (o disparo precisa do telefone).
GRANT SELECT (id, campaign_id, shop_id, client_id, status, sent_at, error, created_at, outbox_event_id, external_id)
  ON public.whatsapp_campaign_recipients TO authenticated;

COMMENT ON COLUMN public.whatsapp_campaign_recipients.phone IS
  'Telefone do alvo da campanha (cópia do cadastro no disparo). Escondido de authenticated/anon na 20261124003662: a lista de recipients é a lista de telefones do cadastro. Só o servidor (service_role) lê, para enviar.';

-- ------------------------------------------------------------------ 2) a lista de quem sumiu entra no teto
-- Corpo idêntico ao da 20261124002490, com duas mudanças: STABLE -> VOLATILE (o teto grava o registro de leitura) e
-- um PERFORM private.brizu_exige_contato logo após a checagem de gerência (conta a página pedida, limite superior
-- seguro; acima do teto de login, exige login recente). Nada mais muda na lista.
CREATE OR REPLACE FUNCTION public.brizu_clientes_que_sumiram(_shop_id uuid, _apos_ultima date DEFAULT NULL::date, _apos_id uuid DEFAULT NULL::uuid, _limite integer DEFAULT 30)
 RETURNS TABLE(client_id uuid, nome text, telefone text, visitas integer, ultima_visita date, dias_desde_ultima integer, dias_desde_primeira integer, ciclo_dias integer, ciclo_proprio boolean, ultimo_servico text, ultimo_profissional text, conversa_id uuid)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  _fuso text;
  _hoje date;
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja vê esta lista' USING ERRCODE = '42501';
  END IF;
  -- entra no mesmo volume diário da lista de clientes (20261124003661): conta a página pedida (limite ≤ 100).
  -- Não lê contato de graça; acima do teto de login, exige login recente.
  PERFORM private.brizu_exige_contato(_shop_id, least(greatest(coalesce(_limite, 30), 1), 100));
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
        ON c.id = r.ficha AND c.shop_id = _shop_id AND c.archived_at IS NULL AND NOT c.telefone_em_conciliacao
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
END $function$;

COMMIT;

NOTIFY pgrst, 'reload schema';
