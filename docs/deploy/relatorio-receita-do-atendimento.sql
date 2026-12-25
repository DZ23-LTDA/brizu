-- Relatório do passado, antes e depois da 20261124003148: SOMENTE LEITURA (transação READ ONLY).
-- Mostra o que a migração NÃO corrige, para a dona da loja decidir. Nada aqui muda o livro.
-- Não mostra nome nem telefone: só ids, dias e valores. Rodar:
--   psql "$URL_DO_BANCO" -v ON_ERROR_STOP=1 -f docs/deploy/relatorio-receita-do-atendimento.sql
--
-- A) SUSPEITA de receita em dobro. Até a 003148 nada ligava a comanda ao atendimento, e a comanda nem
--    guardava o cliente: não dá para PROVAR o par, só apontar o provável. O critério é o mesmo serviço, na
--    mesma loja, com a comanda fechada no mesmo dia (da loja) do atendimento concluído. Cada comanda entra
--    uma vez, com o atendimento de horário mais próximo do fechamento; dois clientes diferentes com o mesmo
--    serviço no mesmo dia aparecem aqui sem ser erro.
-- B) Dia trocado: lançamento que caiu no dia seguinte porque o banco usa UTC (das 21h em diante, em
--    Brasília). Aqui a conta é exata para a conclusão (o dia certo é o do atendimento). Para o lançamento
--    sem vínculo, vale quando o dia gravado é o da criação em UTC e difere do dia da criação na loja.
--    mes_trocado = o valor foi para o mês seguinte, o que muda um relatório mensal já entregue.
--
-- Recomendação: (A) a dona confere cada par e decide; (B) corrigir só com o OK da dona, porque muda o total
-- de dias (e às vezes de meses) já vistos. Os dois ajustes, se pedidos, são roteiro próprio, com cópia do
-- valor anterior.
BEGIN TRANSACTION READ ONLY;

\echo 'A) suspeita de receita em dobro, total por loja (até 1 comanda por linha da lista abaixo)'
WITH suspeitas AS (
  SELECT DISTINCT ON (c.id)
         c.shop_id, c.id AS comanda_id, a.id AS appointment_id,
         (c.closed_at AT TIME ZONE s.timezone)::date AS dia,
         fa.amount_cents AS conclusao_cents, fc.amount_cents AS comanda_cents
    FROM public.comandas AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    JOIN public.finance_entries AS fc ON fc.comanda_id = c.id AND fc.kind = 'income'
    JOIN public.comanda_items AS i ON i.comanda_id = c.id AND i.kind = 'service'
    JOIN public.appointments AS a ON a.shop_id = c.shop_id AND a.service_id = i.service_id AND a.status = 'completed'
         AND (a.starts_at AT TIME ZONE s.timezone)::date = (c.closed_at AT TIME ZONE s.timezone)::date
    JOIN public.finance_entries AS fa ON fa.appointment_id = a.id AND fa.kind = 'income' AND fa.comanda_id IS NULL
   WHERE c.status = 'closed' AND c.appointment_id IS NULL
   ORDER BY c.id, abs(extract(epoch FROM c.closed_at - a.starts_at)), a.id
)
SELECT shop_id, count(*) AS comandas, sum(least(conclusao_cents, comanda_cents)) AS em_dobro_cents
  FROM suspeitas GROUP BY shop_id ORDER BY 3 DESC;

\echo 'A) suspeita de receita em dobro, a lista'
WITH suspeitas AS (
  SELECT DISTINCT ON (c.id)
         c.shop_id, c.id AS comanda_id, a.id AS appointment_id,
         (c.closed_at AT TIME ZONE s.timezone)::date AS dia,
         fa.amount_cents AS conclusao_cents, fc.amount_cents AS comanda_cents
    FROM public.comandas AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    JOIN public.finance_entries AS fc ON fc.comanda_id = c.id AND fc.kind = 'income'
    JOIN public.comanda_items AS i ON i.comanda_id = c.id AND i.kind = 'service'
    JOIN public.appointments AS a ON a.shop_id = c.shop_id AND a.service_id = i.service_id AND a.status = 'completed'
         AND (a.starts_at AT TIME ZONE s.timezone)::date = (c.closed_at AT TIME ZONE s.timezone)::date
    JOIN public.finance_entries AS fa ON fa.appointment_id = a.id AND fa.kind = 'income' AND fa.comanda_id IS NULL
   WHERE c.status = 'closed' AND c.appointment_id IS NULL
   ORDER BY c.id, abs(extract(epoch FROM c.closed_at - a.starts_at)), a.id
)
SELECT * FROM suspeitas ORDER BY shop_id, dia, comanda_id;

\echo 'B) lançamentos no dia trocado, por loja e origem'
WITH datas AS (
  SELECT f.shop_id, f.amount_cents, f.entry_date AS gravado,
         CASE WHEN f.appointment_id IS NOT NULL THEN 'conclusao' ELSE 'sem_vinculo' END AS origem,
         (coalesce(a.starts_at, f.created_at) AT TIME ZONE s.timezone)::date AS certo,
         (coalesce(a.starts_at, f.created_at) AT TIME ZONE 'UTC')::date AS em_utc
    FROM public.finance_entries AS f
    JOIN public.shops AS s ON s.id = f.shop_id
    LEFT JOIN public.appointments AS a ON a.id = f.appointment_id
   WHERE f.comanda_id IS NULL AND f.external_ref IS NULL
)
SELECT shop_id, origem, count(*) AS lancamentos, sum(amount_cents) AS valor_cents,
       count(*) FILTER (WHERE date_trunc('month', gravado) <> date_trunc('month', certo)) AS mes_trocado,
       min(certo) AS desde, max(certo) AS ate
  FROM datas
 WHERE gravado = em_utc AND em_utc <> certo
 GROUP BY shop_id, origem ORDER BY shop_id, origem;

ROLLBACK;
