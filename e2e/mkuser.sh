#!/bin/bash
# $1=email $2=password  -> prints uid
# Descobre um container do app que esteja RODANDO para ler a service role key.
# Fixar o nome quebra a cada deploy (e quebrou: o container fixo tinha sido parado,
# nenhum usuário era criado e a jornada inteira "falhava" no login).
BEA=${BEA:-$(docker ps --format '{{.Names}}' 2>/dev/null | grep -E '^dz23(-beleza|barber)-v[0-9]+$' | head -1)}
[ -z "$BEA" ] && BEA=$(sudo -n docker ps --format '{{.Names}}' | grep -E '^dz23(-beleza|barber)-v[0-9]+$' | head -1)
SRK=$(sudo -n docker exec "$BEA" printenv SB_SERVICE_ROLE_KEY 2>/dev/null || sudo -n docker exec "$BEA" printenv SUPABASE_SERVICE_ROLE_KEY)
AUTH=https://supabase.dz23barber.com.br/auth/v1
old=$(sudo -n docker exec dz23-supabase-db psql -U supabase_admin -d postgres -At -c "SELECT id FROM auth.users WHERE email='$1';")
[ -n "$old" ] && curl -s -o /dev/null -X DELETE "$AUTH/admin/users/$old" -H "apikey: $SRK" -H "Authorization: Bearer $SRK"
curl -s -X POST "$AUTH/admin/users" -H "apikey: $SRK" -H "Authorization: Bearer $SRK" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$1\",\"password\":\"$2\",\"email_confirm\":true}" | grep -oE '"id":"[0-9a-f-]+"' | head -1 | cut -d'"' -f4
