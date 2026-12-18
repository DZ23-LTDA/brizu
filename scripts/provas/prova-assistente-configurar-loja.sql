-- Prova das RPCs do assistente "Configure sua loja" (brizu_assistente_servicos,
-- brizu_assistente_equipe, brizu_assistente_publicar) no Postgres local: o
-- comportamento transacional que os testes de unidade não alcançam (pendência
-- do lote C11 1c). Tudo numa transação desfeita. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-assistente-configurar-loja.sql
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
  _loja uuid;
  _dono uuid;
  _n int;
  _r jsonb;
  _erro text;
begin
  select id, owner_id into _loja, _dono
    from public.shops
   where business_type = 'barbearia' and owner_id is not null
   order by created_at limit 1;
  if _loja is null then
    raise exception 'sem loja local com dono para a prova';
  end if;
  -- loja em teste grátis: o assistente só escreve com plano/teste ativo
  update public.shops set trial_ends_at = now() + interval '7 days', plan_status = 'active'
   where id = _loja;

  -- 1) quem não é o dono é recusado (nada é gravado)
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
  begin
    perform public.brizu_assistente_servicos(_loja, '[{"nome":"Corte prova","duracao":30,"preco":50}]');
    raise exception 'passo 1 falhou: não-dono gravou serviços';
  exception when others then
    get stacked diagnostics _erro = message_text;
    if _erro <> 'so_o_dono' then raise exception 'passo 1 falhou: erro inesperado %', _erro; end if;
  end;

  -- a partir daqui, o dono
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', _dono)::text, true);

  -- 2) serviços: cria os novos; repetir a mesma lista não duplica (por nome)
  _n := public.brizu_assistente_servicos(_loja,
    '[{"nome":"Prova Corte A","duracao":30,"preco":50},{"nome":"Prova Corte B","duracao":45,"preco":70}]');
  if _n <> 2 then raise exception 'passo 2 falhou: criou % (esperado 2)', _n; end if;
  _n := public.brizu_assistente_servicos(_loja,
    '[{"nome":"prova corte a","duracao":30,"preco":50}]');
  if _n <> 0 then raise exception 'passo 2 falhou: duplicou serviço pelo nome (%)', _n; end if;

  -- 3) serviço inválido derruba a chamada inteira (nada parcial)
  begin
    perform public.brizu_assistente_servicos(_loja,
      '[{"nome":"Prova Corte C","duracao":30,"preco":50},{"nome":"X","duracao":1,"preco":-1}]');
    raise exception 'passo 3 falhou: serviço inválido aceito';
  exception when others then
    get stacked diagnostics _erro = message_text;
    if _erro <> 'servico_invalido' then raise exception 'passo 3 falhou: erro inesperado %', _erro; end if;
  end;
  if exists (select 1 from public.services where shop_id = _loja and name = 'Prova Corte C') then
    raise exception 'passo 3 falhou: gravou parte da lista inválida';
  end if;

  -- 4) equipe: o dono atende e entra um profissional; os serviços ganham vínculo
  _r := public.brizu_assistente_equipe(_loja, true, 'Dono Prova', array['Prova Ana']);
  if coalesce((_r->>'vinculos')::int, 0) < 1 then
    raise exception 'passo 4 falhou: nenhum vínculo criado (%)', _r;
  end if;
  if not exists (select 1 from public.professionals where shop_id = _loja and name = 'Prova Ana') then
    raise exception 'passo 4 falhou: profissional não criado';
  end if;

  -- 5) publicar: liga a agenda só se a régua de prontidão fecha; senão lista o
  -- que falta e NÃO liga (as duas coisas nunca divergem)
  _r := public.brizu_assistente_publicar(_loja);
  if (_r->>'ligado')::boolean then
    if not (select bookings_enabled and marketplace_visible from public.shops where id = _loja) then
      raise exception 'passo 5 falhou: disse ligado mas a loja não está publicada';
    end if;
  else
    if jsonb_array_length(_r->'faltando') = 0 then
      raise exception 'passo 5 falhou: não ligou e não disse o que falta';
    end if;
  end if;

  raise notice 'prova-assistente-configurar-loja: 5/5 passos ok (publicar: %)', _r;
end
$$;

rollback;
