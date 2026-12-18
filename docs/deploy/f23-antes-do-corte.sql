-- Conferências antes do corte (F23, roteiro 1.19). SÓ LEITURA: transação READ
-- ONLY que termina em ROLLBACK. Rodar como postgres em PRODUÇÃO, antes da
-- janela (o banco ainda não migrado), com psql -v ON_ERROR_STOP=1 -f ou no SQL
-- Editor. Nenhum telefone nem e-mail sai daqui.
--
-- D5) as quatro funções que a migração 20261124002390 tira (ligavam ficha à
-- conta sem prova). Não usa nenhum objeto das migrações novas.
-- O que cada coluna diz:
--   existe           -> true nas quatro antes do corte. false numa delas: a
--                       assinatura não bate (alguém mudou a função à mão) ou
--                       ela já saiu; parar e conferir antes de seguir;
--   linguagem        -> plpgsql nas quatro (schema inicial);
--   track_functions  -> o banco conta chamadas de função plpgsql só com 'pl'
--                       ou 'all' (funções sql só com 'all', e às vezes nem
--                       assim, quando o planejador as embute);
--   contagem_desde   -> desde quando as estatísticas contam (stats_reset do
--                       banco); nulo = desde que o servidor subiu;
--   chamadas         -> o número de chamadas desde contagem_desde, ou 'não
--                       verificável' quando o banco não conta essa função.
-- Esperado: chamadas = 0 nas quatro E contagem_desde há mais de 30 dias. Com
-- 'não verificável' ou contagem recente, o número não prova nada: vale só o
-- log da API e a pergunta às integrações (roteiro 1.19). Chamada acima de 0:
-- alguém ainda usa; combinar a troca antes do corte.
BEGIN READ ONLY;

select f.assinatura,
       p.oid is not null as existe,
       l.lanname as linguagem,
       current_setting('track_functions') as track_functions,
       (select d.stats_reset from pg_stat_database as d
         where d.datname = current_database()) as contagem_desde,
       case
         when p.oid is null then '-'
         when current_setting('track_functions') = 'all'
           or (current_setting('track_functions') = 'pl' and l.lanname <> 'sql'
               and l.lanname <> 'internal' and l.lanname <> 'c')
           then coalesce((select s.calls::text from pg_stat_user_functions as s
                           where s.funcid = p.oid), '0')
         else 'não verificável'
       end as chamadas
  from (values ('public.upsert_public_booking_client(uuid,text,text,text)'),
               ('public.link_current_auth_user_clients()'),
               ('public.link_my_client_records()'),
               ('public.link_clients_to_auth_user(uuid,text,text)')) as f(assinatura)
  left join pg_proc as p on p.oid = to_regprocedure(f.assinatura)
  left join pg_language as l on l.oid = p.prolang;

-- R43) os ids das fichas que a 20261124002440 vai DESLIGAR da conta (o mesmo
--      critério do passo 10 do pré-voo e da private.brizu_r43_desligar_fichas;
--      mesma premissa do passo 10: a prova do canal já existe em produção).
--      Ids de ficha, conta e loja: dado pessoal pseudonimizado; guardar a
--      saída só no canal interno do deploy. A migração também guarda esses
--      ids em private.brizu_r43_fichas_desligadas, e o rollback não religa:
--      religar uma ficha é à mão, pela dona, depois de conferir com a pessoa.
--      Esperado: o mesmo número de fichas_a_desligar do passo 10.
with contas as (
  select u.id, p.valor as provado
    from auth.users as u
    join private.brizu_cadastro_prova_canal as p on p.user_id = u.id and p.canal = 'phone'
   where regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
     and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55'
     and p.valor = private.brizu_cadastro_fone_nacional(u.phone)
)
select c.id as client_id, c.auth_user_id as user_id, c.shop_id
  from public.clients as c
  join contas as k on k.id = c.auth_user_id
 where private.brizu_cadastro_fone_nacional(c.phone) = k.provado
   and nullif(btrim(c.email), '') is null
 order by c.shop_id, c.id;

ROLLBACK;
