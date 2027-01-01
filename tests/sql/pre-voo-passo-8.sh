#!/bin/sh
# Prova do passo 8 do pré-voo (docs/deploy/pre-voo-migracoes.sql): a regra que
# ele copia da forma canônica dá as MESMAS contagens que as funções do banco
# (private.brizu_cadastro_fone_nacional e private.brizu_fone_nacional_valido),
# com números de 8, 9, 10 e 11 dígitos, com e sem 55, o nono dígito (R49), o
# estrangeiro com "+" e a ficha sem dígito.
# O passo é lido do próprio arquivo e roda inteiro, numa transação desfeita no
# fim (ROLLBACK): nada fica gravado, e o --limpar não tem o que apagar.
# Rodar: sh tests/sql/pre-voo-passo-8.sh
# O contêiner é OBRIGATÓRIO (falha fechado antes de tocar em qualquer banco):
# o test-db-local define BRIZU_DB_CONTAINER; à mão, aponte para o banco
# descartável (BRIZU_DB_CONTAINER, BRIZU_DB_NOME, BRIZU_DB_HOST).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
NOME="${BRIZU_DB_NOME:-postgres}"
HOST="${BRIZU_DB_HOST:+-h $BRIZU_DB_HOST}"
if [ "${1:-}" = "--limpar" ]; then
  echo "limpo: passo 8 do pré-voo (a prova roda numa transação desfeita)"
  exit 0
fi
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
PRE_VOO="$RAIZ/docs/deploy/pre-voo-migracoes.sql"
# o passo 8: do cabeçalho "-- 8)" até o cabeçalho do passo seguinte, qualquer
# que seja o número dele, sem o ";" do fim (o passo é um único select)
PASSO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 8\) /)} p' "$PRE_VOO" | sed 's/;[[:space:]]*$//')
[ -n "$PASSO" ] || { echo "FALHOU: passo 8 não encontrado em $PRE_VOO"; exit 1; }
LOJA=c2000000-0000-4000-8000-000000002908
DONA=c2000000-0000-4000-8000-000000002909

# shellcheck disable=SC2086
SAIDA=$({
  cat <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email) values ('$DONA', 'pre-voo-passo-8@teste.invalid');
insert into public.shops (ramos, id, owner_id, name, slug, trial_ends_at)
values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Prova passo 8', 'prova-pre-voo-passo-8', now() + interval '10 days');
-- as cópias do mesmo número entram marcadas (o índice único ignora as marcadas)
insert into public.clients (shop_id, name, phone, telefone_em_conciliacao) values
  ('$LOJA', 'celular 11 dígitos', '11991234567', false),
  ('$LOJA', 'o mesmo sem o 9 (10 dígitos)', '1191234567', true),
  ('$LOJA', 'o mesmo com 55', '5511991234567', true),
  ('$LOJA', 'o mesmo com 55 sem o 9', '551191234567', true),
  ('$LOJA', 'o mesmo com +55', '+55 11 99123-4567', true),
  ('$LOJA', 'fixo 10 dígitos', '1133334444', false),
  ('$LOJA', 'o fixo com 55', '551133334444', true),
  ('$LOJA', 'rádio antigo (7) sem o 9', '2171234567', false),
  ('$LOJA', 'começa em 6 sem o 9', '4161234567', false),
  ('$LOJA', 'começa em 8 sem o 9', '3181234567', false),
  ('$LOJA', '8 dígitos sem DDD', '91234567', false),
  ('$LOJA', '9 dígitos sem DDD', '991234567', false),
  ('$LOJA', 'estrangeiro', '+7 999 123 4567', false),
  ('$LOJA', 'estrangeiro com forma de 11 dígitos', '+1 799 123 4567', false),
  ('$LOJA', 'sem dígito', 'sem número', false),
  ('$LOJA', 'vazio', '', false);
set local session_replication_role = origin;
create temp view passo_8 as
SQL
  printf '%s\n' "$PASSO"
  cat <<SQL
;
-- o esperado, pelas funções do banco (a regra das migrações aplicadas)
with f as (
  select c.shop_id, c.phone,
         private.brizu_cadastro_fone_nacional(c.phone) as nac,
         btrim(coalesce(c.phone, '')) like '+%'
           and regexp_replace(c.phone, '[^0-9]', '', 'g') !~ '^55' as estrangeiro,
         private.brizu_fone_nacional_valido(c.phone) as valido
    from public.clients c
   where c.shop_id = '$LOJA'
),
g as (
  select nac, count(*) as n from f where valido group by nac having count(*) > 1
),
esperado as (
  select count(*) as fichas,
         count(*) filter (where f.valido and f.phone is distinct from f.nac) as fora_da_forma,
         count(*) filter (where f.nac is null) as sem_digito,
         count(*) filter (where f.estrangeiro) as estrangeiro,
         count(*) filter (where f.nac is not null and not f.valido) as fora_do_padrao,
         count(*) filter (where not f.valido) as listadas_invalido,
         (select count(*) from g) as grupos_duplicados,
         (select coalesce(sum(g.n - 1), 0) from g) as fichas_marcadas
    from f
)
select 'esperado|' || row(e.*)::text from esperado e;
select 'passo8|' || coalesce((select row(p.fichas, p.fora_da_forma, p.sem_digito, p.estrangeiro,
                                         p.fora_do_padrao, p.listadas_invalido,
                                         p.grupos_duplicados, p.fichas_marcadas)::text
                                from passo_8 p where p.shop_id = '$LOJA'), 'sem linha');
rollback;
SQL
} | docker exec -i "$CT" psql -X -q -U supabase_admin $HOST -d "$NOME" -At -v ON_ERROR_STOP=1)
ESPERADO=$(printf '%s\n' "$SAIDA" | sed -n 's/^esperado|//p')
OBTIDO=$(printf '%s\n' "$SAIDA" | sed -n 's/^passo8|//p')
[ -n "$ESPERADO" ] || { echo "FALHOU: sem o esperado. Saída: $SAIDA"; exit 1; }
# o esperado de referência desta massa (fichas, fora_da_forma, sem_digito,
# estrangeiro, fora_do_padrao, listadas_invalido, grupos_duplicados,
# fichas_marcadas): 16 fichas; 2 grupos (o celular em 5 formas, o fixo em 2)
[ "$ESPERADO" = "(16,8,2,2,4,6,2,5)" ] || {
  echo "FALHOU: as funções do banco deram '$ESPERADO', a massa espera (16,8,2,2,4,6,2,5)"; exit 1; }
[ "$OBTIDO" = "$ESPERADO" ] || {
  echo "FALHOU: passo 8 do pré-voo deu '$OBTIDO', as funções do banco dão '$ESPERADO'"; exit 1; }
echo "OK: passo 8 do pré-voo conta igual às funções da forma canônica ($OBTIDO)"
