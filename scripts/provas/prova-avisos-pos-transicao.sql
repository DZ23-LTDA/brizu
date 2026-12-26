-- Prova dos avisos pós-transição (migração 20261124001510), no Postgres local:
-- tudo numa transação desfeita. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-avisos-pos-transicao.sql
\set ON_ERROR_STOP on
\if :{?prova_local}
\else
\set prova_local 0
\endif
\if :prova_local
\else
do $$ begin raise exception 'recusado: rode com -v prova_local=1 (só no banco local)'; end $$;
\endif
begin;

do $guarda$
begin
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

-- linhas da fila deste agendamento por canal, para contar o que cada AÇÃO criou
-- (dentro de uma transação now() é igual para tudo: não dá para ordenar por data)
create temp table _contagem (canal text, n int) on commit drop;

create function pg_temp.fila(_ap uuid, _canal text) returns int
language sql as $f$
  select count(*)::int from public.outbox_events where aggregate_id = _ap and channel = _canal
$f$;

do $$
declare
  _ap uuid := (select id from public.appointments where client_id is not null order by created_at limit 1);
  _w0 int;
  _l0 int;
begin
  if _ap is null then
    raise exception 'sem agendamento local com cliente para a prova';
  end if;
  update public.appointments set checked_in_at = null where id = _ap;

  -- 1) equipe cancela direto (UPDATE do painel): aviso ao cliente + oferta da vaga
  update public.appointments set status = 'confirmed' where id = _ap;
  _w0 := pg_temp.fila(_ap, 'whatsapp');
  _l0 := pg_temp.fila(_ap, 'lista_espera');
  update public.appointments set status = 'canceled' where id = _ap;
  if pg_temp.fila(_ap, 'whatsapp') - _w0 <> 1 or pg_temp.fila(_ap, 'lista_espera') - _l0 <> 1 then
    raise exception 'passo 1 falhou: whatsapp=% lista=%',
      pg_temp.fila(_ap, 'whatsapp') - _w0, pg_temp.fila(_ap, 'lista_espera') - _l0;
  end if;

  -- 2) cancelamento a pedido do cliente (servidor): oferta da vaga, sem aviso
  update public.appointments set status = 'confirmed' where id = _ap;
  _w0 := pg_temp.fila(_ap, 'whatsapp');
  _l0 := pg_temp.fila(_ap, 'lista_espera');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform * from public.cancel_appointment(_ap, 'prova');
  perform set_config('request.jwt.claims', '', true);
  perform set_config('brizu.avisar_cliente', '', true);
  if pg_temp.fila(_ap, 'whatsapp') - _w0 <> 0 or pg_temp.fila(_ap, 'lista_espera') - _l0 <> 1 then
    raise exception 'passo 2 falhou: whatsapp=% lista=%',
      pg_temp.fila(_ap, 'whatsapp') - _w0, pg_temp.fila(_ap, 'lista_espera') - _l0;
  end if;

  -- 3) confirmação na chegada (check-in): sem aviso
  update public.appointments set status = 'pending' where id = _ap;
  _w0 := pg_temp.fila(_ap, 'whatsapp');
  update public.appointments set status = 'confirmed', checked_in_at = now() where id = _ap;
  if pg_temp.fila(_ap, 'whatsapp') - _w0 <> 0 then
    raise exception 'passo 3 falhou: whatsapp=%', pg_temp.fila(_ap, 'whatsapp') - _w0;
  end if;

  -- 4) confirmação pela equipe sem check-in: aviso, sem oferta de vaga
  update public.appointments set status = 'pending', checked_in_at = null where id = _ap;
  _w0 := pg_temp.fila(_ap, 'whatsapp');
  _l0 := pg_temp.fila(_ap, 'lista_espera');
  update public.appointments set status = 'confirmed' where id = _ap;
  if pg_temp.fila(_ap, 'whatsapp') - _w0 <> 1 or pg_temp.fila(_ap, 'lista_espera') - _l0 <> 0 then
    raise exception 'passo 4 falhou: whatsapp=% lista=%',
      pg_temp.fila(_ap, 'whatsapp') - _w0, pg_temp.fila(_ap, 'lista_espera') - _l0;
  end if;

  raise notice 'prova-avisos-pos-transicao: 4/4 passos ok';
end
$$;

rollback;
