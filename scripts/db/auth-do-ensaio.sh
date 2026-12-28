#!/bin/sh
# Funções das provas que falam com o Auth do ensaio-descartavel (ENSAIO_PROVA_COM_AUTH). É lido pelas provas, não roda sozinho.
export MSYS_NO_PATHCONV=1
FALHAS=0
ok() { echo "ok: $1"; }
falha() { echo "FALHOU: $1"; FALHAS=$((FALHAS + 1)); }
confere() { if [ "$2" = "$3" ]; then ok "$1"; else falha "$1 (queria $3, veio $2)"; fi; }
db() { docker exec -i "$BRIZU_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres; }
# auth <método> <caminho> <token> <corpo>: guarda a resposta em $CORPO e o código em $CODIGO
auth() {
  RESPOSTA=$(printf '%s' "$4" | docker exec -i -e T="$3" "$BRIZU_DB_CONTAINER" sh -c \
    'curl -s -m 20 -X "$0" -H "Authorization: Bearer $T" -H "Content-Type: application/json" --data-binary @- -w "\n%{http_code}" "http://127.0.0.1:9999$1"' \
    "$1" "$2")
  CODIGO=$(printf '%s' "$RESPOSTA" | tail -n 1)
  CORPO=$(printf '%s' "$RESPOSTA" | sed '$d')
}
campo() { printf '%s' "$CORPO" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{let v;try{v=JSON.parse(t)}catch{}for(const c of process.argv[1].split("."))v=v?.[c];process.stdout.write(String(v??""))})' "$1"; }
claim() { printf '%s' "$1" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const c=JSON.parse(Buffer.from(t.split(".")[1],"base64url"));process.stdout.write(typeof c[process.argv[1]]==="object"?JSON.stringify(c[process.argv[1]]):String(c[process.argv[1]]??""))})' "$2"; }

# a chave de serviço é assinada com o segredo sorteado do ensaio, lido de dentro do contêiner e nunca mostrado
SERVICO=$(docker exec "$BRIZU_AUTH_CONTAINER" sh -c 'printf %s "$GOTRUE_JWT_SECRET"' | node -e '
  const c=require("crypto");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const b=o=>Buffer.from(JSON.stringify(o)).toString("base64url"),n=Math.floor(Date.now()/1000);
    const t=b({alg:"HS256",typ:"JWT"})+"."+b({role:"service_role",aud:"authenticated",iat:n,exp:n+3600});
    process.stdout.write(t+"."+c.createHmac("sha256",s).update(t).digest("base64url"))})')
SENHA=$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')Aa1
