#!/usr/bin/env bash
# R15 (PLANO-BRIZU.md): as provas de concorrência não podem deixar sobras quando
# são interrompidas no meio (tempo estourado, Ctrl+C, processo morto).
#
# Para cada roteiro tests/sql/*-concorrencia.sh (e *-corrida.sh), versionado:
#   TERM: roda, manda SIGTERM ao roteiro depois de $ESPERA s (como o prazo do
#         test:db-local), espera ele sair e confere o banco SEM --limpar: o trap
#         de saída tem de ter limpado tudo;
#   TERM2: como TERM, mas repete o SIGTERM a cada segundo enquanto o roteiro
#         vive: os seguintes caem DENTRO da limpeza do trap, que tem de ignorá-los
#         e terminar (um TERM assim cortava a limpeza e deixava a vida viva);
#   KILL: roda, mata com SIGKILL o grupo de processos inteiro depois de $ESPERA s
#         (o trap NÃO roda), roda `--limpar` e confere: a limpeza por marcador
#         tem de recuperar tudo.
# O sinal só vale se pegar o roteiro NO MEIO, com estado criado no banco:
#   - vivo no sinal: se ele terminou antes, repete mais cedo (metade da espera
#     acima de 6 s; abaixo, 1 s a menos);
#   - estado criado: o contador cumulativo de escritas das tabelas do retrato
#     tem de ter andado desde o início (senão o sinal cairia no preparo, sem
#     nada a limpar): repete 1 s depois;
#   - TERM/TERM2: o roteiro tem de sair com 130 (o `exit 130` do trap de
#     sinal). Saída 0 (o TERM caiu já na limpeza final, que o ignora, ou foi
#     ignorado no meio) não prova nada: repete mais cedo; um roteiro
#     que ignore o sinal sempre sai 0 e esgota as tentativas, então é falha,
#     nunca verde. Outra saída é falha. (Convenção de todos os roteiros:
#     `trap 'exit 130' INT TERM HUP`; um roteiro novo sem ela falha aqui.)
# Esgotadas as tentativas (espera abaixo de 2 s, ou 12 tentativas), é falha
# (inconclusiva), nunca verde.
# Depois de cada interrupção, a prova exige quiescência: nenhum processo do grupo
# do roteiro vivo e nenhuma sessão de cliente local (docker exec psql) aberta
# depois do início da execução; só então confere o retrato do banco, e confere
# de novo 30 s depois (escrita atrasada de algum órfão).
# O retrato é o mesmo do test:db-local (contagem de todas as tabelas de public,
# private, auth, storage, vault e cron, e o conteúdo de shops, shop_members,
# user_roles e storage.buckets), sem as tabelas que mudam sozinhas. Uma
# diferença é reconferida 4 vezes, com 10 s entre elas (banco compartilhado);
# uma consulta que falha é repetida, nunca vira "diferença".
#
# Só no banco local, com a trava do CI tomada por quem chama (é DDL/dado):
#   bash scripts/provas/prova-r15-interrupcao.sh [roteiro.sh ...]
# Variáveis: ESPERA (padrão 30), MODOS (padrão "TERM TERM2 KILL").
# Saída: 0 = nenhuma sobra; 1 = algum roteiro deixou sobra, órfão, ou a prova
# não conseguiu interrompê-lo no meio; 2 = recusada (ambiente).
set -u
set -m # cada roteiro de fundo no seu grupo de processos (PGID = PID)
cd "$(dirname "$0")/../.."
CT=brizu-supabase-db
ESPERA=${ESPERA:-30}
MODOS=${MODOS:-"TERM TERM2 KILL"}
TMP=$(mktemp -d)
pid=
# a própria prova interrompida (Ctrl+C) não deixa o roteiro em andamento órfão:
# mata o grupo dele (o --limpar da próxima rodada recolhe o que ficou)
trap 'rm -rf "$TMP"' EXIT
trap '[ -z "$pid" ] || kill -KILL -- "-$pid" 2>/dev/null; echo "prova interrompida; rode o roteiro com --limpar"; exit 130' INT TERM HUP

# o prazo das consultas é do `timeout` do GNU coreutils: sem ele, a recusa diz isso
timeout --verbose --kill-after=1 5 true 2>/dev/null ||
  { echo "recusado: falta o timeout do GNU coreutils no PATH"; exit 2; }

# prazo de 120 s por consulta: um contêiner pendurado não trava a prova
db() { timeout --kill-after=5 120 docker exec -i "$CT" psql -X -U postgres -d postgres -At -q -v ON_ERROR_STOP=1; }

GUARDA=$(echo "select (to_regclass('private.ambiente_local') is not null)::text" | db) || GUARDA=erro
[ "$GUARDA" = "true" ] || { echo "recusado: só no banco local (private.ambiente_local)"; exit 2; }

VOLATEIS='auth.audit_log_entries|auth.refresh_tokens|auth.sessions|auth.flow_state|auth.mfa_amr_claims|cron.job_run_details|net._http_response|net.http_request_queue|public.rate_limit_buckets|public.idempotency_keys|public.domain_events|public.outbox_events|public.dead_letter_events|public.marketplace_events|public.blog_post_views'

# retrato do banco em $1; devolve 1 se a consulta falhar (arquivo inválido)
retrato() {
  db > "$1.cru" 2>/dev/null <<'SQL' || return 1
select n.nspname || '.' || c.relname || '=' ||
       (xpath('/row/c/text()', query_to_xml(
          format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind = 'r' and n.nspname in ('public', 'private', 'auth', 'storage', 'vault', 'cron')
 order by 1;
select 'conteudo:' || t || '=' ||
       (xpath('/row/h/text()', query_to_xml(
          format('select md5(coalesce(string_agg(x::text, %L order by x::text), %L)) as h from %s x', '|', '', t),
          false, true, '')))[1]::text
  from unnest(array['public.shops', 'public.shop_members', 'public.user_roles', 'storage.buckets']) t
 where to_regclass(t) is not null
 order by 1;
select 'fim-do-retrato';
SQL
  grep -qx 'fim-do-retrato' "$1.cru" || return 1
  grep -vE "^($VOLATEIS)=" "$1.cru" > "$1"
}

# estado rápido: o contador CUMULATIVO de escritas (inserções, alterações e
# exclusões) das tabelas do retrato. Decide se o roteiro já escreveu sem
# atrasar o sinal (o retrato inteiro leva segundos e um roteiro curto termina
# nesse meio-tempo); cumulativo porque contagens voltam ao valor de antes
# quando o roteiro cria e apaga (a foto cria a conta e a exclui). A
# estatística chega com até ~1 s de atraso: na dúvida, "sem estado" e repete;
# esgotado, falha inconclusiva, nunca verde.
# O contador é do banco inteiro: para a escrita ser do roteiro, (1) o banco
# tem de estar QUIETO (contador parado por 3 s) logo antes de lançá-lo, senão
# a tentativa é falha, nunca verde; e (2) no sinal tem de haver sessão de
# execução de prova (nome com o token de 12 hex) aberta desde o início dele.
# Resta a brecha de uma escrita alheia começar
# nos segundos do preparo; a trava do CI, tomada por quem chama, a reduz.
estado_rapido() {
  echo "select sum(n_tup_ins + n_tup_upd + n_tup_del) from pg_stat_all_tables
         where schemaname in ('public', 'private', 'auth', 'storage', 'vault', 'cron')
           and schemaname || '.' || relname !~ '^($VOLATEIS)\$'" | db 2>/dev/null
}

# banco quieto: o contador de escritas parado por 3 s; até 10 tentativas.
# Imprime a última leitura (o ponto de partida do roteiro).
banco_quieto() {
  local i a b
  for i in 1 2 3 4 5 6 7 8 9 10; do
    a=$(estado_rapido); sleep 3; b=$(estado_rapido)
    if [ -n "$a" ] && [ "$a" = "$b" ]; then echo "$b"; return 0; fi
  done
  return 1
}

# retrato que só desiste depois de 5 falhas seguidas da consulta
retrato_firme() {
  local i
  for i in 1 2 3 4 5; do retrato "$1" && return 0; sleep 5; done
  return 1
}

# compara com o retrato de antes; reconfere 4 vezes; imprime a diferença
sobras() {
  local antes=$1 i
  rm -f "$TMP/depois" "$TMP/depois.cru"
  for i in 1 2 3 4; do
    if retrato_firme "$TMP/depois" && diff -q "$antes" "$TMP/depois" > /dev/null; then return 0; fi
    [ "$i" -lt 4 ] && sleep 10
  done
  [ -s "$TMP/depois" ] || { echo "o retrato do banco não saiu (consulta falhando)"; return 1; }
  diff "$antes" "$TMP/depois" | grep '^[<>]' | head -20
  return 1
}

# sessões de cliente locais (docker exec psql, sem endereço de rede) abertas
# desde $1 (instante do banco); exclui a própria consulta. Consulta que falha
# responde "?" (não quiescente), nunca vazio.
sessoes_desde() {
  local s
  s=$(echo "select coalesce(string_agg(application_name || ' (pid ' || pid || ')', '; '), '')
          from pg_stat_activity
         where backend_type = 'client backend' and client_addr is null
           and pid <> pg_backend_pid() and backend_start >= '$1'::timestamptz;
        select 'fim'" | db 2>/dev/null) || { echo "? (consulta falhou)"; return; }
  case "$s" in *fim) ;; *) echo "? (consulta incompleta)"; return ;; esac
  printf '%s' "${s%fim}" | tr -d '\n'
}

# sessões DE EXECUÇÃO DE PROVA abertas desde $1: todo roteiro nomeia as
# sessões com o token de 12 hex da execução (<prefixo>-<token>-... na lib,
# foto-corrida-<id>-... na foto); uma sessão local qualquer não conta
sessao_de_roteiro_desde() {
  echo "select count(*) from pg_stat_activity
         where backend_type = 'client backend' and client_addr is null
           and application_name ~ '-[0-9a-f]{12}(-|$)'
           and backend_start >= '$1'::timestamptz" | db 2>/dev/null
}

# processos vivos do grupo $1. Linux/macOS: ps -o pid,pgid; Git Bash/MSYS (sem
# -o): a coluna PGID achada pelo cabeçalho. Formato desconhecido responde "?"
# (não quiescente), nunca vazio.
processos_do_grupo() {
  local lista
  if lista=$(ps -eo pid=,pgid= 2>/dev/null) && [ -n "$lista" ]; then
    printf '%s\n' "$lista" | awk -v g="$1" '$2 == g { printf "%s ", $1 }'
    return
  fi
  ps 2>/dev/null | awk -v g="$1" '
    NR == 1 { for (i = 1; i <= NF; i++) if ($i == "PGID") c = i; if (!c) { print "?"; exit } next }
    $c == g { printf "%s ", $1 }'
}

# quiescência: espera (até 120 s) o grupo local e as sessões locais abertas
# desde $2 sumirem; imprime o que ficou e devolve 1 se algo continuar vivo
quiescente() {
  local grupo=$1 desde=$2 n=0 procs sess
  while :; do
    procs=$(processos_do_grupo "$grupo")
    sess=$(sessoes_desde "$desde")
    [ -z "${procs// /}" ] && [ -z "$sess" ] && return 0
    n=$((n + 1))
    if [ "$n" -ge 24 ]; then
      echo "processos: ${procs:-nenhum}; sessões: ${sess:-nenhuma}"
      return 1
    fi
    sleep 5
  done
}

# --limpar do roteiro com prazo (30 min, como no test:db-local)
limpar_r() { timeout --kill-after=60 1800 sh "$r" --limpar "$@"; }

# espera o processo sair (até $2 s); devolve 0 se saiu
esperar_sair() {
  local pid=$1 limite=$2 n=0
  while kill -0 "$pid" 2>/dev/null; do
    n=$((n + 1))
    [ "$n" -ge "$limite" ] && return 1
    sleep 1
  done
  return 0
}

if [ "$#" -gt 0 ]; then
  ROTEIROS="$*"
else
  ROTEIROS=$(git ls-files 'tests/sql/*-concorrencia.sh' 'tests/sql/*-corrida.sh' | sort) || ROTEIROS=
fi
[ -n "${ROTEIROS// /}" ] || { echo "FALHA  nenhum roteiro para provar (git ls-files vazio ou falhou)"; exit 1; }
if [ "$#" -eq 0 ]; then
  for f in $(git ls-files --others --exclude-standard 'tests/sql/*-concorrencia.sh' 'tests/sql/*-corrida.sh'); do
    echo "AVISO  $f não é versionado: fica fora desta prova"
  done
fi

# encurta a espera: metade acima de 6 s; abaixo, 1 s por vez (roteiro curto
# tem janela estreita entre criar estado e terminar)
encurtar() { if [ "$espera" -gt 6 ]; then espera=$((espera / 2)); else espera=$((espera - 1)); fi; }

FALHAS=0
falha() { echo "FALHA  $*"; FALHAS=$((FALHAS + 1)); }

for r in $ROTEIROS; do
  for modo in $MODOS; do
    espera=$ESPERA
    tentativa=0
    while :; do
      tentativa=$((tentativa + 1))
      nome="$(basename "$r") [$modo após ${espera}s]"
      if [ "$tentativa" -gt 12 ] || [ "$espera" -lt 2 ]; then
        falha "$nome: nenhuma tentativa pegou o roteiro no meio; inconclusivo"
        continue 2
      fi
      if ! limpar_r > "$TMP/pre.out" 2>&1; then
        falha "$nome: a limpeza prévia recusou ($(tail -1 "$TMP/pre.out"))"
        continue 2
      fi
      if ! retrato_firme "$TMP/antes"; then
        falha "$nome: o retrato do banco não saiu"
        continue 2
      fi
      if ! e0=$(banco_quieto); then
        falha "$nome: o banco não ficou quieto (escrita alheia contínua): a prova não vale aqui"
        continue 2
      fi
      desde=$(echo "select clock_timestamp()" | db)
      if [ -z "$desde" ]; then
        falha "$nome: não consegui o instante de início no banco"
        continue 2
      fi
      sh "$r" > "$TMP/run.out" 2>&1 &
      pid=$!
      sleep "$espera"
      if ! kill -0 "$pid" 2>/dev/null; then
        # terminou antes do sinal: nada foi interrompido, não prova nada
        wait "$pid"; st=$?; pid=
        limpar_r > /dev/null 2>&1
        echo "...    $nome: terminou antes do sinal (saída $st); repetindo mais cedo"
        encurtar
        continue
      fi
      # estado criado? (o sinal no preparo não exercitaria limpeza nenhuma)
      e1=$(estado_rapido)
      ns=$(sessao_de_roteiro_desde "$desde")
      if [ -z "$e1" ] || [ "$e0" = "$e1" ] || [ "${ns:-0}" = 0 ]; then
        # cedo demais: deixa terminar (até 30 min), limpa e repete mais tarde
        esperar_sair "$pid" 1800 || kill -KILL -- "-$pid" 2>/dev/null
        wait "$pid"; pid=
        limpar_r > /dev/null 2>&1
        echo "...    $nome: sem estado criado no banco no instante do sinal; repetindo 1 s mais tarde"
        espera=$((espera + 1))
        continue
      fi
      if [ "$modo" = "KILL" ]; then
        # o grupo inteiro: o sh e os psql/docker exec de fundo; o trap não roda
        kill -KILL -- "-$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
        grupo=$pid; pid=
        break
      fi
      kill -0 "$pid" 2>/dev/null && kill -TERM "$pid" 2>/dev/null
      if [ "$modo" = "TERM2" ]; then
        n=0
        while [ "$n" -lt 30 ] && kill -0 "$pid" 2>/dev/null; do
          sleep 1; kill -TERM "$pid" 2>/dev/null; n=$((n + 1))
        done
      fi
      if ! esperar_sair "$pid" 300; then
        falha "$nome: o roteiro não saiu em 5 min depois do TERM"
        kill -KILL -- "-$pid" 2>/dev/null
        wait "$pid"; pid=
        limpar_r > /dev/null 2>&1
        continue 2
      fi
      wait "$pid"; st=$?
      grupo=$pid; pid=
      [ "$st" = 130 ] && break
      if [ "$st" = 0 ]; then
        # o TERM caiu já na limpeza final (que o ignora) OU foi ignorado no
        # meio: não prova nada. Repete mais cedo; um roteiro que ignore o sinal
        # sempre sai 0 e esgota as tentativas: falha, nunca verde.
        limpar_r > /dev/null 2>&1
        echo "...    $nome: saída 0 depois do TERM (caiu na limpeza final ou foi ignorado); repetindo mais cedo"
        encurtar
        continue
      fi
      falha "$nome: saída $st depois do TERM (esperava 130): $(tail -3 "$TMP/run.out" | tr '\n' ' ')"
      limpar_r > /dev/null 2>&1
      continue 2
    done

    if [ "$modo" = "TERM" ] || [ "$modo" = "TERM2" ]; then
      oque="o trap"
    else
      if ! limpar_r > "$TMP/limpar.out" 2>&1; then
        sleep 60
        if ! limpar_r > "$TMP/limpar.out" 2>&1; then
          falha "$nome: o --limpar recusou ou falhou ($(tail -1 "$TMP/limpar.out"))"
          continue
        fi
      fi
      oque="o --limpar"
    fi

    if ! q=$(quiescente "$grupo" "$desde"); then
      falha "$nome: sobrou processo ou sessão depois de $oque: $q"
      kill -KILL -- "-$grupo" 2>/dev/null
      limpar_r > /dev/null 2>&1
      continue
    fi
    if ! s=$(sobras "$TMP/antes"); then
      falha "$nome: $oque deixou sobra:"; echo "$s" | sed 's/^/         /'
      limpar_r > /dev/null 2>&1
      continue
    fi
    # conferência final atrasada: escrita tardia de algum órfão
    sleep 30
    if ! s=$(sobras "$TMP/antes"); then
      falha "$nome: sobra apareceu 30 s depois de $oque:"; echo "$s" | sed 's/^/         /'
      limpar_r > /dev/null 2>&1
      continue
    fi
    echo "OK     $nome: $oque limpou tudo; sem processo nem sessão órfã"
  done
done
echo "roteiros com falha: $FALHAS"
[ "$FALHAS" -eq 0 ]
