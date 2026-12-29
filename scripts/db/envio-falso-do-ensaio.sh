#!/bin/sh
# Os dois servidores falsos do ensaio com o Auth (ENSAIO_AUTH_COM_ENVIO=1), dentro do contêiner que o ensaio apaga: o hook de SMS e o de
# e-mail. É lido pelas provas, depois do auth-do-ensaio.sh. Nenhuma mensagem sai do contêiner.
# O hook segue a ordem do servidor (src/lib/sms/hook-sms.server.ts), com as funções de verdade do banco: número da própria conta, vez da
# liberação, limites e envio. A assinatura e a reserva da entrega são dos testes dele (tests/unit/auth-sms-hook.test.ts).
db <<'SQL' >/dev/null
CREATE SCHEMA ensaio;
CREATE TABLE ensaio.sms (n bigint GENERATED ALWAYS AS IDENTITY, conta uuid, numero text, codigo text);
CREATE TABLE ensaio.pedidos (n bigint GENERATED ALWAYS AS IDENTITY, conta uuid, numero text, resposta text);
CREATE TABLE ensaio.regra (pergunta boolean NOT NULL);
INSERT INTO ensaio.regra VALUES (true);
CREATE FUNCTION ensaio.hook(_corpo jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_conta constant uuid := (_corpo #>> '{user,id}')::uuid;
  v_numero constant text := _corpo #>> '{sms,phone}';
  v_vez text := 'livre';
  r record;
  v_erro text;
BEGIN
  IF coalesce(_corpo #>> '{user,phone}', '') = v_numero THEN v_erro := '403 login por SMS desligado'; END IF;
  IF v_erro IS NULL AND (SELECT pergunta FROM ensaio.regra) THEN
    v_vez := public.brizu_sms_da_troca(v_conta, v_numero);
    v_erro := CASE v_vez WHEN 'ja_enviado' THEN '409 codigo ja pedido' WHEN 'sem_liberacao' THEN '403 sem liberacao' END;
  END IF;
  IF v_erro IS NULL THEN
    FOR r IN SELECT * FROM (VALUES ('auth-sms:conta:' || v_conta, 3, 600), ('auth-sms:numero:' || v_numero, 3, 600), ('auth-sms:conta-dia:' || v_conta, 10, 86400)) l(chave, limite, janela) LOOP
      SELECT '429 espere ' || c.retry_after INTO v_erro FROM public.rate_limit_check(r.chave, r.limite, r.janela) c WHERE NOT c.allowed;
      EXIT WHEN v_erro IS NOT NULL;
    END LOOP;
  END IF;
  IF v_erro IS NULL THEN INSERT INTO ensaio.sms (conta, numero, codigo) VALUES (v_conta, v_numero, _corpo #>> '{sms,otp}'); END IF;
  INSERT INTO ensaio.pedidos (conta, numero, resposta) VALUES (v_conta, v_numero, coalesce(v_erro, v_vez));
  RETURN CASE WHEN v_erro IS NULL THEN '{}'
              ELSE jsonb_build_object('error', jsonb_build_object('http_code', left(v_erro, 3)::int, 'message', substr(v_erro, 5)))::text END;
END $$;
SQL
docker exec -i "$BRIZU_DB_CONTAINER" sh -c 'mkdir -p /tmp/emails; cat > /tmp/hook.sh; chmod 755 /tmp/hook.sh' <<'HOOK'
#!/bin/sh
tamanho=0
while IFS= read -r linha; do
  linha=$(printf '%s' "$linha" | tr -d '\r')
  [ -n "$linha" ] || break
  case "$linha" in [Cc]ontent-[Ll]ength:*) tamanho=$(printf '%s' "${linha#*:}" | tr -d ' ') ;; esac
done
corpo=$(head -c "$tamanho")
resposta=$(printf "select ensaio.hook(convert_from(decode('%s', 'base64'), 'UTF8')::jsonb)" "$(printf '%s' "$corpo" | base64 | tr -d '\n')" | psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres 2>>/tmp/hook.log)
[ -n "$resposta" ] && estado="200 OK" || { estado="500 Erro"; resposta='{}'; }
printf 'HTTP/1.1 %s\r\nContent-Type: application/json\r\nContent-Length: %s\r\nConnection: close\r\n\r\n%s' "$estado" "$(printf '%s' "$resposta" | wc -c)" "$resposta"
HOOK
docker exec -i "$BRIZU_DB_CONTAINER" sh -c 'cat > /tmp/smtp.sh; chmod 755 /tmp/smtp.sh' <<'SMTP'
#!/bin/sh
diz() { printf '%s\r\n' "$1"; }
diz "220 prova"
while IFS= read -r linha; do
  case "$linha" in
    [Ee][Hh][Ll][Oo]*|[Hh][Ee][Ll][Oo]*) diz "250 prova" ;;
    [Dd][Aa][Tt][Aa]*)
      diz "354 pode mandar"; arquivo=$(mktemp /tmp/emails/chegando.XXXXXX)
      while IFS= read -r linha; do
        linha=$(printf '%s' "$linha" | tr -d '\r'); [ "$linha" != "." ] || break
        printf '%s\n' "$linha" >> "$arquivo"
      done
      mv "$arquivo" "/tmp/emails/$(date +%s)-${arquivo##*.}.txt"; diz "250 recebido" ;;
    [Qq][Uu][Ii][Tt]*) diz "221 tchau"; exit 0 ;;
    *) diz "250 ok" ;;
  esac
done
SMTP
docker exec -d "$BRIZU_DB_CONTAINER" nc -lk -s 127.0.0.1 -p 9998 -e /tmp/hook.sh
docker exec -d "$BRIZU_DB_CONTAINER" nc -lk -s 127.0.0.1 -p 2525 -e /tmp/smtp.sh

quantos_sms() { echo "select count(*) from ensaio.sms where conta = '$CONTA'" | db; }
ultimo_codigo() { echo "select codigo from ensaio.sms where conta = '$CONTA' order by n desc limit 1" | db; }
quantos_emails() { # <para quem>
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'grep -lsiF "To: $0" /tmp/emails/*.txt | wc -l' "$1"
}
link_do_email() { # <para quem>: o endereço que a pessoa abriria, do último e-mail dela
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'f=$(grep -lsiF "To: $0" /tmp/emails/*.txt | xargs -r ls -t | head -n 1); [ -z "$f" ] || cat "$f"' "$1" | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      t=t.replace(/=\r?\n/g,"").replace(/=([0-9A-F]{2})/g,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/&amp;/g,"&");
      process.stdout.write(/https?:\/\/[^\s"<>]*\/verify\?[^\s"<>]+/.exec(t)?.[0]??"")})'
}
abrir_link() { # <endereço>: o navegador abre. O endereço para onde o Auth manda fica em $DESTINO
  DESTINO=$(docker exec "$BRIZU_DB_CONTAINER" sh -c 'curl -s -m 20 -o /dev/null -w "%{redirect_url}" "http://127.0.0.1:9999/verify?${0#*\?}"' "$1")
}
do_destino() { printf '%s' "$DESTINO" | tr '#?&' '\n\n\n' | sed -n "s/^$1=//p" | head -n 1; }
