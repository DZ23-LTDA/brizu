#!/bin/sh
# Teste de concorrência da migração 20261124000800_brizu_feriados (Supabase local).
# Uma "reserva" (conexão A) segura a trava do profissional, como book_appointment_*/
# hold_slot/reschedule fazem; o fechamento do feriado (conexão B) tem de ESPERAR
# essa trava, e não inserir o bloqueio no meio da reserva.
# Rodar: sh tests/sql/brizu-feriados-concorrencia.sh   (apaga os dados no fim)
set -eu
DB="docker exec -i brizu-supabase-db psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"
DONO=00000000-0000-4000-8000-0000000000c1
PROF=00000000-0000-4000-8000-0000000000c2

LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','conc@teste.invalid',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','conc-feriado-teste',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF', :'loja', 'Ana');
SELECT :'loja';
SQL
)

limpar() {
  $DB -c "begin; delete from public.shops where id='$LOJA'; delete from auth.users where id='$DONO'; commit;" >/dev/null
}
trap limpar EXIT

# A: segura a trava do profissional por 4 s
printf "BEGIN;\nSELECT pg_advisory_xact_lock(hashtextextended('%s', 0));\nSELECT pg_sleep(4);\nCOMMIT;\n" "$PROF" | $DB >/dev/null 2>&1 &
sleep 1

FECHAR="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false);
SELECT (SELECT min(x.d) FROM (SELECT public.brizu_feriados_nacionais(y) AS d FROM generate_series(extract(year FROM now())::int, extract(year FROM now())::int + 1) AS y) AS x WHERE x.d > (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1) AS dia \\gset
SET statement_timeout = 'LIMITE';
SELECT public.brizu_definir_feriados_fechados('$LOJA', true, jsonb_build_array(jsonb_build_object(
  'reason','feriado_nacional:' || :'dia','title','T',
  'starts_at',(:'dia'::date)::timestamp AT TIME ZONE 'America/Sao_Paulo',
  'ends_at',(:'dia'::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')));"

# B: com A segurando a trava, o fechamento não pode passar em 1,5 s
if echo "$FECHAR" | sed 's/LIMITE/1500ms/' | $DB >/dev/null 2>&1; then
  echo "FALHOU: fechamento não esperou a trava da reserva"; exit 1
fi
wait
# Depois que A solta, o fechamento passa
N=$(echo "$FECHAR" | sed 's/LIMITE/20s/' | $DB | tail -1)
[ "$N" = "1" ] || { echo "FALHOU: fechamento após soltar a trava devolveu '$N'"; exit 1; }
# Profissional novo durante um fechamento em andamento: tem de esperar (C segura a
# trava da loja como o fechamento faz; o INSERT não pode passar em 1,5 s).
printf "BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('brizu_feriados:%s', 0));
SELECT pg_sleep(4);
COMMIT;
" "$LOJA" | $DB >/dev/null 2>&1 &
sleep 1
if printf "SET statement_timeout = '1500ms';
INSERT INTO public.professionals (shop_id, name) VALUES ('%s', 'Nova');
" "$LOJA" | $DB >/dev/null 2>&1; then
  echo "FALHOU: profissional novo não esperou o fechamento do feriado"; exit 1
fi
wait
printf "INSERT INTO public.professionals (shop_id, name) VALUES ('%s', 'Nova');
" "$LOJA" | $DB >/dev/null

echo "ok: feriados concorrência"
