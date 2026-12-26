-- Prova do cancelamento atômico (migração 20261124001500), no Postgres local:
-- tudo numa transação desfeita; falha (exit != 0 com ON_ERROR_STOP) se a regra
-- mudar. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-cancelamento-atomico.sql
\set ON_ERROR_STOP on
\if :{?prova_local}
\else
\set prova_local 0
\endif
\if :prova_local
\else
-- sem a flag, falha de verdade (exit != 0): num CI a prova nunca passa "verde" sem rodar
do $$ begin raise exception 'recusado: rode com -v prova_local=1 (só no banco local)'; end $$;
\endif
begin;

do $guarda$
begin
  -- marca lida do catálogo (ALTER DATABASE); SET/PGOPTIONS na sessão não a forjam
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

-- o backend (Sofia, link com token) chama como service_role
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

do $$
declare
  _ap uuid := (select id from public.appointments order by created_at limit 1);
  _r record;
  _st text;
begin
  if _ap is null then
    raise exception 'sem agendamento local para a prova';
  end if;

  -- 1) falta não vira cancelado
  update public.appointments set status = 'no_show' where id = _ap;
  select * into _r from public.cancel_appointment(_ap, 'prova');
  select status::text into _st from public.appointments where id = _ap;
  if _r.ok or _r.error is distinct from 'already_closed' or _st <> 'no_show' then
    raise exception 'passo 1 falhou: ok=% error=% status=%', _r.ok, _r.error, _st;
  end if;

  -- 2) concluído não vira cancelado
  update public.appointments set status = 'completed' where id = _ap;
  select * into _r from public.cancel_appointment(_ap, 'prova');
  select status::text into _st from public.appointments where id = _ap;
  if _r.ok or _r.error is distinct from 'already_closed' or _st <> 'completed' then
    raise exception 'passo 2 falhou: ok=% error=% status=%', _r.ok, _r.error, _st;
  end if;

  -- 3) já cancelado: idempotente, sem nova escrita
  update public.appointments set status = 'canceled', notes = 'x' where id = _ap;
  select * into _r from public.cancel_appointment(_ap, 'prova');
  if not _r.ok or _r.error is distinct from 'already_canceled'
     or (select notes from public.appointments where id = _ap) <> 'x' then
    raise exception 'passo 3 falhou: ok=% error=%', _r.ok, _r.error;
  end if;

  -- 4) em aberto: cancela
  update public.appointments set status = 'confirmed' where id = _ap;
  select * into _r from public.cancel_appointment(_ap, 'prova');
  select status::text into _st from public.appointments where id = _ap;
  if not _r.ok or _r.error is not null or _st <> 'canceled' then
    raise exception 'passo 4 falhou: ok=% error=% status=%', _r.ok, _r.error, _st;
  end if;

  -- 5) agendamento inexistente
  select * into _r from public.cancel_appointment(gen_random_uuid(), 'prova');
  if _r.ok or _r.error is distinct from 'appointment_not_found' then
    raise exception 'passo 5 falhou: ok=% error=%', _r.ok, _r.error;
  end if;

  -- 6) permissão: authenticated executa; anon não
  if not has_function_privilege('authenticated', 'public.cancel_appointment(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.cancel_appointment(uuid,text)', 'execute') then
    raise exception 'passo 6 falhou: permissões do RPC';
  end if;

  -- 7) usuário sem vínculo com a loja: forbidden, sem mexer no status
  update public.appointments set status = 'confirmed' where id = _ap;
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
  select * into _r from public.cancel_appointment(_ap, 'prova');
  select status::text into _st from public.appointments where id = _ap;
  if _r.ok or _r.error is distinct from 'forbidden' or _st <> 'confirmed' then
    raise exception 'passo 7 falhou: ok=% error=% status=%', _r.ok, _r.error, _st;
  end if;

  raise notice 'prova-cancelamento-atomico: 7/7 passos ok';
end
$$;

rollback;
