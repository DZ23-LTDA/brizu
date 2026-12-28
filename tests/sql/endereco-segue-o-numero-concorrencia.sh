#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124003513: a pessoa troca de número (conexão do Auth) no mesmo instante em que
# outra entra com o número antigo. As três funções da entrada esperam a troca terminar e conferem de novo: nenhuma abre a conta dela, e o
# telefone não volta ao antigo. Na ordem contrária, a troca espera a entrada e tira o que ela deixou.
# Rodar: sh tests/sql/endereco-segue-o-numero-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/endereco-segue-o-numero-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
# a conexão do Auth é simulada com SET SESSION AUTHORIZATION, que pede superusuário; ver e soltar essa conexão, também
DBA="docker exec -i $CT psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1"
CONTA=c3513000-0000-4000-8000-000000000001
OUTRA=c3513000-0000-4000-8000-000000000002
ANTIGO=5511933513101
NOVO=5511933513102
LIVRE=5511933513103

limpar() {
  $DBA -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name like 'conc-3513%'" >/dev/null || true
  $DB >/dev/null <<SQL
delete from public.platform_audit_log where target_user_id in ('$CONTA', '$OUTRA');
delete from auth.users where id in ('$CONTA', '$OUTRA') and email like 'wa\_%@dz23.local';
SQL
  echo "limpo: endereço segue o número (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
semear() {
  limpar >/dev/null
  $DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password, created_at)
values ('$CONTA', 'wa_$ANTIGO@dz23.local', now(), '$ANTIGO', now(), '', now());
insert into private.brizu_cadastro_prova_canal (user_id, canal, valor, origem) values ('$CONTA', 'phone', '11933513101', 'whatsapp')
  on conflict (user_id, canal) do update set valor = excluded.valor, origem = excluded.origem;
insert into private.brizu_contas_por_aparelho (user_id) values ('$CONTA') on conflict do nothing;
select private.brizu_nova_liberacao('$CONTA', null, 'telefone', '$NOVO', '1 hour', false);
SQL
}
# espera a conexão $1 ficar na situação $2 ('dorme' ou 'espera a trava')
aguardar() {
  i=0
  while [ $i -lt 300 ]; do
    case "$2" in
      dorme) q="state = 'active' and query like '%pg_sleep%'" ;;
      *) q="wait_event_type = 'Lock'" ;;
    esac
    [ "$($DBA -c "select count(*) from pg_stat_activity where application_name = '$1' and $q")" = "1" ] && return 0
    sleep 0.1; i=$((i + 1))
  done
  echo "FALHOU: $1 não chegou a: $2"; exit 1
}
soltar() { $DBA -c "select pg_cancel_backend(pid) from pg_stat_activity where application_name = '$1'" >/dev/null; }
SAIDA=$(mktemp)

# 1 a 3: a troca segura a conta; a entrada chega, espera e confere de novo
for caso in "entrada|select public.brizu_entrada_whatsapp('$ANTIGO', repeat('e', 64), gen_random_uuid(), 'x') ->> 'email'" \
            "escolha|select public.brizu_conta_do_whatsapp('$ANTIGO')" \
            "confirmação|select public.brizu_confirmar_telefone_whatsapp('$CONTA', '$ANTIGO')"; do
  nome=${caso%%|*}; sql=${caso#*|}
  semear
  docker exec -i -e PGAPPNAME=conc-3513-troca "$CT" psql -X -U supabase_admin -d postgres -At >/dev/null 2>&1 <<SQL &
set session authorization supabase_auth_admin;
begin;
update auth.users set phone_change = '$NOVO', phone_change_sent_at = now() where id = '$CONTA';
update auth.users set phone = '$NOVO', phone_change = '', phone_confirmed_at = now() where id = '$CONTA';
savepoint feito;
select pg_sleep(600);
rollback to feito;
commit;
SQL
  PA=$!
  aguardar conc-3513-troca dorme
  docker exec -i -e PGAPPNAME=conc-3513-entrada "$CT" psql -X -U postgres -d postgres -At -c "$sql" >"$SAIDA" 2>&1 &
  PB=$!
  aguardar conc-3513-entrada trava
  soltar conc-3513-troca
  wait $PA || true
  wait $PB || true
  case "$nome" in
    confirmação) grep -q "conta não é a do WhatsApp deste número" "$SAIDA" || { echo "FALHOU: $nome aceita: $(cat "$SAIDA")"; exit 1; } ;;
    *) [ "$(cat "$SAIDA")" = "wa_$ANTIGO@dz23.local" ] || { echo "FALHOU: $nome devolveu $(cat "$SAIDA")"; exit 1; } ;;
  esac
  R=$($DB -c "select phone || '|' || email from auth.users where id = '$CONTA'")
  [ "$R" = "$NOVO|wa_$NOVO@dz23.local" ] || { echo "FALHOU: depois da $nome a conta ficou $R"; exit 1; }
done

# 4: a entrada confirma primeiro e deixa sessão e link; a troca espera e tira os dois
semear
docker exec -i -e PGAPPNAME=conc-3513-entrada "$CT" psql -X -U postgres -d postgres -At >/dev/null 2>&1 <<SQL &
begin;
select public.brizu_confirmar_telefone_whatsapp('$CONTA', '$ANTIGO');
insert into private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) values ('$CONTA', 'provado', now() - interval '1 year', now());
update auth.users set recovery_token = 'link' where id = '$CONTA';
insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), '$CONTA', now() + interval '2 hours', now());
savepoint feito;
select pg_sleep(600);
rollback to feito;
commit;
SQL
PA=$!
aguardar conc-3513-entrada dorme
docker exec -i -e PGAPPNAME=conc-3513-troca "$CT" psql -X -U supabase_admin -d postgres -At >"$SAIDA" 2>&1 <<SQL &
set session authorization supabase_auth_admin;
update auth.users set phone_change = '$NOVO', phone_change_sent_at = now() where id = '$CONTA';
update auth.users set phone = '$NOVO', phone_change = '', phone_confirmed_at = now() where id = '$CONTA';
SQL
PB=$!
aguardar conc-3513-troca trava
soltar conc-3513-entrada
wait $PA || true
wait $PB || true
R=$($DB -c "select phone || '|' || recovery_token || '|' || (select count(*) from auth.sessions where user_id = u.id) from auth.users u where id = '$CONTA'")
[ "$R" = "$NOVO||0" ] || { echo "FALHOU: a troca depois da entrada deixou $R ($(cat "$SAIDA"))"; exit 1; }

# 5: duas pessoas trocam os números entre si no mesmo instante. Nenhuma espera a outra: as duas são recusadas e ficam como estavam
semear
$DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password, created_at)
values ('$OUTRA', 'wa_$NOVO@dz23.local', now(), '$NOVO', now(), '', now());
insert into private.brizu_contas_por_aparelho (user_id) values ('$OUTRA') on conflict do nothing;
select private.brizu_nova_liberacao('$OUTRA', null, 'telefone', '$ANTIGO', '1 hour', false);
SQL
SAIDA2=$(mktemp)
par() {
  docker exec -i -e PGAPPNAME=conc-3513-$1 "$CT" psql -X -U supabase_admin -d postgres -At >"$4" 2>&1 <<SQL &
set session authorization supabase_auth_admin;
begin;
update auth.users set phone_change = '$3', phone_change_sent_at = now() where id = '$2';
savepoint pronta;
select pg_sleep(600);
rollback to pronta;
update auth.users set phone = '$3', phone_change = '', phone_confirmed_at = now() where id = '$2';
commit;
SQL
}
juntas() {
  par a "$CONTA" "$1" "$SAIDA"; PA=$!
  par b "$OUTRA" "$2" "$SAIDA2"; PB=$!
  aguardar conc-3513-a dorme
  aguardar conc-3513-b dorme
  $DBA -c "select pg_cancel_backend(pid) from pg_stat_activity where application_name in ('conc-3513-a', 'conc-3513-b')" >/dev/null
  wait $PA || true
  wait $PB || true
}
juntas "$NOVO" "$ANTIGO"
for f in "$SAIDA" "$SAIDA2"; do
  grep -q numero_indisponivel "$f" && ! grep -qi deadlock "$f" || { echo "FALHOU: troca cruzada: $(cat "$f")"; exit 1; }
done
R=$($DB -c "select string_agg(phone || '|' || email, ' ' order by phone) from auth.users where id in ('$CONTA', '$OUTRA')")
[ "$R" = "$ANTIGO|wa_$ANTIGO@dz23.local $NOVO|wa_$NOVO@dz23.local" ] || { echo "FALHOU: a troca cruzada deixou $R"; exit 1; }

# 6: as duas vão para o mesmo número livre no mesmo instante. Uma fica com ele; a outra é recusada e continua no dela
$DB -c "select private.brizu_nova_liberacao(u, null, 'telefone', '$LIVRE', '1 hour', false) from unnest(array['$CONTA', '$OUTRA']::uuid[]) u" >/dev/null
juntas "$LIVRE" "$LIVRE"
R=$($DB -c "select count(*) filter (where phone = '$LIVRE' and email = 'wa_$LIVRE@dz23.local') || '|' ||
                   count(*) filter (where phone in ('$ANTIGO', '$NOVO') and email = 'wa_' || phone || '@dz23.local')
              from auth.users where id in ('$CONTA', '$OUTRA')")
[ "$R" = "1|1" ] || { echo "FALHOU: as duas para o mesmo número livre: $R"; exit 1; }
cat "$SAIDA" "$SAIDA2" | grep -qE "numero_indisponivel|users_phone_key|users_email_partial_key" || { echo "FALHOU: ninguém foi recusado: $(cat "$SAIDA" "$SAIDA2")"; exit 1; }
rm -f "$SAIDA" "$SAIDA2"
echo "ok: entrada com o número antigo e troca ao mesmo tempo nunca abrem a conta de quem trocou"
