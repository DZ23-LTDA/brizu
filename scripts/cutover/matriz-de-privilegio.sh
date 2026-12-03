#!/usr/bin/env bash
# Matriz de privilegio: mede LINHA, nao mensagem.
#
# A versao anterior deste script marcava PERMITIDO sempre que nao havia erro —
# e "SELECT que devolve 0 linhas" e exatamente como a RLS deve responder. O
# resultado foi 15 falsas falhas. Aqui cada caso declara o que espera:
#   NEGADO   = erro de privilegio/RLS
#   ZERO     = executou e devolveu/afetou 0 linhas (RLS filtrou)
#   PERMITIDO = executou com resultado
C=dz23-preflight-db
UA=d40b913e-c1a5-4363-bf39-09adf2980a29
UB=354f00b5-6aea-48b2-9325-6cf90643f3f6
SA=2da4c4aa-2b18-4807-8ad5-e34575d782e9
SB=22ed7e4e-3cb5-4587-9f9d-bf239202531c
FALHAS=0; TESTES=0

roda() {  # papel uid sql -> imprime "RC|saida"
  local papel="$1" uid="$2" sql="$3" pre
  if [ "$uid" != "-" ]; then
    pre="select set_config('request.jwt.claims','{\"sub\":\"$uid\",\"role\":\"$papel\"}', false);"
  else
    pre="select set_config('request.jwt.claims', NULL, false);"
  fi
  sudo -n docker exec $C psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -tA \
    -c "$pre" -c "set role $papel;" -c "$sql" 2>&1
}

t() {  # descricao esperado papel uid sql
  local desc="$1" esp="$2" papel="$3" uid="$4" sql="$5"
  TESTES=$((TESTES+1))
  local out rc obtido
  out=$(roda "$papel" "$uid" "$sql"); rc=$?
  if echo "$out" | grep -qiE 'permission denied|violates row-level|must be owner|não autorizado'; then
    obtido=NEGADO
  elif echo "$out" | grep -qiE 'forbidden|not_authorized|not authenticated'; then
    obtido=NEGADO
  elif [ $rc -ne 0 ]; then
    obtido="ERRO($(echo "$out" | grep -m1 -oE 'ERROR:.*' | cut -c1-60))"
  elif echo "$out" | grep -qE '^(UPDATE|DELETE|INSERT) 0$'; then
    obtido=ZERO
  elif echo "$out" | tail -1 | grep -qE '^0$'; then
    obtido=ZERO
  else
    obtido=PERMITIDO
  fi
  if [ "$obtido" = "$esp" ]; then
    printf '  [ok]    %-56s %s\n' "$desc" "$obtido"
  else
    printf '  [FALHA] %-56s esperado=%s obtido=%s\n' "$desc" "$esp" "$obtido"
    echo "$out" | grep -vE '^(SET|\{)' | head -2 | sed 's/^/          /'
    FALHAS=$((FALHAS+1))
  fi
}

sudo -n docker exec $C psql -U supabase_admin -d postgres -tAc \
  "insert into public.sofia_audit_log (action, created_at) values ('canaria-privilegio', now() - interval '30 days')" >/dev/null

echo "########## AUDIT LOG ##########"
t "anon  -> cleanup_sofia_audit_log(1)" NEGADO anon - "select public.cleanup_sofia_audit_log(1);"
t "anon  -> DELETE sofia_audit_log"     NEGADO anon - "delete from public.sofia_audit_log;"
t "anon  -> UPDATE sofia_audit_log"     NEGADO anon - "update public.sofia_audit_log set action='x';"
t "anon  -> SELECT sofia_audit_log"     NEGADO anon - "select count(*) from public.sofia_audit_log;"
t "authA -> DELETE sofia_audit_log"     ZERO authenticated $UA "delete from public.sofia_audit_log;"
t "authA -> UPDATE sofia_audit_log"     ZERO authenticated $UA "update public.sofia_audit_log set action='x';"
t "authB -> DELETE sofia_audit_log"     ZERO authenticated $UB "delete from public.sofia_audit_log;"
n=$(sudo -n docker exec $C psql -U supabase_admin -d postgres -tAc "select count(*) from public.sofia_audit_log where action='canaria-privilegio'")
TESTES=$((TESTES+1))
if [ "$n" = "1" ]; then printf '  [ok]    %-56s sobreviveu\n' "a canaria de auditoria"; else printf '  [FALHA] canaria apagada\n'; FALHAS=$((FALHAS+1)); fi

echo "########## sofia_log_action ##########"
t "anon  -> sofia_log_action"  NEGADO anon - "select public.sofia_log_action('$SA','custom','{}'::jsonb);"
t "authA -> sofia_log_action"  NEGADO authenticated $UA "select public.sofia_log_action('$SA','custom','{}'::jsonb);"

echo "########## OUTBOX / DOMAIN EVENTS / IDEMPOTENCIA ##########"
t "anon  -> emit_domain_event"  NEGADO anon - "select public.emit_domain_event('$SA','appointment','$SA','APPOINTMENT_CREATED'::domain_event_type,'web',null,null,null,'{}'::jsonb);"
t "authA -> emit_domain_event"  NEGADO authenticated $UA "select public.emit_domain_event('$SA','appointment','$SA','APPOINTMENT_CREATED'::domain_event_type,'web',null,null,null,'{}'::jsonb);"
t "anon  -> check_idempotency"  NEGADO anon - "select * from public.check_idempotency('$SA','k','op');"
t "anon  -> save_idempotency"   NEGADO anon - "select public.save_idempotency('$SA','k','op','h','{}'::jsonb,200);"
t "anon  -> get_outbox_stats"   NEGADO anon - "select * from public.get_outbox_stats();"
t "anon  -> SELECT outbox_events" NEGADO anon - "select count(*) from public.outbox_events;"
t "anon  -> SELECT domain_events" NEGADO anon - "select count(*) from public.domain_events;"
t "anon  -> INSERT outbox_events" NEGADO anon - "insert into public.outbox_events (tenant_id, channel, event_type) values ('$SA','push','APPOINTMENT_CREATED');"
t "authA -> outbox do tenant B"   ZERO authenticated $UA "select count(*) from public.outbox_events where tenant_id='$SB';"
t "authB -> outbox do tenant A"   ZERO authenticated $UB "select count(*) from public.outbox_events where tenant_id='$SA';"
t "authA -> domain_events do B"   ZERO authenticated $UA "select count(*) from public.domain_events where tenant_id='$SB';"

echo "########## device_tokens ##########"
t "anon  -> SELECT device_tokens" NEGADO anon - "select count(*) from public.device_tokens;"
t "anon  -> INSERT device_tokens" NEGADO anon - "insert into public.device_tokens (tenant_id, user_id, token, platform) values ('$SA','$UA','x','web');"
t "authA -> tokens do tenant B"   ZERO authenticated $UA "select count(*) from public.device_tokens where tenant_id='$SB';"
t "authB -> tokens do tenant A"   ZERO authenticated $UB "select count(*) from public.device_tokens where tenant_id='$SA';"

echo "########## BOOKING ##########"
t "anon  -> book_appointment_admin" NEGADO anon - "select * from public.book_appointment_admin('$SA','$SA','$SA','$SA',now(),now()+interval '1h',10,null);"
t "authA -> book na loja de B"      NEGADO authenticated $UA "select * from public.book_appointment_admin(_shop_id=>'$SB',_client_id=>'$SB',_professional_id=>'$SB',_service_id=>'$SB',_starts_at=>now()+interval '2d',_ends_at=>now()+interval '2d 1h',_price=>10);"
t "anon  -> hold_slot"              NEGADO anon - "select * from public.hold_slot('$SA','$SA','$SA','$SA',now()+interval '2d',now()+interval '2d 1h',300);"
t "anon  -> cancel_appointment"     NEGADO anon - "select * from public.cancel_appointment('$SA','x');"
t "anon  -> reschedule_appointment" NEGADO anon - "select * from public.reschedule_appointment('$SA',now()+interval '2d',now()+interval '2d 1h');"

echo "########## PAGAMENTOS / PLATAFORMA ##########"
t "anon  -> request_refund"     NEGADO anon - "select public.request_refund('$SA','$SA',1,'x','y');"
t "anon  -> redeem_reward_safe" NEGADO anon - "select public.redeem_reward_safe('$SA','$SA','$SA','$SA','x','$SA');"
t "anon  -> get_shop_sensitive_settings" NEGADO anon - "select * from public.get_shop_sensitive_settings('$SA');"
t "anon  -> list_services_admin"         NEGADO anon - "select * from public.list_services_admin('$SA');"
t "authA -> settings sensiveis da loja B" NEGADO authenticated $UA "select * from public.get_shop_sensitive_settings('$SB');"
t "authA -> list_services_admin da loja B" NEGADO authenticated $UA "select * from public.list_services_admin('$SB');"

echo "########## CROSS-TENANT em dado de negocio ##########"
t "authA -> appointments do B" ZERO authenticated $UA "select count(*) from public.appointments where shop_id='$SB';"
t "authA -> clients do B"      ZERO authenticated $UA "select count(*) from public.clients where shop_id='$SB';"
t "authB -> appointments do A" ZERO authenticated $UB "select count(*) from public.appointments where shop_id='$SA';"
t "authB -> clients do A"      ZERO authenticated $UB "select count(*) from public.clients where shop_id='$SA';"

sudo -n docker exec $C psql -U supabase_admin -d postgres -tAc "delete from public.sofia_audit_log where action='canaria-privilegio'" >/dev/null
echo
echo "TESTES=$TESTES  FALHAS=$FALHAS"
[ "$FALHAS" -eq 0 ] && echo "UNAUTHORIZED_FUNCTION_EXECUTION=0" || echo "UNAUTHORIZED_FUNCTION_EXECUTION=$FALHAS"
