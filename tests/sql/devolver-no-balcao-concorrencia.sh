#!/bin/sh
# Devolver no balcão (migração 20261124003161) com outra coisa acontecendo ao mesmo tempo: duas devoluções nunca passam
# do recebido, o mesmo pedido sai uma vez, desfazer volta uma vez, o fechamento do caixa conta exatamente o que saiu, e
# a comanda não reabre por baixo de uma devolução. A segunda espera a primeira e vê o resultado dela.
# Rodar: sh tests/sql/devolver-no-balcao-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-devolver
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000032b1
SLUG=conc-devolver-teste
EMAIL=conc-devolver@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-devolver-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-devolver-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from public.platform_audit_log where target_user_id = '$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from public.platform_audit_log where target_user_id = '$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar devolver-no-balcao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: devolver no balcão concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta devolver-no-balcao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: devolver no balcão concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('devolver-no-balcao-concorrencia', 0));\n" "$TOKEN" \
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

LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
# reabrir a comanda e tirar a venda do livro não existem no app: é o acesso direto ao banco, e a recusa vira texto para a prova ler
DIRETO="CREATE FUNCTION pg_temp.reabre(_id uuid) RETURNS text LANGUAGE plpgsql AS \$f\$
BEGIN
  UPDATE public.comandas SET status = 'open', closed_at = NULL WHERE id = _id;
  RETURN 'reabriu';
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN SQLERRM;
END \$f\$;
CREATE FUNCTION pg_temp.tira(_id uuid) RETURNS text LANGUAGE plpgsql AS \$f\$
BEGIN
  PERFORM private.brizu_tirar_do_livro(f.id, NULL, NULL, 0, 'receita_saiu') FROM public.finance_entries AS f WHERE f.comanda_id = _id;
  RETURN 'tirou';
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN SQLERRM;
END \$f\$;"
como_dona() { printf '%s\n%s;\n' "$DONA" "$1" | $DB -q | tail -1; }
abre_caixa() {
  $DB -q -c "insert into public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) values ('$LOJA', '$DONO', 1000, 'open') returning id" | head -1
}
# uma comanda de 50 paga em Pix, já fechada
vende() {
  V=$($DB -q -c "insert into public.comandas (shop_id, status) values ('$LOJA', 'open') returning id" | head -1)
  $DB -q -c "insert into public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) values ('$V', '$LOJA', 'other', 'Item', 5000, 1, 5000)" >/dev/null
  [ "$(como_dona "SELECT ok FROM public.dz23_close_comanda('$LOJA', '$V', 'pix')")" = "t" ] || { echo "FALHOU: a venda da prova não fechou" >&2; exit 1; }
  echo "$V"
}
chave() { $DB -c "select gen_random_uuid()"; }
devolver() { printf "SELECT coalesce(r->>'code', 'ok') || coalesce(':' || (r->>'saldo_cents'), '') || case when (r->>'repetida')::boolean then ':repetida' else '' end FROM public.brizu_devolver_no_balcao('%s', %s, '%s', 'motivo da prova', '%s', true) AS r" "$1" "$2" "$3" "$4"; }
desfazer() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_desfazer_devolucao('%s') AS r" "$1"; }
fechar() { printf "SELECT ok || ':' || expected_cents FROM public.dz23_close_cash_session('%s', 0)" "$1"; }
reabrir() { printf "SELECT pg_temp.reabre('%s')" "$1"; }
espera_r() { [ "$R" = "$1" ] || { echo "FALHOU ($2): a segunda devia devolver '$1' e devolveu '$R'"; exit 1; }; }
# devolvido no livro : situação da comanda
espera_livro() {
  C=$($DB -c "select (select coalesce(sum(d.amount_cents), 0) from public.finance_entries d join public.finance_entries f on f.id = d.devolve_receita_id where f.comanda_id = c.id)
      || ':' || c.status from public.comandas c where c.id = '$1'")
  [ "$C" = "$2" ] || { echo "FALHOU ($3): devia ficar $2; ficou $C"; exit 1; }
}
# o gravado no fechamento é o que a gaveta tem de fato, depois das duas
espera_caixa() {
  C=$($DB -c "select s.status || ':' || s.expected_amount_cents || ':' || private.brizu_esperado_do_caixa(s.id) from public.cash_register_sessions s where s.id = '$1'")
  [ "$C" = "closed:$2:$2" ] || { echo "FALHOU ($3): o caixa devia fechar em $2; ficou $C"; exit 1; }
}

# 1) duas devoluções juntas: a segunda vê o que sobrou
C1=$(vende)
segurar "$DONA" "$(devolver "$C1" 3000 pix "$(chave)")" instrucao
no_meio "$DONA" "$(devolver "$C1" 3000 pix "$(chave)");" "duas devoluções"
espera_r "ACIMA_DO_SALDO:2000" "duas devoluções"
espera_livro "$C1" "3000:closed" "duas devoluções"

# 2) o mesmo pedido duas vezes ao mesmo tempo
C2=$(vende); K=$(chave)
segurar "$DONA" "$(devolver "$C2" 2000 pix "$K")" instrucao
no_meio "$DONA" "$(devolver "$C2" 2000 pix "$K");" "clique duplo"
espera_r "ok:repetida" "clique duplo"
espera_livro "$C2" "2000:closed" "clique duplo"

# 3) desfazer duas vezes juntas
segurar "$DONA" "$(desfazer "$K")" instrucao
no_meio "$DONA" "$(desfazer "$K");" "desfazer duas vezes"
espera_r "JA_DESFEITA" "desfazer duas vezes"
espera_livro "$C2" "0:closed" "desfazer duas vezes"

# 4) devolver com o caixa fechando, e o caixa fechando com a devolução saindo
S1=$(abre_caixa)
segurar "$DONA" "$(fechar "$S1")" instrucao
no_meio "$DONA" "$(devolver "$C2" 500 cash "$(chave)");" "devolver durante o fechamento"
espera_r "CAIXA_FECHADO" "devolver durante o fechamento"
espera_caixa "$S1" 1000 "devolver durante o fechamento"
espera_livro "$C2" "0:closed" "devolver durante o fechamento"
S2=$(abre_caixa); K=$(chave)
segurar "$DONA" "$(devolver "$C2" 500 cash "$K")" instrucao
no_meio "$DONA" "$(fechar "$S2");" "fechamento durante a devolução"
espera_r "true:500" "fechamento durante a devolução"
espera_caixa "$S2" 500 "fechamento durante a devolução"

# 5) desfazer com o caixa fechando, e o caixa fechando com o desfazer
C3=$(vende); S3=$(abre_caixa); K=$(chave)
como_dona "$(devolver "$C3" 700 cash "$K")" >/dev/null
segurar "$DONA" "$(fechar "$S3")" instrucao
no_meio "$DONA" "$(desfazer "$K");" "desfazer durante o fechamento"
espera_r "CAIXA_FECHADO" "desfazer durante o fechamento"
espera_caixa "$S3" 300 "desfazer durante o fechamento"
espera_livro "$C3" "700:closed" "desfazer durante o fechamento"
C4=$(vende); S4=$(abre_caixa); K=$(chave)
como_dona "$(devolver "$C4" 700 cash "$K")" >/dev/null
segurar "$DONA" "$(desfazer "$K")" instrucao
no_meio "$DONA" "$(fechar "$S4");" "fechamento durante o desfazer"
espera_r "true:1000" "fechamento durante o desfazer"
espera_caixa "$S4" 1000 "fechamento durante o desfazer"

# 6) reabrir com a devolução saindo: espera, e a comanda fechada não reabre. O contrário não existe: a reabertura é
#    recusada na hora, com ou sem devolução, e não segura nada
C6=$(vende)
segurar "$DONA" "$(devolver "$C6" 500 pix "$(chave)")" instrucao
no_meio "$DIRETO" "$(reabrir "$C6");" "reabrir durante a devolução"
espera_r "comanda_fechada_imutavel" "reabrir durante a devolução"
espera_livro "$C6" "500:closed" "reabrir durante a devolução"
# 7) tirar a venda do livro com a devolução saindo: espera e é recusada
C7=$(vende)
segurar "$DONA" "$(devolver "$C7" 500 pix "$(chave)")" instrucao
no_meio "$DIRETO" "SELECT pg_temp.tira('$C7');" "tirar a venda durante a devolução"
espera_r "receita_com_devolucao_de_balcao" "tirar a venda durante a devolução"
espera_livro "$C7" "500:closed" "tirar a venda durante a devolução"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
