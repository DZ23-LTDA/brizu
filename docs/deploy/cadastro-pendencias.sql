-- Relatório do operador: contas cuja ligação conta-cliente parou e pede
-- reconciliação (migrações 20261124002020, 20261124002130 e 20261124002150).
-- SÓ LEITURA. Rodar como postgres no projeto (SQL Editor do Supabase ou psql).
-- O e-mail e o telefone saem mascarados; o id da conta serve para abrir o caso.
--
-- O que fazer com cada marca:
--   * "senha mudou depois da falha do desarme": o desarme falhou e, antes do
--     reprocesso, a senha da conta mudou (pode ter sido o titular, com a sessão
--     da confirmação, ou quem conhecia a senha antiga). A rotina não liga.
--     No TELEFONE, a próxima entrada por código prova o número de novo: a
--     conta é desarmada (a senha é apagada, as outras sessões caem, o app
--     mostra o aviso para criar outra) e a ligação segue (20261124002150). No
--     e-mail não há esse caminho: confirmar com a pessoa pelo canal (valor
--     mascarado abaixo). Não apagar a senha à mão.
--   * "desarme falhou": a rotina brizu-religar-cadastros tenta de novo a cada
--     rodada. Se a linha não sai, conferir o passo 6 do pré-voo (privilégios do
--     postgres no schema auth).
--   * "conta com senha" / "sem prova gravada": conta sem prova de envio do
--     valor atual. No telefone, a próxima entrada por código libera
--     (20261124002150). No e-mail, ainda não há caminho automático.
--   * "troca de e-mail" / "troca de telefone sem código": esperado; não liga
--     sozinho (decisão da 20261124002020).

-- 1) Resumo por marca
select p.canal,
       coalesce(p.marca, '(sem marca: na fila da rotina)') as marca,
       count(*) as contas,
       min(p.atualizado_em) as mais_antiga,
       max(p.atualizado_em) as mais_recente
  from private.brizu_cadastro_ligacao_pendente as p
 group by p.canal, p.marca
 order by p.canal, contas desc;

-- 2) Para reconciliar: uma linha por conta, com o valor mascarado,
--    fichas_mesmo_valor = fichas sem conta com esse valor (contagem BRUTA: a
--    ligação ainda recusa a loja com duas ou mais fichas iguais, a ficha cujo
--    canal confirmado é de outra conta e a loja onde a conta já tem ficha) e
--    lojas_ambiguas = lojas com duas ou mais dessas fichas (nessas, nada liga
--    até a loja juntar o cadastro duplicado)
select p.user_id,
       p.canal,
       p.marca,
       p.desarme_falhou_em,
       p.atualizado_em,
       case p.canal
         when 'phone' then '****' || right(coalesce(p.valor, private.brizu_cadastro_fone_nacional(u.phone), ''), 4)
         else left(coalesce(p.valor, lower(u.email), ''), 2) || '***@'
              || split_part(coalesce(p.valor, lower(u.email), ''), '@', 2)
       end as valor_mascarado,
       f.fichas_mesmo_valor,
       f.lojas_ambiguas
  from private.brizu_cadastro_ligacao_pendente as p
  join auth.users as u on u.id = p.user_id
  cross join lateral (
    select count(*) as fichas_mesmo_valor,
           count(distinct q.shop_id) filter (where q.na_loja > 1) as lojas_ambiguas
      from (select c.shop_id, count(*) over (partition by c.shop_id) as na_loja
              from public.clients as c
             where c.auth_user_id is null
               and ((p.canal = 'phone'
                     and private.brizu_cadastro_fone_nacional(c.phone)
                         = coalesce(p.valor, private.brizu_cadastro_fone_nacional(u.phone)))
                 or (p.canal = 'email'
                     and lower(btrim(c.email)) = coalesce(p.valor, lower(btrim(u.email)))))) as q
  ) as f
 where p.marca in ('senha mudou depois da falha do desarme', 'desarme falhou', 'conta com senha', 'sem prova gravada')
 order by case p.marca when 'senha mudou depois da falha do desarme' then 0
                       when 'desarme falhou' then 1 else 2 end,
          p.atualizado_em;
