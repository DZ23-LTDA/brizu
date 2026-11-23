#!/usr/bin/env bash
# DZ23 uptime monitor — checks HTTP targets, emails on state transitions via Resend SMTP.
set -uo pipefail
ENV=/opt/dz23/monitor/monitor.env
STATE=/opt/dz23/monitor/state
LOG=/opt/dz23/monitor/monitor.log
mkdir -p "$STATE"
# shellcheck disable=SC1090
set -a; . "$ENV"; set +a

TARGETS=(
  "barber-health|https://www.dz23barber.com.br/api/public/health|200"
  "barber-home|https://www.dz23barber.com.br/|200"
  "beauty-health|https://dz23beleza.com.br/api/public/health|200"
  "beauty-home|https://dz23beleza.com.br/|200"
)

send_mail() {
  local subject="$1" body="$2"
  local msg; msg=$(printf 'From: %s\nTo: %s\nSubject: %s\nDate: %s\nContent-Type: text/plain; charset=utf-8\n\n%s\n' \
    "$MAIL_FROM" "$ALERT_TO" "$subject" "$(date -R)" "$body")
  printf '%s' "$msg" | curl -s --max-time 30 --url "smtps://${SMTP_HOST}:${SMTP_PORT}" \
    --user "${SMTP_USER}:${SMTP_PASS}" --mail-from "noreply@dz23barber.com.br" \
    --mail-rcpt "$ALERT_TO" --upload-file - >>"$LOG" 2>&1
}

ts=$(date '+%Y-%m-%d %H:%M:%S')
for t in "${TARGETS[@]}"; do
  IFS='|' read -r name url want <<<"$t"
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$url" 2>/dev/null)
  sf="$STATE/$name"
  prev=$(cat "$sf" 2>/dev/null || echo "UP")
  if [ "$code" = "$want" ]; then
    cur=UP
    if [ "$prev" = "DOWN" ]; then
      send_mail "[DZ23] RECUPERADO: $name" "O alvo $name ($url) voltou (HTTP $code) em $ts."
      echo "$ts RECOVER $name $code" >>"$LOG"
    fi
  else
    cur=DOWN
    if [ "$prev" = "UP" ]; then
      send_mail "[DZ23] FORA DO AR: $name" "O alvo $name ($url) está fora do ar (HTTP $code, esperado $want) em $ts."
      echo "$ts DOWN $name got=$code want=$want" >>"$LOG"
    fi
  fi
  echo "$cur" > "$sf"
done
# ---------------------------------------------------------------------------
# Workers agendados. Não basta olhar HTTP: o worker de lembretes do Beleza rodou
# a cada 5 minutos de 23/08 a 26/08 apontando para uma imagem que não existia
# mais (`dz23-blog:runner`), terminava com exit=0 e o systemd reportava sucesso.
# Resultado: 283 execuções perdidas, ZERO lembrete enviado, e nada no radar.
# Agora o script propaga a falha e este bloco alerta na transição de estado.
# ---------------------------------------------------------------------------
UNITS=("dz23-reminders.service" "dz23-backup.service" "dz23-blog@BARBER.service")
for unit in "${UNITS[@]}"; do
  name="unit:${unit%%.service}"
  sf="$STATE/$name"
  prev=$(cat "$sf" 2>/dev/null || echo "UP")
  # is-failed devolve "failed" quando a última execução terminou em erro
  st=$(systemctl is-failed "$unit" 2>/dev/null || true)
  # também conta como falha se a última execução saiu com código != 0
  rc=$(systemctl show -p ExecMainStatus --value "$unit" 2>/dev/null || echo 0)
  if [ "$st" = "failed" ] || { [ -n "$rc" ] && [ "$rc" != "0" ]; }; then
    cur=DOWN
    if [ "$prev" = "UP" ]; then
      send_mail "[DZ23] WORKER FALHANDO: $unit" "A última execução de $unit terminou em erro (status=$st, exit=$rc) em $ts."
      echo "$ts DOWN $name status=$st exit=$rc" >>"$LOG"
    fi
  else
    cur=UP
    if [ "$prev" = "DOWN" ]; then
      send_mail "[DZ23] WORKER RECUPERADO: $unit" "$unit voltou a terminar com sucesso em $ts."
      echo "$ts RECOVER $name" >>"$LOG"
    fi
  fi
  echo "$cur" > "$sf"
done

# ---------------------------------------------------------------------------
# SENTINELA DE STORAGE.
#
# O Storage ficou 100% quebrado a vida inteira do produto — `STORAGE_BACKEND`
# valia "local", valor que o storage-api não conhece, então ele caía no S3 sem
# credencial e TODA subida terminava em 500. Zero arquivos, zero linhas em
# storage.objects. Nada disso aparecia aqui: o monitor só olhava as duas home
# pages, que respondiam 200 o tempo todo.
#
# Esta sentinela sobe um objeto minúsculo, lê de volta e apaga. Se qualquer
# etapa falhar, alerta. É o teste do caminho PERMITIDO — que é justamente o que
# faltava: nos testes de isolamento, "falhou" era o resultado esperado, e por
# isso a falha real passou despercebida.
# ---------------------------------------------------------------------------
storage_canary() {
  local base="https://supabase.dz23barber.com.br/storage/v1/object"
  local caminho="shop-assets/_canary/monitor.txt"
  local corpo="canary $ts"
  local up rd
  up=$(curl -s -o /dev/null -w '%{http_code}' -m 20 -X POST "$base/$caminho" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" \
    -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
    -H "Content-Type: text/plain" -H "x-upsert: true" --data "$corpo" 2>/dev/null)
  [ "$up" = "200" ] || { echo "$up"; return; }
  rd=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$base/$caminho" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" \
    -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" 2>/dev/null)
  curl -s -o /dev/null -m 20 -X DELETE "$base/$caminho" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" \
    -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" 2>/dev/null
  echo "$rd"
}

if [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  sf="$STATE/storage-canary"
  prev=$(cat "$sf" 2>/dev/null || echo "UP")
  code=$(storage_canary)
  if [ "$code" = "200" ]; then
    cur=UP
    if [ "$prev" = "DOWN" ]; then
      send_mail "[DZ23] STORAGE RECUPERADO" "A subida de arquivo voltou a funcionar em $ts."
      echo "$ts RECOVER storage-canary" >>"$LOG"
    fi
  else
    cur=DOWN
    if [ "$prev" = "UP" ]; then
      send_mail "[DZ23] STORAGE FORA DO AR" "A sentinela de Storage falhou (HTTP $code) em $ts. Subida de foto de cliente, antes/depois, mídia de WhatsApp e avatar está quebrada."
      echo "$ts DOWN storage-canary got=$code" >>"$LOG"
    fi
  fi
  echo "$cur" > "$sf"
else
  echo "$ts SKIP storage-canary (SUPABASE_SERVICE_ROLE_KEY ausente no monitor.env)" >>"$LOG"
fi

# keep log bounded
tail -n 2000 "$LOG" > "$LOG.tmp" 2>/dev/null && mv -f "$LOG.tmp" "$LOG" 2>/dev/null || true
