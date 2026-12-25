#!/usr/bin/env bash
# e2e da confirmação do agendamento (jornada J1 do G0-E2E: o visitante agenda pelo
# /agendar e a confirmação sai por WhatsApp) contra um banco LOCAL: o do PC ou o
# descartável do CI (job banco-descartavel). Nunca contra produção, e nunca contra
# o WhatsApp de verdade: a loja aponta para a Evolution SIMULADA.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/confirmacao-do-agendamento-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local; zera
#    os contadores de reserva do acesso local (como o e2e do agendamento);
# 2. aplica tests/e2e/fixtures/confirmacao-do-agendamento.sql (IDs fixos
#    e3f00000-…; recusa se já existirem), com a loja ligada à instância simulada
#    "dz23_e3f000000000400080000000". O token da execução vai no nome da loja;
# 3. roda tests/e2e/confirmacao-do-agendamento.spec.ts (desktop): o visitante
#    agenda o 1º dia-alvo (hoje + 2) às 10:00 com nome e telefone;
# 4. confere no banco o agendamento DESTE pedido (loja, 10:00 do dia-alvo, cliente
#    com o telefone digitado) e que nada saiu ainda para esse telefone;
# 5. chama a rotina barber-reminders com o segredo do cron (POST) e confere na
#    Evolution simulada EXATAMENTE uma mensagem de texto a esse telefone, pela
#    instância da loja, citando a loja e as 10:00, e o agendamento com
#    confirmation_sent_at; chama a rotina de novo e confere que não saiu outra;
# 6. remove tudo pelos IDs fixos (scripts/e2e/remover-confirmacao-do-agendamento.sql),
#    no PC e no CI, mesmo se o teste falhar; só remove a loja com o token desta
#    execução; falha da remoção não é engolida.
#
# Do passo 2 ao fim, a rotina agendada brizu-lembretes (migração
# 20261124002850, a cada 15 min, a mesma rota barber-reminders) fica PAUSADA:
# se o pg_cron a disparasse no meio, a confirmação sairia antes do passo 4 e o
# teste falharia de vez em quando. A pausa é devolvida no fim, também na falha.
# Se o processo morrer sem rodar o trap (kill -9, fim do tempo do job), a
# rotina fica pausada: no CI o banco é descartável; no PC, despause com
#   SELECT cron.alter_job(jobid, active := true) FROM cron.job WHERE jobname = 'brizu-lembretes';
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY (o mesmo contrato dos outros executores),
# CRON_SECRET (o do app) e EVOLUTION_SIMULADA_LOG (o arquivo da Evolution
# simulada que o app usa), obrigatórias;
# SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT (padrão
# "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login do spec é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
: "${CRON_SECRET:?CRON_SECRET é obrigatória (a rotina de confirmação pede o segredo do cron)}"
: "${EVOLUTION_SIMULADA_LOG:?EVOLUTION_SIMULADA_LOG é obrigatória (o registro da Evolution simulada)}"
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-confirmacao-do-agendamento.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da confirmação em andamento ($TRAVA)" >&2
  echo "Se nenhuma estiver rodando (sobra de execução interrompida): rmdir \"$TRAVA\"" >&2
  exit 1
}
trap 'rmdir "$TRAVA" 2> /dev/null || true' EXIT

# as sessões levam a marca da trava: o auxiliar as encerra antes de soltá-la
psql_db() { docker exec -i -e PGAPPNAME="$BRIZU_TRAVA_DO_BANCO-sql" "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

for url in "$E2E_BASE_URL" "$E2E_SUPABASE_URL"; do
  node -e '
    const u = new URL(process.argv[1]);
    const ok = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
      && u.username === "" && u.password === "";
    if (!ok) { console.error("recusado: " + process.argv[1] + " não é loopback"); process.exit(1); }
  ' "$url"
done

marcas=$(psql_db <<'SQL'
SELECT (to_regclass('private.ambiente_local') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)))::text;
SQL
)
[ "$marcas" = "true" ] || { echo "recusado: banco sem as marcas de banco local" >&2; exit 1; }

# o limite é de 10 reservas por IP e hora: só os contadores do acesso local (sem
# proxy o IP é "unknown"), como no e2e do agendamento
psql_db <<'SQL'
DELETE FROM public.rate_limit_buckets
 WHERE key IN ('public_booking:unknown', 'public_booking:127.0.0.1', 'public_booking:::1',
               'public_booking_captcha:unknown', 'public_booking_captcha:127.0.0.1',
               'public_booking_captcha:::1');
SQL

TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
[[ "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "token da execução inválido" >&2; exit 1; }

# a remoção roda desde o momento em que a fixture PODE ter entrado (TENTOU=1),
# mesmo que a resposta dela se perca depois do commit; só apaga o que é DESTA
# execução (o token vai no nome da loja)
TENTOU=0
# 1 = esta execução pausou a rotina brizu-lembretes e tem de despausar no fim
PAUSOU=0
# arquivos temporários desta execução (apagados também na falha)
RESULTADO=""
CORPO_ROTINA=""
CABECALHO_CRON=""
limpar() {
  local status=$?
  # só os que existem: rm com operando vazio falha, e o trap não pode parar antes da remoção
  for f in "$RESULTADO" "$CORPO_ROTINA" "$CABECALHO_CRON"; do
    if [ -n "$f" ]; then rm -f "$f" || true; fi
  done
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-confirmacao-do-agendamento.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da confirmação ficaram no banco; remova com scripts/e2e/remover-confirmacao-do-agendamento.sql" >&2
      status=1
    fi
  fi
  if [ "$PAUSOU" = "1" ]; then
    if ! psql_db -c "SELECT cron.alter_job(jobid, active := true) FROM cron.job WHERE jobname = 'brizu-lembretes'" > /dev/null; then
      echo "ERRO: a rotina brizu-lembretes ficou pausada; rode: SELECT cron.alter_job(jobid, active := true) FROM cron.job WHERE jobname = 'brizu-lembretes';" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

# a rotina percorre TODAS as lojas e só age sobre agendamentos FUTUROS
# (confirmação, lembretes de 24 h e 2 h, lembretes configurados): uma outra loja
# com instância do WhatsApp e agendamento futuro receberia mensagens (pela
# Evolution simulada) e ficaria marcada. Sem agendamento futuro, a rotina não a toca.
outras=$(psql_db -c "SELECT count(DISTINCT s.id) FROM public.shops s
                      JOIN public.appointments a ON a.shop_id = s.id
                     WHERE s.whatsapp_instance_name IS NOT NULL
                       AND s.id <> 'e3f00000-0000-4000-8000-0000000000a0'
                       AND a.starts_at > now()")
[ "$outras" = "0" ] || { echo "recusado: $outras outra(s) loja(s) com instância do WhatsApp têm agendamento futuro; a rotina mandaria mensagem por elas" >&2; exit 1; }

DIA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2)::text")
[[ "$DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $DIA" >&2; exit 1; }
# um telefone por execução (sobra de outra execução não confunde a contagem), com
# DDD 23: válido no formato, mas inexistente no Brasil. Mesmo com o app apontado
# por engano para uma Evolution real, a confirmação não chega a pessoa nenhuma (e
# a instância "dz23_e3f000000000400080000000" da fixture não existe fora da simulada).
TELEFONE="2397$(node -e 'process.stdout.write(String(require("crypto").randomInt(1000000, 9999999)))')"
NUMERO="55$TELEFONE"
RESULTADO="$(mktemp)"

# pausa só a rotina que está ativa (banco sem a 20261124002850: nada a pausar);
# PAUSOU antes do comando, para o trap devolver mesmo se a resposta se perder
ativa=$(psql_db -c "SELECT count(*) FROM cron.job WHERE jobname = 'brizu-lembretes' AND active")
if [ "$ativa" != "0" ]; then
  PAUSOU=1
  psql_db -c "SELECT cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'brizu-lembretes'" > /dev/null
fi
# uma execução que já começou antes da pausa ainda pode estar na rota: a
# chamada do pg_net tem limite de 55 s, então espera até a última execução ter
# começado há mais de 60 s (ou nunca ter havido uma) antes de criar a fixture
livre=""
for _ in $(seq 1 15); do
  livre=$(psql_db -c "SELECT coalesce(max(d.start_time) < now() - interval '60 seconds', true)
                        FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
                       WHERE j.jobname = 'brizu-lembretes'")
  [ "$livre" = "t" ] && break
  sleep 5
done
[ "$livre" = "t" ] || { echo "recusado: a rotina brizu-lembretes ainda pode estar rodando" >&2; exit 1; }

TENTOU=1
{
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  cat "$RAIZ/tests/e2e/fixtures/confirmacao-do-agendamento.sql"
} | psql_db

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_CONFIRMACAO_TOKEN="$TOKEN" E2E_CONFIRMACAO_DIA="$DIA" E2E_CONFIRMACAO_TELEFONE="$TELEFONE"
export E2E_RESULTADO="$RESULTADO"

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/confirmacao-do-agendamento.spec.ts --project=desktop-chromium --retries=0 --reporter=list --grep "o visitante agenda"

ID=$(node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(String(r.appointment_id ?? ""))' "$RESULTADO")
[[ "$ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "o spec não devolveu o id do agendamento" >&2; exit 1; }

# o agendamento DESTE pedido: na loja da fixture, 10:00 do dia-alvo, cliente com o telefone digitado
gravado=$(psql_db -v id="$ID" <<'SQL'
SELECT a.shop_id || '|' || to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI')
       || '|' || regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')
  FROM public.appointments a LEFT JOIN public.clients c ON c.id = a.client_id
 WHERE a.id = :'id';
SQL
)
fone_gravado="${gravado##*|}"
fone_gravado="${fone_gravado#55}"
if [ "${gravado%|*}" != "e3f00000-0000-4000-8000-0000000000a0|$DIA 10:00" ] || [ "$fone_gravado" != "$TELEFONE" ]; then
  echo "agendamento gravado diferente do esperado: $gravado" >&2
  exit 1
fi

# mensagens de texto da Evolution simulada para este número: instância e texto
mensagens() {
  NUMERO="$NUMERO" node -e '
    const fs = require("fs");
    // a simulada só cria o registro no primeiro envio: sem arquivo, nenhuma mensagem
    const texto = fs.existsSync(process.argv[1]) ? fs.readFileSync(process.argv[1], "utf8") : "";
    const linhas = texto.split("\n").filter(Boolean);
    // uma linha truncada (a simulada morta no meio de uma gravação) não derruba a leitura
    const lidas = linhas.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const minhas = lidas.filter((r) => r.tipo === "texto" && r.numero === process.env.NUMERO);
    process.stdout.write(JSON.stringify(minhas));
  ' "$EVOLUTION_SIMULADA_LOG"
}
antes=$(mensagens)
# só a contagem vai para a saída: o texto pode trazer link de horário (credencial)
[ "$antes" = "[]" ] || { echo "já havia mensagem para o número antes da rotina" >&2; exit 1; }

# o corpo da resposta vai para um arquivo temporário (o curl do Windows não tem
# /dev/null); o segredo do cron vai num arquivo de cabeçalho só do dono, nunca nos
# argumentos do processo
CORPO_ROTINA="$(mktemp)"
CABECALHO_CRON="$(mktemp)"
chmod 600 "$CABECALHO_CRON"
printf 'x-cron-secret: %s\n' "$CRON_SECRET" > "$CABECALHO_CRON"
# no Git Bash o "@caminho" não passa pela conversão de caminhos: o curl do Windows
# precisa do caminho nativo
CABECALHO_PARA_CURL="$CABECALHO_CRON"
if command -v cygpath > /dev/null 2>&1; then CABECALHO_PARA_CURL="$(cygpath -m "$CABECALHO_CRON")"; fi
rotina() {
  curl -fsS --max-time 120 -o "$CORPO_ROTINA" -w '%{http_code}' -X POST \
    -H "@$CABECALHO_PARA_CURL" "$E2E_BASE_URL/api/public/hooks/barber-reminders"
}
codigo=$(rotina) || { echo "a rotina barber-reminders falhou" >&2; exit 1; }
[ "$codigo" = "200" ] || { echo "a rotina barber-reminders respondeu $codigo" >&2; exit 1; }

primeira=$(mensagens)
printf '%s' "$primeira" | LOJA="CI E2E Confirmacao $TOKEN" node -e '
  // pela entrada padrão: o texto traz o link do horário (credencial), que não pode
  // aparecer nos argumentos do processo
  const m = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const erros = [];
  if (m.length !== 1) erros.push(`mensagens para o cliente: ${m.length} (esperado 1)`);
  else {
    if (m[0].instancia !== "dz23_e3f000000000400080000000") erros.push(`instância: ${m[0].instancia}`);
    if (!m[0].texto.includes(process.env.LOJA)) erros.push("o texto não cita a loja");
    if (!m[0].texto.includes("10:00")) erros.push("o texto não cita as 10:00");
    // o link seguro do horário, no app de teste (nunca impresso: é credencial)
    const achado = m[0].texto.match(/Ver, remarcar ou cancelar seu horário: (\S+)/);
    if (!achado) erros.push("o texto não traz o link do horário");
    else {
      let u = null;
      try { u = new URL(achado[1]); } catch { erros.push("o link do horário não é uma URL"); }
      if (u && u.origin !== new URL(process.env.E2E_BASE_URL).origin) erros.push("o link do horário não aponta para o app de teste");
      if (u && (u.pathname !== "/horario" || !/^#t=[A-Za-z0-9_-]{20,}$/.test(u.hash))) erros.push("o link do horário não tem a forma /horario#t=<chave>");
    }
  }
  if (erros.length) { console.error("confirmação diferente do esperado: " + erros.join("; ")); process.exit(1); }
'

enviada=$(psql_db -v id="$ID" <<'SQL'
SELECT (confirmation_sent_at IS NOT NULL)::text FROM public.appointments WHERE id = :'id';
SQL
)
[ "$enviada" = "true" ] || { echo "o agendamento não ficou com confirmation_sent_at" >&2; exit 1; }

# de novo: a confirmação já saiu, nada sai outra vez
codigo=$(rotina) || { echo "a 2ª chamada da rotina falhou" >&2; exit 1; }
[ "$codigo" = "200" ] || { echo "a 2ª chamada da rotina respondeu $codigo" >&2; exit 1; }
segunda=$(mensagens)
[ "$segunda" = "$primeira" ] || { echo "a 2ª chamada da rotina mandou outra mensagem ao cliente" >&2; exit 1; }

# o link da mensagem abre o horário certo (segundo teste do spec). O link vai só pelo
# ambiente do Playwright, nunca para a saída
E2E_CONFIRMACAO_LINK=$(printf '%s' "$primeira" | node -e '
  const m = JSON.parse(require("fs").readFileSync(0, "utf8"));
  process.stdout.write(m[0].texto.match(/Ver, remarcar ou cancelar seu horário: (\S+)/)[1]);
')
export E2E_CONFIRMACAO_LINK
# shellcheck disable=SC2086
$PW test tests/e2e/confirmacao-do-agendamento.spec.ts --project=desktop-chromium --retries=0 --reporter=list --grep "o link da confirmação"

echo "e2e da confirmação ok: agendado pelo /agendar, uma confirmação pelo WhatsApp (simulado) com a loja, as 10:00 e o link do horário, que abre o horário certo, e nenhuma repetida"
