-- Cancelamento atômico (lote C3a, auditoria Codex).
--
-- `cancel_appointment` gravava status = 'canceled' sem olhar o estado anterior.
-- Os chamadores (link do cliente, Sofia, app) até conferiam o status antes, mas
-- numa leitura separada: entre a leitura e o UPDATE, a equipe podia marcar
-- falta (no_show) ou concluir o atendimento, e o cancelamento sobrescrevia —
-- perdendo a falta, distorcendo métricas e disparando evento de status falso.
--
-- Agora a transição é decidida no banco, com a linha travada:
--   pending | confirmed -> canceled                  (ok = true)
--   canceled            -> nada (idempotente)        (ok = true,  error = 'already_canceled')
--   completed | no_show -> nada                      (ok = false, error = 'already_closed')
-- O UPDATE também exige o estado em aberto, então mesmo sem a trava não há
-- como um estado encerrado virar cancelado.
begin;

create or replace function public.cancel_appointment(_appointment_id uuid, _reason text default null::text)
returns table(ok boolean, error text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  _shop uuid;
  _client uuid;
  _status text;
begin
  -- 1ª leitura sem trava, só para autorizar (quem não tem acesso não trava a
  -- linha de ninguém)
  select a.shop_id, a.client_id into _shop, _client
  from public.appointments a where a.id = _appointment_id;

  if _shop is null then
    return query select false, 'appointment_not_found'::text; return;
  end if;

  -- Autorização. Ordem: fluxo servidor > equipe da loja > o próprio cliente.
  -- coalesce porque auth.role()/auth.uid() são NULL sem claims JWT.
  if coalesce(auth.role(), '') = 'service_role' then
    null; -- backend confiável (Sofia, WhatsApp, link com token): já autorizou antes
  elsif auth.uid() is not null and public.is_shop_member(_shop, auth.uid()) then
    null; -- dono ou membro da loja
  elsif auth.uid() is not null and _client is not null and exists (
      select 1 from public.clients c
      where c.id = _client
        and (c.user_id = auth.uid() or c.auth_user_id = auth.uid())
  ) then
    null; -- o cliente cancelando o próprio agendamento
  else
    return query select false, 'forbidden'::text; return;
  end if;

  -- autorizado: agora trava a linha e lê o status vigente (marcação de falta ou
  -- conclusão concorrente espera esta transação)
  select a.status::text into _status
  from public.appointments a where a.id = _appointment_id
  for update;

  if _status = 'canceled' then
    return query select true, 'already_canceled'::text; return;
  end if;
  if _status not in ('pending', 'confirmed') then
    return query select false, 'already_closed'::text; return;
  end if;

  update public.appointments
  set status = 'canceled',
      notes = coalesce(notes, '') || case when _reason is null then '' else E'\n[cancel] ' || _reason end,
      updated_at = now()
  where id = _appointment_id
    and status in ('pending', 'confirmed');
  if not found then
    -- não deveria acontecer com a trava; por garantia, não finge sucesso
    return query select false, 'already_closed'::text; return;
  end if;
  return query select true, null::text;
exception when others then
  -- a transação da função é desfeita; o motivo fica no log do banco (sem dados do cliente)
  raise warning 'cancel_appointment falhou: % %', sqlstate, sqlerrm;
  return query select false, 'internal_error'::text;
end; $$;

-- quem chama: o app (cliente e equipe, papel authenticated, autorizado DENTRO da
-- função) e o servidor (service_role). O schema inicial só concedia a
-- service_role, e o cancelamento pelo app dependia de um GRANT fora das migrações.
revoke all on function public.cancel_appointment(uuid, text) from public, anon;
grant execute on function public.cancel_appointment(uuid, text) to authenticated, service_role;

commit;
