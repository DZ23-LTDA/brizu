-- Prova do override "teste grátis" (migração 20261124001520), no Postgres local:
-- tudo numa transação desfeita. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-override-trial.sql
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

do $$
declare
  _loja uuid := (select id from public.shops order by created_at limit 1);
  _acesso text;
  _admin uuid := (select owner_id from public.shops where owner_id is not null order by created_at limit 1);
begin
  -- loja sem plano e sem teste: restrita
  update public.shops
     set plan = 'free', plan_status = 'active', trial_ends_at = now() - interval '1 day',
         plan_expires_at = null
   where id = _loja;
  select access into _acesso from private.brizu_plano_acesso(_loja);
  if _acesso <> 'RESTRICTED' then
    raise exception 'preparo falhou: acesso=%', _acesso;
  end if;

  -- 1) override "trial" com prazo: entra em TESTE
  perform public.brizu_criar_override(_loja, 'pro', 'trial', 'trial', 'prova', 0,
                                      now() + interval '10 days', _admin);
  select access into _acesso from private.brizu_plano_acesso(_loja);
  if _acesso <> 'TRIAL' then
    raise exception 'passo 1 falhou: acesso=%', _acesso;
  end if;

  -- 2) reemitir o teste com outra data corrige o prazo (não fica preso no maior)
  perform public.brizu_criar_override(_loja, 'pro', 'trial', 'trial', 'prova', 0,
                                      now() + interval '2 days', _admin);
  if (select trial_ends_at from public.shops where id = _loja) > now() + interval '3 days' then
    raise exception 'passo 2 falhou: o prazo do teste não foi corrigido';
  end if;

  -- 3) plano pago por cima do teste ENCERRA o teste: vencido o pago, não volta a TRIAL
  perform public.brizu_criar_override(_loja, 'pro', 'manual', 'grant', 'prova', 0,
                                      now() - interval '10 days', _admin);
  select access into _acesso from private.brizu_plano_acesso(_loja);
  if _acesso = 'TRIAL' then
    raise exception 'passo 3 falhou: a loja voltou a teste depois do plano pago vencido';
  end if;

  -- 4) cancelamento também encerra o teste
  perform public.brizu_criar_override(_loja, 'pro', 'trial', 'trial', 'prova', 0,
                                      now() + interval '5 days', _admin);
  perform public.brizu_criar_override(_loja, 'pro', 'manual', 'cancel', 'prova', 0,
                                      null, _admin);
  if (select trial_ends_at from public.shops where id = _loja) > now() then
    raise exception 'passo 4 falhou: cancelamento não encerrou o teste';
  end if;

  raise notice 'prova-override-trial: 4/4 passos ok';
end
$$;

rollback;
