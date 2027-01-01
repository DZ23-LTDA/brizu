\set ON_ERROR_STOP on
-- Rodar SÓ no banco local: psql -v prova_local=1 -f scripts/provas/prova-chave-whatsapp.sql
\if :{?prova_local}
\else
\set prova_local 0
\endif
\if :prova_local
\else
\echo 'recusado: rode com -v prova_local=1 (só no banco local)'
\quit
\endif
-- Prova, na RPC real book_appointment_whatsapp (a que o fluxo do WhatsApp chama), a regra da chave de idempotência
-- usada pelo "qualquer profissional" do WhatsApp. Tudo numa transação desfeita.
-- guarda de ambiente: só o banco LOCAL tem app.ambiente = 'local' (marcado uma
-- vez com: alter database postgres set app.ambiente = 'local'; como supabase_admin).
-- Produção não tem a marca: a prova recusa antes de tocar em qualquer dado.
-- A marca é lida do catálogo do banco; SET/PGOPTIONS na sessão não a forjam.
do $guarda$
begin
  -- lida do catálogo (origem ALTER DATABASE), não de current_setting: SET ou
  -- PGOPTIONS na sessão não criam a marca
  if not exists (
    select 1
      from pg_catalog.pg_db_role_setting s
      join pg_catalog.pg_database d on d.oid = s.setdatabase
     where d.datname = current_database()
       and s.setrole = 0
       and 'app.ambiente=local' = any (s.setconfig)
  ) then
    raise exception 'prova recusada: banco sem a marca app.ambiente=local (ALTER DATABASE)';
  end if;
end
$guarda$;
begin;
create temp table ids as
select s.id as loja,
       (select p.id from professionals p where p.shop_id = s.id and p.name = 'Júlia') as julia,
       (select p.id from professionals p where p.shop_id = s.id and p.name = 'Ana Paula') as ana,
       (select sv.id from services sv where sv.shop_id = s.id and sv.name = 'Design de sobrancelha') as servico
  from shops s where s.slug = 'studio-bela-forma';

-- a prova não pode passar vazia: exige o seed (loja, profissionais e serviço)
do $$
begin
  if (select count(*) from ids where loja is not null and julia is not null and ana is not null and servico is not null) <> 1 then
    raise exception 'seed ausente: studio-bela-forma com Júlia, Ana Paula e Design de sobrancelha';
  end if;
end
$$;

create temp table res (passo text primary key, valor text);

-- dia útil futuro (de 2 a 9 dias à frente), 10:30 em Brasília: a prova não
-- depende da data de hoje nem de agendamento de seed
create temp table t as
select (x.d + time '10:30') at time zone 'America/Sao_Paulo' as ini,
       (x.d + time '11:15') at time zone 'America/Sao_Paulo' as fim
  from (select dd::date as d
          from generate_series(current_date + 2, current_date + 9, interval '1 day') dd
         where extract(isodow from dd) between 1 and 5
         order by dd limit 1) x;

-- 0) a própria prova ocupa a Júlia nesse horário (outra conversa e outra chave)
insert into res select '0_julia_ocupada', case when r.ok then 'ok' else r.error end from ids, t,
  lateral public.book_appointment_whatsapp(ids.loja, ids.julia, ids.servico, t.ini, t.fim,
    'Prova Ocupa', '61999990606', 'conv-prova-ocupa', null, null, 'prova-chave-k0', null, null) r;

-- 1) Júlia ocupada, chave K -> slot_taken
insert into res select '1_julia', coalesce(r.error, 'ok') from ids, t,
  lateral public.book_appointment_whatsapp(ids.loja, ids.julia, ids.servico, t.ini, t.fim,
    'Prova Chave', '61999990505', 'conv-prova', null, null, 'prova-chave-k', null, null) r;
-- 2) a falha NÃO gravou a chave
insert into res select '2_chave_apos_falha', count(*) from idempotency_keys where key = 'prova-chave-k';
-- 3) mesma chave com a Ana Paula -> reserva
insert into res select '3_ana', case when r.ok then 'ok' else r.error end from ids, t,
  lateral public.book_appointment_whatsapp(ids.loja, ids.ana, ids.servico, t.ini, t.fim,
    'Prova Chave', '61999990505', 'conv-prova', null, null, 'prova-chave-k', null, null) r;
-- 4) agora a chave está gravada
insert into res select '4_chave_apos_sucesso', count(*) from idempotency_keys where key = 'prova-chave-k';
-- 5) mesma chave com a Júlia (outro profissional) -> idempotency_key_reused, sem reservar
insert into res select '5_julia_de_novo', coalesce(r.error, 'ok') from ids, t,
  lateral public.book_appointment_whatsapp(ids.loja, ids.julia, ids.servico, t.ini, t.fim,
    'Prova Chave', '61999990505', 'conv-prova', null, null, 'prova-chave-k', null, null) r;
-- 6) mesma chave com a Ana (mesmo pedido) -> devolve a reserva gravada, sem criar outra
insert into res select '6_ana_de_novo', case when r.ok then 'ok' else r.error end from ids, t,
  lateral public.book_appointment_whatsapp(ids.loja, ids.ana, ids.servico, t.ini, t.fim,
    'Prova Chave', '61999990505', 'conv-prova', null, null, 'prova-chave-k', null, null) r;
insert into res select '7_reservas_criadas', count(*) from appointments a, ids, t
 where a.shop_id = ids.loja and a.starts_at = t.ini and a.professional_id = ids.ana;
-- asserções: o roteiro falha (exit != 0 com ON_ERROR_STOP) se a regra mudar
select passo || '=' || valor from res order by passo;
do $$
declare
  esperado jsonb := '{"0_julia_ocupada": "ok", "1_julia": "slot_taken", "2_chave_apos_falha": "0", "3_ana": "ok",
    "4_chave_apos_sucesso": "1", "5_julia_de_novo": "idempotency_key_reused",
    "6_ana_de_novo": "ok", "7_reservas_criadas": "1"}';
  k text;
begin
  for k in select jsonb_object_keys(esperado) loop
    if (select valor from res where passo = k) is distinct from esperado ->> k then
      raise exception 'prova falhou no passo %: esperado %, obtido %',
        k, esperado ->> k, (select valor from res where passo = k);
    end if;
  end loop;
end
$$;
rollback;
