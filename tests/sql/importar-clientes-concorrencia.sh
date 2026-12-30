#!/bin/sh
# Importar clientes (migrações 20261124003597 e 20261124003599) com outra coisa acontecendo ao mesmo tempo: a mesma planilha
# em dois envios juntos entra uma vez; desfazer enquanto alguém marca um horário, a Sofia grava uma análise ou o contato
# está sendo criado no Google nunca deixa linha apontando para uma ficha que sumiu. A segunda espera a primeira.
# E a trava que a análise da Sofia passou a pegar não prende a anonimização nem a exclusão da conta, nas duas ordens.
# Rodar: sh tests/sql/importar-clientes-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-importar
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-000000003325
SLUG=conc-importar-teste
EMAIL=conc-importar@teste.invalid
# as duas contas de cliente que a prova exclui
CLI1=00000000-0000-4000-8000-000000013325
CLI2=00000000-0000-4000-8000-000000023325
DAS_CONTAS="((id='$CLI1' and email='conc-importar-1@teste.invalid') or (id='$CLI2' and email='conc-importar-2@teste.invalid'))"

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-importar-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-importar-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or $DAS_CONTAS)
  + (select count(*) from public.account_deletion_requests where user_id in ('$CLI1', '$CLI2'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id in ('$DONO', '$CLI1', '$CLI2')
                     and not ((id='$DONO' and coalesce(email, '')='$EMAIL') or coalesce($DAS_CONTAS, false))")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id fixo desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila do Google e as análises não têm chave estrangeira: saem antes da loja, que é o marcador delas. O histórico do
  # atendimento segura o DELETE: sai com session_replication_role = replica, só nesta conexão, só nesta loja
  apagar_e_conferir "delete from private.brizu_fora_a_apagar where shop_id in $DA_LOJA;
    delete from public.sofia_opportunities where shop_id in $DA_LOJA;
    delete from public.sofia_customer_profiles where shop_id in $DA_LOJA;
    delete from public.platform_audit_log where target_shop_id in $DA_LOJA or target_user_id in ('$CLI1', '$CLI2');
    delete from public.lgpd_pedidos_titular where shop_id in $DA_LOJA;
    delete from public.account_deletion_requests where user_id in ('$CLI1', '$CLI2');
    delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.domain_events where tenant_id in $DA_LOJA;
    delete from private.brizu_ficha_criada where client_id in (select id from public.clients where shop_id in $DA_LOJA);
    delete from private.brizu_fichas_com_pedido_de_exclusao where client_id in (select id from public.clients where shop_id in $DA_LOJA);
    delete from private.brizu_importacoes_de_clientes where shop_id in $DA_LOJA;
    set session_replication_role = replica;
    delete from public.appointment_status_history where appointment_id in
      (select id from public.appointments where shop_id in $DA_LOJA);
    delete from public.appointments where shop_id in $DA_LOJA;
    delete from public.client_google_contacts where shop_id in $DA_LOJA;
    delete from public.audit_logs where shop_id in $DA_LOJA;
    delete from public.clients where shop_id in $DA_LOJA;
    delete from public.business_hours where shop_id in $DA_LOJA;
    delete from public.professional_services where shop_id in $DA_LOJA;
    delete from public.services where shop_id in $DA_LOJA;
    delete from public.professionals where shop_id in $DA_LOJA;
    delete from public.shop_members where shop_id in $DA_LOJA;
    set session_replication_role = origin;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);
    delete from auth.users where $DAS_CONTAS;" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar importar-clientes-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: importar clientes concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
TMP=$(mktemp -d)
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # encerra os jobs de fundo,
  # menos o trinco (que segura a exclusão mútua até a limpeza terminar) e a vida
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado: sobra de loja ou usuário é falha (só com o
  # trinco: sem ele, os dados podem ser de outra execução)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta importar-clientes-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # por último, solta o trinco e encerra a execução (sessões e registro)
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  JOBS=$(jobs -p)
  for J in $JOBS; do kill "$J" 2>/dev/null; done
  for J in $JOBS; do wait "$J" 2>/dev/null; done
  rm -rf "$TMP"
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: importar clientes concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas (inclusive um trinco órfão)
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos). Se outra já o tem, desiste sem
# tocar em nada.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('importar-clientes-concorrencia', 0));\n" "$TOKEN" \
  | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-trinco" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
PT=$!
N=0
for _ in $(seq 1 120); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }

# com o trinco, nenhuma outra execução está viva: o que tiver o marcador é sobra
apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

IDS=$($DB -c "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1,3)")
[ "$(echo "$IDS" | wc -w | tr -d ' ')" = "3" ] || { echo "FALHOU: não consegui gerar os ids da loja ('$IDS')"; exit 1; }
set -- $IDS
LOJA=$1; PROF=$2; SERV=$3
set --
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL');
INSERT INTO public.shops (id, owner_id, name, slug, ramos, timezone, trial_ends_at, bookings_enabled)
VALUES ('$LOJA', '$DONO', 'Conc importar', '$SLUG', ARRAY['salao'], 'America/Sao_Paulo', now() + interval '20 days', true);
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', '$LOJA', 'P1', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', '$LOJA', 'Corte', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT '$LOJA', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
SET session_replication_role = origin;
SQL
[ "$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO'")" = "1" ] \
  || { echo "FALHOU: a loja de teste não foi criada"; exit 1; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
SERVIDOR="SET ROLE service_role;
SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
chave() { $DB -c "select gen_random_uuid()"; }
# $1 = chave, $2 = linhas
importar() { printf "SELECT (r->>'criadas') || ':' || (r->>'ja_feita') FROM public.brizu_importar_clientes('%s', '%s', '2026-12-27', '%s') AS r" "$LOJA" "$1" "$2"; }
desfazer() { printf "SELECT (r->>'apagadas') || ':' || (r->>'mantidas') FROM public.brizu_desfazer_importacao_de_clientes('%s', '%s') AS r" "$LOJA" "$1"; }
marcar() { printf "SELECT 'marcou:' || ok FROM public.book_appointment_admin_authorized('%s', '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50, 'prova')" "$DONO" "$LOJA" "$PROF" "$SERV" "$FICHA" "$(no_dia "$1")" "$(no_dia "$1")"; }
analisar() { printf "INSERT INTO public.sofia_opportunities (shop_id, customer_id, opportunity_type, band, reason_code) VALUES ('%s', '%s', 'beard_combo', 'high', 'prova') RETURNING 'analisou'" "$LOJA" "$FICHA"; }
no_dia() { echo "((date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '$1 days 10 hours') AT TIME ZONE 'America/Sao_Paulo')"; }
espera_r() { [ "$R" = "$1" ] || { echo "FALHOU ($2): a segunda devia devolver '$1' e devolveu '$R'"; exit 1; }; }
espera_banco() {
  C=$($DB -c "$1")
  [ "$C" = "$2" ] || { echo "FALHOU ($3): o banco devia ficar '$2'; ficou '$C'"; exit 1; }
}
# uma importação de um cliente só, já confirmada: deixa IMP e FICHA
nova() {
  K=$(chave)
  V=$(printf '%s\n%s;\n' "$DONA" "$(importar "$K" "[{\"linha\": 2, \"nome\": \"Conc $1\", \"telefone\": \"119777700$(printf %02d "$1")\"}]")" | $DB -q | tail -1)
  [ "$V" = "1:false" ] || { echo "FALHOU: a importação da prova não entrou ('$V')"; exit 1; }
  IMP=$($DB -c "select id from private.brizu_importacoes_de_clientes where shop_id='$LOJA' and chave='$K'")
  FICHA=$($DB -c "select client_id from private.brizu_fichas_importadas where importacao_id='$IMP'")
}
# o que ficou da ficha: ficha, horários, análises e fila do Google
SOBRA() { echo "select (select count(*) from public.clients where id='$FICHA') || ':' || (select count(*) from public.appointments where client_id='$FICHA')
  || ':' || (select count(*) from public.sofia_opportunities where customer_id='$FICHA') || ':' || (select count(*) from private.brizu_fora_a_apagar where client_id='$FICHA')"; }

# 1) a mesma planilha em dois envios juntos: o segundo espera e não cria ninguém
LINHAS='[{"linha": 2, "nome": "Dupla A", "telefone": "11966660001"}, {"linha": 3, "nome": "Dupla B", "telefone": "11966660002"}]'
NO_MEIO_EXIGE_SUCESSO=1
segurar "$DONA" "$(importar "$(chave)" "$LINHAS")" instrucao
NO_MEIO_TRAVA=$(trava_advisory "importar-clientes:$LOJA")
no_meio "$DONA" "$(importar "$(chave)" "$LINHAS");" "duas importações da mesma planilha"
espera_r "0:false" "duas importações da mesma planilha"
espera_banco "select count(*) || ':' || (select count(*) from private.brizu_importacoes_de_clientes where shop_id='$LOJA') from public.clients where shop_id='$LOJA'" "2:1" "duas importações da mesma planilha"

# 2) o mesmo envio duas vezes (clique duplo ou resposta perdida)
K2=$(chave); LINHAS='[{"linha": 2, "nome": "Clique", "telefone": "11966660003"}]'
segurar "$DONA" "$(importar "$K2" "$LINHAS")" instrucao
NO_MEIO_TRAVA=$(trava_advisory "importar-clientes:$LOJA")
no_meio "$DONA" "$(importar "$K2" "$LINHAS");" "clique duplo"
espera_r "1:true" "clique duplo"

# 3) alguém está marcando um horário, e a gestão desfaz: a ficha fica
nova 3
segurar "$SERVIDOR" "$(marcar 7)" instrucao
no_meio "$DONA" "$(desfazer "$IMP");" "desfazer durante a marcação"
espera_r "0:1" "desfazer durante a marcação"
espera_banco "$(SOBRA)" "1:1:0:0" "desfazer durante a marcação"

# 4) a gestão está desfazendo, e alguém marca: a ficha some, e nenhum horário nasce sem ela
nova 4
segurar "$DONA" "$(desfazer "$IMP")" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$SERVIDOR" "$(marcar 8);" "marcar durante o desfazer"
case "$R" in *marcou:true*) echo "FALHOU (marcar durante o desfazer): marcou para uma ficha apagada"; exit 1 ;; esac
espera_banco "$(SOBRA)" "0:0:0:0" "marcar durante o desfazer"

# 5) a Sofia está gravando uma análise, e a gestão desfaz: a ficha fica
nova 5
NO_MEIO_EXIGE_SUCESSO=1
segurar "$SERVIDOR" "$(analisar)" instrucao
no_meio "$DONA" "$(desfazer "$IMP");" "desfazer durante a análise"
espera_r "0:1" "desfazer durante a análise"
espera_banco "$(SOBRA)" "1:0:1:0" "desfazer durante a análise"

# 6) a gestão está desfazendo, e a Sofia grava: recusada, e nada fica sem dono
nova 6
segurar "$DONA" "$(desfazer "$IMP")" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$SERVIDOR" "$(analisar);" "análise durante o desfazer"
case "$TUDO" in *ficha_nao_existe*) ;; *) echo "FALHOU (análise durante o desfazer): devia ser recusada; veio '$R'"; exit 1 ;; esac
espera_banco "$(SOBRA)" "0:0:0:0" "análise durante o desfazer"

# 7) o contato está nascendo no Google, e a gestão desfaz: a ficha sai, e o contato vai para a fila sem referência
nova 7
NO_MEIO_EXIGE_SUCESSO=1
segurar "$SERVIDOR" "SELECT public.brizu_reservar_contato_google('$FICHA', '$LOJA', '$PROF', '$EMAIL')" instrucao
no_meio "$DONA" "$(desfazer "$IMP");" "desfazer durante a criação do contato"
espera_r "1:0" "desfazer durante a criação do contato"
espera_banco "$(SOBRA)" "0:0:0:1" "desfazer durante a criação do contato"
espera_banco "select motivo || ':' || (referencia is null) from private.brizu_fora_a_apagar where client_id='$FICHA'" "importacao_desfeita:true" "desfazer durante a criação do contato"

# 8) o pagamento de um horário está sendo gravado, e a gestão desfaz: o horário já prende a ficha, e o pagamento não fica órfão
nova 8
R=$(printf '%s\n%s;\n' "$SERVIDOR" "$(marcar 9)" | $DB -q | tail -1)
[ "$R" = "marcou:true" ] || { echo "FALHOU: o horário da prova não foi marcado ('$R')"; exit 1; }
segurar "$SERVIDOR" "INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, method, provider)
  SELECT a.shop_id, a.id, a.client_id, 5000, 'PIX', 'LOCAL' FROM public.appointments a WHERE a.client_id='$FICHA'" instrucao
no_meio "$DONA" "$(desfazer "$IMP");" "desfazer durante o pagamento" na-hora
espera_r "0:1" "desfazer durante o pagamento"
espera_banco "select count(*) from public.customer_payments p join public.clients c on c.id = p.client_id where c.id='$FICHA'" "1" "desfazer durante o pagamento"

# 9 a 12) a trava da análise contra a anonimização e a exclusão da conta. A análise é como a do servidor: grava por cima do
# perfil que já existe. Cada comando tem 30 s: preso para sempre, a prova falha
perfil() { printf "INSERT INTO public.sofia_customer_profiles (shop_id, customer_id, customer_type, source) VALUES ('%s', '%s', 'loyal', 'prova') ON CONFLICT (shop_id, customer_id) DO UPDATE SET shop_id = excluded.shop_id, customer_id = excluded.customer_id, source = excluded.source RETURNING 'analisou'" "$LOJA" "$FICHA"; }
com_perfil() {
  R=$(printf '%s\n%s;\n' "$SERVIDOR" "$(perfil)" | $DB -q | tail -1)
  [ "$R" = "analisou" ] || { echo "FALHOU: o perfil da prova não entrou ('$R')"; exit 1; }
}
pedido() {
  $DB -q -c "insert into public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem)
    values ('$LOJA', 'Conc importar', '$FICHA', now() + interval '15 days', 'conta_excluida') returning id" | head -1
}
anonimizar() { printf "SELECT public.lgpd_anonimizar_ficha('%s', '%s')->>'situacao'" "$DONO" "$1"; }
PERFIS() { echo "select (select (anonimizada_em is not null)::text from public.clients where id='$FICHA') || ':' || (select count(*) from public.sofia_customer_profiles where customer_id='$FICHA')"; }
# liga a ficha à conta $1 (número $2) e pede a exclusão dela
com_conta() {
  $DB -q >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$1', 'conc-importar-$2@teste.invalid');
UPDATE public.clients SET auth_user_id = '$1' WHERE id = '$FICHA';
INSERT INTO public.account_deletion_requests (user_id, tipo, status, email, motivo)
VALUES ('$1', 'pendente', 'pendente', 'conc-importar-$2@teste.invalid', 'corrida');
SET session_replication_role = origin;
SQL
}
excluir() { printf "SELECT public.excluir_conta_de_cliente('%s', (SELECT id FROM public.account_deletion_requests WHERE user_id='%s'))" "$1" "$1"; }
CONTA() { echo "select (select count(*) from auth.users where id='$1') || ':' || (select coalesce(auth_user_id::text, 'sem conta') from public.clients where id='$FICHA') || ':' || (select count(*) from public.sofia_customer_profiles where customer_id='$FICHA')"; }

nova 9; com_perfil; P=$(pedido)
segurar "$SERVIDOR" "$(perfil)" instrucao
no_meio "$SERVIDOR" "$(anonimizar "$P");" "anonimizar durante a análise"
espera_r "anonimizado" "anonimizar durante a análise"
espera_banco "$(PERFIS)" "true:0" "anonimizar durante a análise"

nova 10; com_perfil; P=$(pedido)
segurar "$SERVIDOR" "$(anonimizar "$P")" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$SERVIDOR" "$(perfil);" "análise durante a anonimização"
case "$TUDO" in *ficha_anonimizada*) ;; *) echo "FALHOU (análise durante a anonimização): devia ser recusada; veio '$R'"; exit 1 ;; esac
espera_banco "$(PERFIS)" "true:0" "análise durante a anonimização"

# excluir a conta só solta a ficha dela, que fica: nenhum dos dois espera o outro
nova 11; com_perfil; com_conta "$CLI1" 1
NO_MEIO_EXIGE_SUCESSO=1
segurar "$SERVIDOR" "$(perfil)" instrucao
no_meio "$SERVIDOR" "$(excluir "$CLI1");" "excluir a conta durante a análise" na-hora
espera_r "excluida" "excluir a conta durante a análise"
espera_banco "$(CONTA "$CLI1")" "0:sem conta:1" "excluir a conta durante a análise"

nova 12; com_perfil; com_conta "$CLI2" 2
segurar "$SERVIDOR" "$(excluir "$CLI2")" instrucao
no_meio "$SERVIDOR" "$(perfil);" "análise durante a exclusão da conta" na-hora
espera_r "analisou" "análise durante a exclusão da conta"
espera_banco "$(CONTA "$CLI2")" "0:sem conta:1" "análise durante a exclusão da conta"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
