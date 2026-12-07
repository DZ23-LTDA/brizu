#!/bin/sh
# Prova de CORRIDA (Supabase local) da migração 20261124002010: a exclusão da
# conta chega enquanto a PRIMEIRA reserva de foto da pessoa está aberta.
#   - a reserva cria a pasta pública da conta (profiles.foto_pasta_publica) e
#     segura a transação por alguns segundos;
#   - no meio dela, a conta é apagada (DELETE em auth.users);
#   - o gatilho brizu_limpeza_de_fotos_ao_excluir decide, lendo profiles, se há
#     o que limpar. Sem travar a linha ele vê o perfil ainda sem pasta, não
#     registra nada, e a foto enviada logo depois fica sem limpeza (LGPD). Com a
#     linha travada ele espera a reserva confirmar e registra.
# Passa se a limpeza ficou registrada com a pasta pública criada pela reserva.
# Cria uma conta de teste com id fixo, apaga tudo no fim (também em falha).
# Só no banco marcado como local (app.ambiente=local).
#   sh scripts/provas/prova-foto-exclusao-corrida.sh
set -eu
CT=${BRIZU_DB_CONTAINER:-brizu-supabase-db}
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
U=00000000-0000-4000-8000-00000000f2c1
TMP=$(mktemp -d)

db() { docker exec -i "$CT" $PSQL; }

limpar_banco() {
  db <<SQL >/dev/null 2>&1 || true
DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = '$U';
DELETE FROM auth.users WHERE id = '$U';
SQL
}
trap 'limpar_banco; rm -rf "$TMP"' EXIT

if [ "$(echo "select current_setting('app.ambiente', true)" | db)" != "local" ]; then
  echo "recusado: o banco não está marcado como local (app.ambiente=local)"
  exit 2
fi

limpar_banco
db <<SQL
INSERT INTO auth.users (id, email) VALUES ('$U', 'corrida-foto-2010@teste.invalid');
INSERT INTO public.profiles (id, full_name) VALUES ('$U', 'Corrida foto')
  ON CONFLICT (id) DO UPDATE SET foto_pasta_publica = NULL, foto_reserva = NULL,
    foto_reserva_ate = NULL, foto_profissional_caminho = NULL, foto_cliente_caminho = NULL;
SQL

# 1) a primeira reserva (como a server fn, service_role), aberta por 4 s
docker exec -i "$CT" $PSQL > "$TMP/reserva.out" 2>&1 <<SQL &
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.reservar_foto_de_perfil('$U') IS NOT NULL;
SELECT pg_sleep(4);
COMMIT;
SQL
RESERVA=$!

# 2) no meio dela, a conta é apagada
sleep 1.5
echo "DELETE FROM auth.users WHERE id = '$U';" | db > "$TMP/exclusao.out" 2>&1 || true
wait "$RESERVA" || true

# 3) a limpeza tem de estar registrada, com a pasta que a reserva criou
R=$(echo "SELECT count(*) || ':' || count(pasta_publica) FROM private.limpeza_de_fotos_pendente WHERE user_id = '$U';" | db)
if [ "$R" = "1:1" ]; then
  echo "OK: exclusão durante a primeira reserva registrou a limpeza com a pasta pública"
  exit 0
fi
echo "FALHOU: limpeza registrada (linhas:com pasta) = $R"
echo "-- reserva:"; cat "$TMP/reserva.out"
echo "-- exclusão:"; cat "$TMP/exclusao.out"
exit 1
