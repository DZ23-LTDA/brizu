#!/bin/sh
# Prova de que scripts/deploy/conferir-super-admin.sql REPROVA o super_admin sem segundo fator e
# aprova o que tem (R64-A). Cada caso roda numa transação e é desfeito.
# Rodar: sh tests/sql/super-admin-sem-fator.sh
set -eu
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."
. scripts/db/alvo-do-banco.sh
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
if [ "${1:-}" = "--limpar" ]; then echo "limpo: super admin sem fator (nada fica gravado)"; exit 0; fi

# $1 = sem | pendente | telefone | verificado
caso() {
  {
    echo "BEGIN;"
    echo "DELETE FROM public.user_roles WHERE role::text = 'super_admin';"
    echo "CREATE TEMP TABLE pessoa ON COMMIT DROP AS SELECT gen_random_uuid() AS id;"
    echo "INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at) SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', id || '@prova.invalid', now() FROM pessoa;"
    echo "INSERT INTO public.user_roles (user_id, role) SELECT id, 'super_admin' FROM pessoa;"
    case "$1" in
      pendente) echo "INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) SELECT gen_random_uuid(), id, 'totp', 'unverified', now(), now() FROM pessoa;" ;;
      telefone) echo "INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) SELECT gen_random_uuid(), id, 'phone', 'verified', now(), now() FROM pessoa;" ;;
      verificado) echo "INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at) SELECT gen_random_uuid(), id, 'totp', 'verified', now(), now() FROM pessoa;" ;;
    esac
    cat scripts/deploy/conferir-super-admin.sql
    echo "ROLLBACK;"
  } | docker exec -i "$CT" psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q 2>&1
}
for c in sem pendente telefone; do
  if R=$(caso "$c"); then echo "FALHOU: o caso '$c' passou"; echo "$R" | tail -3; exit 1; fi
  echo "$R" | grep -q "REPROVADO: super_admin sem segundo fator" || { echo "FALHOU: '$c' caiu por outro motivo"; echo "$R" | tail -3; exit 1; }
done
R=$(caso verificado) || { echo "FALHOU: com o fator verificado deveria aprovar"; echo "$R" | tail -3; exit 1; }
echo "$R" | grep -q "ok: 1 super_admin" || { echo "FALHOU: sem a linha de aprovação"; echo "$R" | tail -3; exit 1; }
# a dona sem fator não fica trancada: sem o segundo fator ela lê o próprio papel (a tela de ativar depende disso),
# mas o papel ainda não dá poder nenhum
R=$({
  echo "BEGIN;"
  echo "CREATE TEMP TABLE pessoa ON COMMIT DROP AS SELECT gen_random_uuid() AS id;"
  echo "INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at) SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', id || '@prova.invalid', now() FROM pessoa;"
  echo "INSERT INTO public.user_roles (user_id, role) SELECT id, 'super_admin' FROM pessoa;"
  echo "SELECT set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', id, 'aal', 'aal1')::text, true) IS NOT NULL FROM pessoa;"
  # como a API entra: has_role libera a conexão direta do administrador do banco
  echo "SET LOCAL SESSION AUTHORIZATION authenticator;"
  echo "SET LOCAL ROLE authenticated;"
  echo "SELECT 'le=' || (SELECT count(*) FROM public.user_roles WHERE user_id = auth.uid() AND role::text = 'super_admin') || ' poder=' || public.has_role(auth.uid(), 'super_admin');"
  echo "ROLLBACK;"
} | docker exec -i "$CT" psql -X -At -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q 2>&1) || { echo "FALHOU: leitura do próprio papel"; echo "$R" | tail -3; exit 1; }
echo "$R" | grep -q "le=1 poder=false" || { echo "FALHOU: a dona sem fator ficaria trancada, ou já teria poder"; echo "$R" | tail -3; exit 1; }
echo "ok: super admin sem segundo fator reprova o deploy, e a dona sem fator chega à tela de ativar"
