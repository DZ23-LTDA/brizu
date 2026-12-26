-- Relatório da 003157 (só leitura): pacotes vendidos com valor em que falta, ou pode faltar, a receita
-- no livro. Rode ANTES da migração e guarde a saída: é o que a dona da loja precisa para decidir se
-- lança à mão as receitas que faltaram. A migração não lança nada retroativo.
-- Antes da 003157 a receita da venda não tinha ligação com o pacote: ela é procurada pela descrição que
-- o app gravava ("Venda de pacote: <nome>"), mesmo valor, na loja, de um dia antes da venda até 2 dias
-- depois (um dia antes também: o app antigo usava o relógio do servidor). Situações:
--   'sem_receita'          nenhuma receita de pacote com esse valor perto da venda;
--   'conferir_outro_nome'  há receita de pacote com esse valor, mas com outro nome (o pacote pode ter
--                          sido renomeado): conferir antes de lançar, para não dobrar a receita;
--   'conferir_repetidas'   há vendas iguais (mesmo pacote e valor) em dias próximos e receitas a menos
--                          nesse período: compare vendas_iguais com receitas_iguais.
-- Só identificadores, valores e datas: nenhum nome, telefone ou e-mail de cliente.
BEGIN TRANSACTION READ ONLY;

WITH vendas AS (
  SELECT cp.shop_id, cp.id AS client_package_id, cp.client_id, cp.package_id, cp.price_paid_cents,
         cp.purchased_at, cp.status, 'Venda de pacote: ' || sp.name AS descricao,
         (cp.purchased_at AT TIME ZONE coalesce(s.timezone, 'America/Sao_Paulo'))::date AS dia_da_venda
    FROM public.client_packages AS cp
    JOIN public.shops AS s ON s.id = cp.shop_id
    JOIN public.service_packages AS sp ON sp.id = cp.package_id
   WHERE cp.price_paid_cents > 0
),
receitas AS (
  SELECT fe.shop_id, fe.amount_cents, fe.description, fe.entry_date
    FROM public.finance_entries AS fe
   WHERE fe.kind = 'income' AND fe.description LIKE 'Venda de pacote: %'
),
casadas AS (
  SELECT v.*,
         EXISTS (SELECT 1 FROM receitas AS r
                  WHERE r.shop_id = v.shop_id AND r.amount_cents = v.price_paid_cents
                    AND r.description = v.descricao
                    AND r.entry_date BETWEEN v.dia_da_venda - 1 AND v.dia_da_venda + 2) AS com_receita,
         EXISTS (SELECT 1 FROM receitas AS r
                  WHERE r.shop_id = v.shop_id AND r.amount_cents = v.price_paid_cents
                    AND r.description <> v.descricao
                    AND r.entry_date BETWEEN v.dia_da_venda - 1 AND v.dia_da_venda + 2) AS outro_nome,
         -- mais de 3 dias desde a venda igual anterior: as janelas não se tocam, é outro período
         (v.dia_da_venda - lag(v.dia_da_venda) OVER iguais > 3) IS TRUE AS abre_periodo
    FROM vendas AS v
  WINDOW iguais AS (PARTITION BY v.shop_id, v.descricao, v.price_paid_cents
                    ORDER BY v.dia_da_venda, v.client_package_id)
),
periodos AS (
  SELECT c.*,
         count(*) FILTER (WHERE c.abre_periodo)
           OVER (PARTITION BY c.shop_id, c.descricao, c.price_paid_cents
                 ORDER BY c.dia_da_venda, c.client_package_id) AS periodo
    FROM casadas AS c
),
limites AS (
  -- só as vendas que acharam receita disputam as receitas do período
  SELECT p.*,
         count(*) FILTER (WHERE p.com_receita) OVER grupo AS vendas_iguais,
         min(p.dia_da_venda) OVER grupo AS de,
         max(p.dia_da_venda) OVER grupo AS ate
    FROM periodos AS p
  WINDOW grupo AS (PARTITION BY p.shop_id, p.descricao, p.price_paid_cents, p.periodo)
),
contadas AS (
  SELECT l.*,
         (SELECT count(*) FROM receitas AS r
           WHERE r.shop_id = l.shop_id AND r.amount_cents = l.price_paid_cents
             AND r.description = l.descricao
             AND r.entry_date BETWEEN l.de - 1 AND l.ate + 2) AS receitas_iguais
    FROM limites AS l
)
SELECT CASE WHEN com_receita THEN 'conferir_repetidas'
            WHEN outro_nome THEN 'conferir_outro_nome'
            ELSE 'sem_receita' END AS situacao,
       shop_id, client_package_id, client_id, package_id, price_paid_cents, purchased_at, dia_da_venda,
       status, vendas_iguais, receitas_iguais
  FROM contadas
 WHERE NOT com_receita OR vendas_iguais > receitas_iguais
 ORDER BY shop_id, purchased_at;

ROLLBACK;
