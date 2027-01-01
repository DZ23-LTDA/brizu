-- Relatório da 003147 (só leitura): reservas da Sofia que debitaram uma sessão de pacote e ficaram sem a
-- ligação atendimento -> pacote (o evento 'pacote'). Rode ANTES da migração e guarde a saída: é o que a
-- dona da loja precisa para decidir as já canceladas, cuja sessão não voltou ao pacote.
-- Só identificadores e datas: nenhum nome, telefone ou e-mail.
-- Situação de cada uma:
--   'sera_ligada'           a migração liga ao pacote_debitado (gravado na mesma transação da reserva, com o mesmo
--                           saldo; não cancelada): o cancelamento futuro devolve;
--   'cancelada_sem_volta'   cancelada antes da correção: a sessão NÃO voltou. Decisão da dona (devolver ou não);
--   'sem_prova_do_pacote'   o pacote foi mexido depois da reserva e a prova se perdeu: a migração não adivinha;
--                           conferir à mão (pacotes_possiveis é só uma pista, pode não ter o debitado);
--   'atendimento_apagado'   o atendimento não existe mais: a sessão NÃO voltou. Decisão da dona. O marcador não
--                           guarda o cliente, então o pacote_debitado sai vazio: sem o cliente não há prova.
BEGIN TRANSACTION READ ONLY;

WITH candidatas AS (
  SELECT s.appointment_id, s.created_at AS reservada_em, s.shop_id, a.client_id, a.status::text AS status,
         s.starts_at, a.id IS NULL AS apagado,
         (SELECT array_agg(cp.id ORDER BY cp.id)
            FROM public.client_packages cp
           WHERE cp.shop_id = s.shop_id
             AND cp.client_id = a.client_id
             AND cp.updated_at = s.created_at
             AND cp.total_sessions - cp.sessions_used = s.sessoes_restantes
         ) AS provados,
         (SELECT array_agg(cp.id ORDER BY cp.id)
            FROM public.client_packages cp
            JOIN public.service_packages sp ON sp.id = cp.package_id
           WHERE cp.shop_id = a.shop_id
             AND sp.shop_id = a.shop_id
             AND cp.client_id = a.client_id
             AND cp.created_at <= s.created_at
             AND (cp.expires_at IS NULL OR cp.expires_at >= s.created_at)
             AND cp.sessions_used > 0
             AND (coalesce(cardinality(sp.service_ids), 0) = 0 OR a.service_id = ANY (sp.service_ids))
         ) AS pacotes_possiveis
    FROM public.sofia_reserva_da_mensagem s
    LEFT JOIN public.appointments a ON a.id = s.appointment_id AND a.shop_id = s.shop_id
   WHERE s.pacote_consumido
     AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history h
                      WHERE h.appointment_id = s.appointment_id AND h.evento = 'pacote')
)
SELECT CASE
         WHEN apagado THEN 'atendimento_apagado'
         WHEN status = 'canceled' THEN 'cancelada_sem_volta'
         WHEN coalesce(cardinality(provados), 0) = 1 THEN 'sera_ligada'
         ELSE 'sem_prova_do_pacote'
       END AS situacao,
       shop_id, appointment_id, client_id, status, starts_at, reservada_em,
       CASE WHEN cardinality(provados) = 1 THEN provados[1] END AS pacote_debitado, pacotes_possiveis
  FROM candidatas
 ORDER BY situacao, shop_id, reservada_em;

ROLLBACK;
