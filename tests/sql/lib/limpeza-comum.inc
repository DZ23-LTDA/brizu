# Limpeza comum das provas de concorrência (tests/sql/*-concorrencia.sh).
# Incluir depois de definir DB:  . "$(dirname "$0")/lib/limpeza-comum.inc"
#
# Por quê (risco R15 do PLANO): sob carga, uma prova pode estourar o tempo e a
# limpeza do trap também falhar; e um processo morto à força (no Windows, o
# TerminateProcess) nem chega a rodar o trap. Sobram loja, usuário, dados e até
# a sessão do "trinco" segurando a exclusão mútua.
#
# Daí três camadas, em cada prova:
#   1) o trap de saída limpa o que ESTA execução criou e confere antes do "ok";
#   2) a prova começa encerrando as sessões de execuções MORTAS desta mesma
#      prova (inclusive um trinco órfão) e, só DEPOIS de pegar o seu trinco,
#      apaga os dados que sobraram delas (nunca dados de uma execução viva);
#   3) `sh <prova> --limpar` faz só essa limpeza (o test-db-local chama antes e
#      depois de cada roteiro .sh).
# Só apaga o que tem o MARCADOR da própria prova (ids fixos com e-mail exato,
# slug, chave), e só encerra sessão que comprovadamente é de execução MORTA.
#
# POSSE POR EXECUÇÃO (token). Cada execução sorteia um token e:
#   - registra-se em provas_concorrencia.execucoes (token, prova);
#   - abre uma sessão "vida" que segura o lock consultivo (1730015, hashtext(token))
#     enquanto a execução existir e manda um pulso a cada 3 s: execução VIVA =
#     esse lock concedido OU pulso há menos de 15 s (folga para a própria prova
#     abortar quando a vida cai: a vida manda TERM ao sh se a conexão dela some);
#   - registra CADA sessão de trabalho em provas_concorrencia.sessoes, pelo par
#     (pid, backend_start) do Postgres; as conexões curtas de primeiro plano
#     ($DB) levam o nome <prefixo>-<token>-fg e, sem registro, contam como
#     desconhecidas (a limpeza espera por elas ou recusa, nunca as derruba).
# A limpeza só encerra as sessões REGISTRADAS sob um token MORTO, conferindo o
# par (pid, backend_start) (pid reaproveitado no banco não casa). Uma sessão com
# o nome da prova que NÃO está registrada sob token morto (de execução viva, ou
# com nome copiado) nunca é encerrada: conta como viva/desconhecida e a limpeza
# recusa. A POSSE não depende de PID do sh: o `kill -0` do sh só serve para a
# sessão de vida acabar junto com ele (ver execucao_registrar).
# O registro mora no esquema provas_concorrencia (só de teste, criado sob
# demanda), fora das contas do retrato do test-db-local.

PROVAS_LOCK=1730015

# versão do registro: a DDL só roda quando a do banco é outra (prova rodando ao
# mesmo tempo que outra não troca funções nem trava a tabela à toa)
PROVAS_REGISTRO_VERSAO=r15-v6

# o registro está na versão atual, tem todas as colunas que as funções usam,
# sessoes.backend_start obrigatório e a chave de sessoes é (pid, backend_start)
# (o comentário só é gravado no fim da DDL, que roda numa transação só)
registro_ok() {
  [ "$($DB -q -c "select obj_description(to_regprocedure('provas_concorrencia.viva(text)'), 'pg_proc')
      || ':' || (select count(*) from information_schema.columns
        where table_schema = 'provas_concorrencia'
          and (table_name, column_name) in (('execucoes','token'), ('execucoes','prova'),
            ('execucoes','criada_em'), ('execucoes','pulso_em'), ('execucoes','segredo_hash'),
            ('sessoes','token'), ('sessoes','pid'), ('sessoes','backend_start'),
            ('usuarios','token'), ('usuarios','usuario_id')))
      || ':' || (select count(*) from information_schema.columns
        where table_schema = 'provas_concorrencia' and is_nullable = 'NO'
          and (table_name, column_name) in (('execucoes','token'), ('execucoes','prova'),
            ('sessoes','token'), ('sessoes','pid'), ('sessoes','backend_start'),
            ('usuarios','token'), ('usuarios','usuario_id')))
      || ':' || coalesce((select string_agg(a.attname, ',' order by a.attname)
        from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
        where c.conrelid = to_regclass('provas_concorrencia.sessoes') and c.contype = 'p'), '')" \
      2>/dev/null)" = "$PROVAS_REGISTRO_VERSAO:10:7:backend_start,pid" ]
}

# cria ou atualiza o registro se faltar (idempotente)
registro_preparar() {
  registro_ok && return 0
  $DB -q -c "
    create schema if not exists provas_concorrencia;
    create table if not exists provas_concorrencia.execucoes (
      token text primary key,
      prova text not null,
      criada_em timestamptz not null default now());
    -- registro de versão anterior: migra coluna a coluna (create if not exists
    -- não altera tabela que já existe)
    alter table provas_concorrencia.execucoes add column if not exists prova text;
    alter table provas_concorrencia.execucoes add column if not exists criada_em timestamptz not null default now();
    alter table provas_concorrencia.execucoes add column if not exists pulso_em timestamptz;
    alter table provas_concorrencia.execucoes add column if not exists segredo_hash text;
    create table if not exists provas_concorrencia.sessoes (
      token text not null references provas_concorrencia.execucoes(token) on delete cascade,
      pid int not null,
      backend_start timestamptz not null,
      primary key (pid, backend_start));
    alter table provas_concorrencia.sessoes add column if not exists backend_start timestamptz;
    -- usuários que uma execução vai criar, marcados ANTES de criar: a limpeza
    -- de outra execução só apaga usuário marcado sob token morto (posse no
    -- banco, não por padrão de e-mail ou slug)
    create table if not exists provas_concorrencia.usuarios (
      token text not null references provas_concorrencia.execucoes(token) on delete cascade,
      usuario_id uuid primary key);
    -- linha legada sem backend_start ou sem prova: não há como provar a posse
    -- dela; nada é apagado e a migração FALHA (registro_ok não passa e as
    -- provas recusam) até alguém olhar; a chave vira (pid, backend_start)
    do \$l\$ begin
      if exists (select 1 from provas_concorrencia.sessoes where backend_start is null)
         or exists (select 1 from provas_concorrencia.execucoes where prova is null) then
        raise exception 'registro de provas com linhas legadas sem posse verificável';
      end if;
    end \$l\$;
    alter table provas_concorrencia.sessoes alter column backend_start set not null;
    alter table provas_concorrencia.execucoes alter column prova set not null;
    do \$m\$ declare _pk text; begin
      select c.conname into _pk from pg_constraint c
       where c.conrelid = 'provas_concorrencia.sessoes'::regclass and c.contype = 'p';
      if _pk is not null and (select string_agg(a.attname, ',' order by a.attname)
            from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
           where c.conname = _pk and c.conrelid = 'provas_concorrencia.sessoes'::regclass) <> 'backend_start,pid' then
        execute format('alter table provas_concorrencia.sessoes drop constraint %I', _pk);
        _pk := null;
      end if;
      if _pk is null then
        alter table provas_concorrencia.sessoes add primary key (pid, backend_start);
      end if;
    end \$m\$;
    -- viva: o lock da vida é de uma sessão REGISTRADA sob este mesmo token (par
    -- pid + backend_start), não só um lock com a mesma chave de hash; ou houve
    -- pulso há menos de 15 s (folga para a prova abortar quando a vida cai); ou
    -- a execução tem menos de 30 s (outra limpeza não a esquece enquanto a vida
    -- dela ainda conecta)
    create or replace function provas_concorrencia.viva(p_token text) returns boolean
      language sql stable as \$f\$
        select exists (select 1 from pg_locks l
            join provas_concorrencia.sessoes s on s.pid = l.pid and s.token = p_token
            join pg_stat_activity a on a.pid = s.pid and a.backend_start = s.backend_start
          where l.locktype = 'advisory' and l.granted and l.objsubid = 2
            and l.classid::bigint = $PROVAS_LOCK
            and l.objid::bigint = (hashtext(p_token)::bigint & 4294967295))
          or exists (select 1 from provas_concorrencia.execucoes e
            where e.token = p_token
              and (e.pulso_em > clock_timestamp() - interval '15 seconds'
                   -- recém-criada (a vida ainda conectando): não é morta
                   or e.criada_em > clock_timestamp() - interval '30 seconds'));
      \$f\$;
    -- registrar: só quem prova a posse (a conexão abriu com o segredo da
    -- execução em PGOPTIONS, provas.segredo, que outra sessão não lê; o registro
    -- guarda só o sha256 dele), e só sob execução VIVA ou ainda sem nenhuma
    -- sessão (a própria vida é a primeira). Nunca sob token morto.
    create or replace function provas_concorrencia.registrar_sessao(p_token text) returns void
      language plpgsql as \$f\$
      begin
        if not exists (select 1 from provas_concorrencia.execucoes where token = p_token) then
          raise exception 'execução % não registrada', p_token;
        end if;
        if not exists (select 1 from provas_concorrencia.execucoes
            where token = p_token and segredo_hash is not null
              and segredo_hash = encode(sha256(convert_to(
                coalesce(current_setting('provas.segredo', true), ''), 'UTF8')), 'hex')) then
          raise exception 'conexão sem o segredo da execução %', p_token;
        end if;
        if not provas_concorrencia.viva(p_token)
           and exists (select 1 from provas_concorrencia.sessoes where token = p_token) then
          raise exception 'execução % não está viva', p_token;
        end if;
        insert into provas_concorrencia.sessoes (token, pid, backend_start)
        select p_token, a.pid, a.backend_start from pg_stat_activity a where a.pid = pg_backend_pid()
        on conflict do nothing;
      end;
      \$f\$;
    -- pulso: só da PRÓPRIA sessão de vida (registrada sob o token e segurando o
    -- lock dele); de qualquer outra, erro
    create or replace function provas_concorrencia.pulso(p_token text) returns void
      language plpgsql as \$f\$
      begin
        if not exists (select 1 from pg_locks l
            join provas_concorrencia.sessoes s on s.pid = l.pid and s.token = p_token
            join pg_stat_activity a on a.pid = s.pid and a.backend_start = s.backend_start
          where l.pid = pg_backend_pid() and l.locktype = 'advisory' and l.granted and l.objsubid = 2
            and l.classid::bigint = $PROVAS_LOCK
            and l.objid::bigint = (hashtext(p_token)::bigint & 4294967295)) then
          raise exception 'pulso de % fora da sessão de vida', p_token;
        end if;
        update provas_concorrencia.execucoes set pulso_em = clock_timestamp() where token = p_token;
      end;
      \$f\$;
    comment on function provas_concorrencia.viva(text) is '$PROVAS_REGISTRO_VERSAO';" >/dev/null 2>&1 \
    && registro_ok || {
    # duas provas criando ao mesmo tempo podem colidir no create: confere se a
    # versão atual existe, com todas as colunas
    registro_ok
  }
}

# diagnóstico do registro que não migra: linhas legadas sem posse verificável
# (nada é apagado sozinho; o operador decide)
registro_diagnostico() {
  # colunas que faltam no esquema legado aparecem pelo catálogo; a contagem só
  # consulta as que existem
  _falta=$($DB -q -c "select coalesce(string_agg(t || '.' || c, ', '), '') from (values
      ('sessoes','backend_start'), ('execucoes','prova')) v(t, c)
    where not exists (select 1 from information_schema.columns
      where table_schema = 'provas_concorrencia' and table_name = v.t and column_name = v.c)" 2>/dev/null) \
    || { echo "  registro provas_concorrencia ilegível (consulta ao catálogo falhou): confira o esquema à mão"; return 1; }
  if [ -n "$_falta" ]; then
    echo "  registro provas_concorrencia de versão antiga, sem as colunas: $_falta.
  Confirme que nenhuma prova antiga está rodando e remova o esquema à mão
  (drop schema provas_concorrencia cascade); a próxima prova o recria."
    return 1
  fi
  _leg=$($DB -q -c "select (select count(*) from provas_concorrencia.sessoes where backend_start is null)
      || ' sessão(ões) sem backend_start, ' ||
      (select count(*) from provas_concorrencia.execucoes where prova is null) || ' execução(ões) sem prova'" 2>/dev/null) \
    || { echo "  registro provas_concorrencia ilegível: confira o esquema à mão"; return 1; }
  echo "  registro provas_concorrencia: $_leg. Sem posse verificável, nada é apagado sozinho:
  confirme que nenhuma prova antiga está rodando e apague essas linhas à mão
  (delete from provas_concorrencia.sessoes where backend_start is null;
   delete from provas_concorrencia.execucoes where prova is null)"
}

# Registra ESTA execução: sorteia TOKEN, grava, abre a sessão "vida" com o nome
# $1-$TOKEN-vida e espera o lock dela ser concedido. Define TOKEN.
# $2 = nome da prova no registro.
execucao_registrar() {
  registro_preparar || { echo "FALHOU: não consegui preparar o registro de execuções"; registro_diagnostico; return 1; }
  # arquivos de sinal deixados por sh morto com KILL (nenhum trap roda): os de
  # mais de 3 h já não têm laço vivo (teto de 2 h da vida e de 1 h do trinco)
  find "${TMPDIR:-/tmp}" -maxdepth 1 -type f \( -name 'provas-vida-*' -o -name 'provas-trinco-*' \) \
    -mmin +180 -exec rm -f {} + 2>/dev/null || true
  TOKEN=$($DB -q -c "select substr(md5(random()::text || clock_timestamp()::text || pg_backend_pid()), 1, 12)")
  case "$TOKEN" in
    [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
    *) echo "FALHOU: token de execução inválido ('$TOKEN')"; return 1 ;;
  esac
  # segredo da execução: só esta shell o conhece; vai às conexões dela por
  # PGOPTIONS (PGSEG) e o registro guarda só o sha256
  SEGREDO=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  SEGREDO_HASH=$(printf '%s' "$SEGREDO" | sha256sum | cut -c1-64)
  case "$SEGREDO:$SEGREDO_HASH" in
    *[!0-9a-f:]*|:*|*:) echo "FALHOU: não consegui gerar o segredo da execução"; return 1 ;;
  esac
  [ ${#SEGREDO} -eq 32 ] && [ ${#SEGREDO_HASH} -eq 64 ] \
    || { echo "FALHOU: não consegui gerar o segredo da execução"; return 1; }
  PGSEG="-e PGOPTIONS=-cprovas.segredo=$SEGREDO"
  $DB -q -c "insert into provas_concorrencia.execucoes (token, prova, segredo_hash)
      values ('$TOKEN', '$2', '$SEGREDO_HASH')" >/dev/null \
    || { echo "FALHOU: não consegui registrar a execução"; return 1; }
  # conexões de primeiro plano levam o token no nome (sem registro, contam
  # como desconhecidas na limpeza de outra execução)
  case "$DB" in
    *PGAPPNAME*) ;;
    "docker exec -i "*) DB="docker exec -i $PGSEG -e PGAPPNAME=$1-$TOKEN-fg ${DB#docker exec -i }" ;;
  esac
  # A vida dura o mesmo que o sh desta prova: o psql fica ocioso segurando o
  # lock, com o stdin aberto por um laço que só continua enquanto o sh ($$)
  # existir e o arquivo de sinal não for apagado (execucao_encerrar apaga).
  # Morto o sh (até com KILL, quando nenhum trap roda), o laço acaba em ~1 s,
  # o psql recebe EOF, sai, e o lock cai; o pulso para e, 15 s depois, o token
  # fica MORTO. Teto de ~2 h.
  # A cada 3 s o laço manda um pulso pela própria conexão. Se a escrita falha,
  # a vida caiu com a prova ainda no ar: o laço manda TERM ao sh (o trap limpa
  # e a prova FALHA), dentro da folga de 15 s do pulso. ON_ERROR_STOP: erro no
  # registro ou no pulso derruba a vida (falha fechada).
  # Roda DESTACADA (subshell com &): não é job desta shell, então nenhum
  # `wait` sem PID da prova espera por ela.
  VIDA_DONO=$$
  # identidade do sh além do PID (que o sistema reaproveita): o instante de
  # início do processo, campo 22 de /proc/<pid>/stat (Linux e MSYS). Sem /proc,
  # fica só o PID.
  VIDA_INICIO=$(cut -d' ' -f22 "/proc/$$/stat" 2>/dev/null || true)
  # sem /proc não há identidade verificável do sh (PID sozinho se reaproveita):
  # falha fechada, nada é registrado
  case "$VIDA_INICIO" in
    ''|*[!0-9]*) echo "FALHOU: sem /proc/<pid>/stat não há identidade verificável do processo; execução não registrada"
       $DB -q -c "delete from provas_concorrencia.execucoes where token = '$TOKEN'" >/dev/null 2>&1 || true
       return 1 ;;
  esac
  VIDA_ARQ="${TMPDIR:-/tmp}/provas-vida-$TOKEN"
  : >"$VIDA_ARQ" && : >"$VIDA_ARQ.vigia" \
    || { echo "FALHOU: não consegui criar o sinal da sessão de vida"; return 1; }
  ( trap '' PIPE
    {
      printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_advisory_lock(%s, hashtext('%s')) \\\\g /dev/null\n" \
        "$TOKEN" "$PROVAS_LOCK" "$TOKEN"
      _t=0
      while [ "$_t" -lt 7200 ] && [ -e "$VIDA_ARQ" ] && vida_dono_vivo; do
        if [ $((_t % 3)) -eq 0 ] && ! printf "SELECT provas_concorrencia.pulso('%s') \\\\g /dev/null\n" "$TOKEN" 2>/dev/null; then
          if [ -e "$VIDA_ARQ.vigia" ]; then
            echo "FALHOU: a sessão de vida da execução $TOKEN caiu; abortando a prova" >&2
            vida_dono_vivo && kill -TERM "$VIDA_DONO" 2>/dev/null
          fi
          break
        fi
        sleep 1
        _t=$((_t + 1))
      done
    } | docker exec -i $PGSEG -e "PGAPPNAME=$1-$TOKEN-vida" "${BRIZU_DB_CONTAINER:-brizu-supabase-db}" psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 & )
  PVIDA=""
  # pronta = o lock da PRÓPRIA vida (não o pulso), com a sessão dela registrada
  for _ in $(seq 1 120); do
    [ "$($DB -q -c "select exists (select 1 from pg_locks l
          join provas_concorrencia.sessoes s on s.pid = l.pid and s.token = '$TOKEN'
          join pg_stat_activity a on a.pid = s.pid and a.backend_start = s.backend_start
         where l.locktype = 'advisory' and l.granted and l.objsubid = 2
           and l.classid::bigint = $PROVAS_LOCK
           and l.objid::bigint = (hashtext('$TOKEN')::bigint & 4294967295))" 2>/dev/null)" = "t" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a sessão de vida da execução não pegou o lock"
  return 1
}

# psql desta execução com a sessão registrada (stdin = o roteiro SQL)
reg_db() {
  { printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"; cat; } | $DB "$@"
}

# Encerra as sessões REGISTRADAS sob tokens MORTOS da prova $1 (par pid +
# backend_start conferido) e espera elas sumirem. Depois conta, entre as
# sessões cujo nome cumpre a condição SQL $2, as que NÃO são desta execução:
# vivas ou desconhecidas (inclusive nome copiado sem registro). Espera até 60 s
# essa contagem zerar (sessões curtas de uma execução morta terminam sozinhas).
# Imprime a contagem final. Erro de consulta: imprime 999 e sai com 1.
encerrar_sessoes_mortas() {
  _prova=$1
  _cond=$2
  _meu=${TOKEN:-sem-token}
  _mortas="select a.pid from pg_stat_activity a
      join provas_concorrencia.sessoes s on s.pid = a.pid and s.backend_start = a.backend_start
      join provas_concorrencia.execucoes e on e.token = s.token
     where e.prova = '$_prova' and e.token <> '$_meu' and not provas_concorrencia.viva(e.token)
       and a.pid <> pg_backend_pid()"
  registro_preparar || { echo 999; return 1; }
  $DB -q -c "set statement_timeout = '60s'; select pg_terminate_backend(pid) from ($_mortas) m" >/dev/null 2>&1 \
    || { echo 999; return 1; }
  _resto=999
  _prazo=$(($(date +%s) + 60))
  while :; do
    _resto=$($DB -q -c "set statement_timeout = '60s';
      select (select count(*) from ($_mortas) m)
           + (select count(*) from pg_stat_activity a
               where ($_cond) and a.pid <> pg_backend_pid()
                 and not exists (select 1 from provas_concorrencia.sessoes s
                                  where s.token = '$_meu' and s.pid = a.pid
                                    and s.backend_start = a.backend_start))" 2>/dev/null) \
      || { echo 999; return 1; }
    [ "$_resto" = "0" ] && break
    [ "$(date +%s)" -ge "$_prazo" ] && break
    # quem ainda está registrado sob token morto: manda encerrar de novo
    $DB -q -c "select pg_terminate_backend(pid) from ($_mortas) m" >/dev/null 2>&1 || true
    sleep 1
  done
  echo "$_resto"
}

# Esquece as execuções mortas da prova $1 que já não têm sessão (depois de
# apagar os dados delas). As linhas de sessão saem em cascata.
registro_esquecer_mortas() {
  $DB -q -c "delete from provas_concorrencia.execucoes e
    where e.prova = '$1' and e.token <> '${TOKEN:-sem-token}' and not provas_concorrencia.viva(e.token)
      and not exists (select 1 from provas_concorrencia.sessoes s join pg_stat_activity a
                       on a.pid = s.pid and a.backend_start = s.backend_start where s.token = e.token)
      -- usuário marcado por ela que ainda existe: a marca (posse) fica
      and not exists (select 1 from provas_concorrencia.usuarios m
                       join auth.users u on u.id = m.usuario_id where m.token = e.token)" \
    >/dev/null 2>&1
}

# --limpar: pega o TRINCO da prova ($1, a mesma chave das execuções) numa
# sessão própria ($2 = nome dela) e o segura até trinco_soltar. Fecha a janela
# entre conferir "nenhuma execução viva" e apagar: execução que comece depois
# não consegue o trinco e desiste sem tocar em nada. Ocupado: devolve 1.
trinco_limpar() {
  # nome único (sufixo aleatório): sessão que sobrou de outro --limpar nunca
  # passa por esta
  TL_NOME="$2-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  TL_DONO=$$
  TL_INICIO=$(cut -d' ' -f22 "/proc/$$/stat" 2>/dev/null || true)
  case "$TL_INICIO" in
    ''|*[!0-9]*) echo "FALHOU: sem /proc/<pid>/stat não há identidade verificável do processo" >&2; return 1 ;;
  esac
  # sinal de soltura: trinco_soltar apaga, o laço acaba e o psql sai (sem ele,
  # o wait do pipeline esperaria o laço, que espera o sh: impasse)
  TL_ARQ="${TMPDIR:-/tmp}/provas-trinco-$TL_NOME"
  : >"$TL_ARQ" || return 1
  # a sessão segura o lock só enquanto ESTE sh viver (PID + instante de
  # início, como a vida): morto o sh, até com KILL, o laço acaba, o psql recebe
  # EOF e o lock cai. Sem o lock (ocupado), o psql sai na hora.
  {
    printf "SELECT pg_try_advisory_lock(hashtextextended('%s', 0)) AS pegou \\\\gset\n\\\\if :pegou\n\\\\else\n\\\\quit\n\\\\endif\n" "$1"
    _t=0
    while [ "$_t" -lt 3600 ] && [ -e "$TL_ARQ" ] && trinco_dono_vivo; do sleep 1; _t=$((_t + 1)); done
  } | docker exec -i -e "PGAPPNAME=$TL_NOME" "${BRIZU_DB_CONTAINER:-brizu-supabase-db}" psql -U postgres -d postgres -At -q >/dev/null 2>&1 &
  TL_PID=$!
  for _ in $(seq 1 120); do
    # pronto = a sessão DESTE nome detém o lock concedido (não só existe); guarda
    # o par pid + backend_start dela: só ela é derrubada na soltura
    TL_SESSAO=$($DB -q -c "select a.pid || ':' || a.backend_start from pg_locks l join pg_stat_activity a on a.pid = l.pid
        where a.application_name = '$TL_NOME' and l.locktype = 'advisory' and l.granted
          and l.classid::bigint = ((hashtextextended('$1', 0) >> 32) & 4294967295)
          and l.objid::bigint = (hashtextextended('$1', 0) & 4294967295)" 2>/dev/null)
    case "$TL_SESSAO" in [0-9]*:*) return 0 ;; esac
    # o psql saiu (lock recusado): solta o produtor na hora
    kill -0 "$TL_PID" 2>/dev/null || { rm -f "$TL_ARQ"; trinco_quem "$1"; return 1; }
    sleep 0.5
  done
  rm -f "$TL_ARQ"
  trinco_quem "$1"
  return 1
}
# diagnóstico: quem segura o trinco $1 (sessão de versão anterior com PID no
# nome, por exemplo, segura até o pg_sleep dela acabar)
trinco_quem() {
  echo "trinco $1 ocupado por: $($DB -q -c "select string_agg(a.application_name || ' (pid ' || a.pid || ', há ' || date_trunc('second', now() - a.backend_start) || ')', '; ')
      from pg_locks l join pg_stat_activity a on a.pid = l.pid
     where l.locktype = 'advisory' and l.granted
       and l.classid::bigint = ((hashtextextended('$1', 0) >> 32) & 4294967295)
       and l.objid::bigint = (hashtextextended('$1', 0) & 4294967295)" 2>/dev/null)" >&2
}
trinco_dono_vivo() {
  kill -0 "$TL_DONO" 2>/dev/null || return 1
  [ "$(cut -d' ' -f22 "/proc/$TL_DONO/stat" 2>/dev/null)" = "$TL_INICIO" ]
}
trinco_soltar() {
  [ -n "${TL_NOME:-}" ] || return 0
  rm -f "${TL_ARQ:-}"
  # só a sessão do trinco DESTE --limpar (par pid + backend_start guardado);
  # sem o par (não ficou pronta), nada é derrubado: o EOF a encerra
  case "${TL_SESSAO:-}" in
    [0-9]*:*) $DB -q -c "select pg_terminate_backend(pid) from pg_stat_activity
        where pid = ${TL_SESSAO%%:*} and backend_start = '${TL_SESSAO#*:}'" >/dev/null 2>&1 || true ;;
  esac
  # set -e das provas: processo que já saiu não pode abortar o trap
  kill "$TL_PID" 2>/dev/null || true
  wait "$TL_PID" 2>/dev/null || true
  return 0
}

# O sh dono da vida ainda é O MESMO processo: PID vivo e, havendo /proc, o
# mesmo instante de início (PID reaproveitado por outro processo não conta)
vida_dono_vivo() {
  kill -0 "$VIDA_DONO" 2>/dev/null || return 1
  [ "$(cut -d' ' -f22 "/proc/$VIDA_DONO/stat" 2>/dev/null)" = "$VIDA_INICIO" ]
}

# Início do trap: a vida desta execução para de VIGIAR (o laço só manda TERM
# ao sh enquanto existe o arquivo .vigia). Ela continua viva, com o lock, até
# o trap derrubar as sessões desta execução ou execucao_encerrar.
# A limpeza passa a IGNORAR INT/TERM/HUP: um sinal no meio dela (o prazo do
# test:db-local estourando bem quando a prova terminava, um segundo Ctrl+C)
# rodaria o `exit 130` dentro do próprio trap de saída e cortaria a limpeza,
# deixando a vida e as sessões vivas. Cada passo da limpeza tem prazo; o que
# não sai depois disso só sai com KILL, e aí vale o --limpar.
vida_soltar() {
  trap '' INT TERM HUP
  [ -z "${VIDA_ARQ:-}" ] || rm -f "$VIDA_ARQ.vigia"
  return 0
}

# Marca o usuário $1 como desta execução, ANTES de criá-lo (sobra dele, se a
# execução morrer, sai pela limpeza de outra execução; sem a marca, não sai).
marcar_usuario() {
  $DB -q -c "insert into provas_concorrencia.usuarios (token, usuario_id) values ('$TOKEN', '$1')" >/dev/null
}

# O trinco $1 (chave da prova) ainda está com uma sessão REGISTRADA sob o token
# desta execução: o trap só apaga dados de id fixo com essa exclusão confirmada
# (trinco que caiu no meio, por fora, deixa outra execução entrar)
trinco_ainda_desta() {
  [ "$($DB -q -c "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
      join provas_concorrencia.sessoes s on s.pid = a.pid and s.backend_start = a.backend_start
     where s.token = '${TOKEN:-sem-token}' and l.locktype = 'advisory' and l.granted
       and l.classid::bigint = ((hashtextextended('$1', 0) >> 32) & 4294967295)
       and l.objid::bigint = (hashtextextended('$1', 0) & 4294967295)" 2>/dev/null)" = "1" ] && return 0
  echo "FALHOU: o trinco desta execução caiu antes da limpeza; nada apagado (a limpeza seguinte cuida)"
  LIMPEZA_FALHOU=1
  OK=0
  ST=1
  return 1
}

# Predicado SQL sobre pg_stat_activity (sem apelido): a sessão está REGISTRADA
# sob o token desta execução (par pid + backend_start). Os traps só derrubam
# (e as conferências só excluem) sessões assim; o nome nunca prova posse.
registrada_desta() {
  echo "exists (select 1 from provas_concorrencia.sessoes s where s.token = '${TOKEN:-sem-token}'
    and s.pid = pg_stat_activity.pid and s.backend_start = pg_stat_activity.backend_start)"
}

# Fim desta execução: encerra as sessões dela (as registradas sob o token) e apaga o registro só se nenhuma ficou e nenhum usuário marcado
# por ela ainda existe. Espera até 20 s.
execucao_encerrar() {
  [ -n "${TOKEN:-}" ] || return 0
  # solta o laço da sessão de vida (o psql dela sai no EOF)
  [ -z "${VIDA_ARQ:-}" ] || rm -f "$VIDA_ARQ.vigia" "$VIDA_ARQ"
  # só sessão REGISTRADA sob este token (par pid + backend_start): o nome
  # nunca prova posse (nome copiado por outra conexão fica intacto)
  _desta="a.pid <> pg_backend_pid()
        and exists (select 1 from provas_concorrencia.sessoes s
                     where s.token = '$TOKEN' and s.pid = a.pid and s.backend_start = a.backend_start)"
  for _ in $(seq 1 40); do
    $DB -q -c "select pg_terminate_backend(a.pid) from pg_stat_activity a where $_desta" >/dev/null 2>&1 || true
    _n=$($DB -q -c "select count(*) from pg_stat_activity a where $_desta" 2>/dev/null || echo 1)
    [ "$_n" = "0" ] && break
    sleep 0.5
  done
  # sessão que sobreviveu (ou contagem que falhou): o registro FICA, para a
  # limpeza seguinte achá-la pelo par pid + backend_start sob este token, que
  # sem a vida passa a ser morto; e a falha aparece
  [ "$_n" = "0" ] || { echo "AVISO: $_n sessão(ões) desta execução ainda no ar; registro mantido"; return 1; }
  # conexão de primeiro plano (não registrada, com o token no nome) que ainda
  # esteja no ar, por ter sido interrompida no meio: não é derrubada (o nome
  # não prova posse), mas o registro FICA até ela sumir, para a posse não se
  # perder; espera até 20 s (o backend de um cliente morto acaba sozinho)
  _fg="a.pid <> pg_backend_pid()
        and (a.application_name like '%-$TOKEN-%' or a.application_name like '%-$TOKEN')
        and not exists (select 1 from provas_concorrencia.sessoes s
                         where s.token = '$TOKEN' and s.pid = a.pid and s.backend_start = a.backend_start)"
  for _ in $(seq 1 40); do
    _f=$($DB -q -c "select count(*) from pg_stat_activity a where $_fg" 2>/dev/null || echo erro)
    [ "$_f" = "0" ] && break
    sleep 0.5
  done
  [ "$_f" = "0" ] || { echo "AVISO: conexão(ões) com o token desta execução ainda no ar ($_f); registro mantido"; return 1; }
  # limpeza de dados que falhou nesta execução: o registro fica (token morto)
  # para a limpeza seguinte; a falha já foi acusada
  [ "${LIMPEZA_FALHOU:-0}" = "0" ] || { echo "AVISO: a limpeza desta execução falhou; registro mantido"; return 1; }
  # usuário marcado que sobrou: a marca (e o registro) ficam para a limpeza
  # seguinte achá-lo
  _u=$($DB -q -c "select count(*) from provas_concorrencia.usuarios m
      join auth.users u on u.id = m.usuario_id where m.token = '$TOKEN'" 2>/dev/null || echo erro)
  [ "$_u" = "0" ] || { echo "AVISO: usuário marcado desta execução ainda existe ($_u); registro mantido"; return 1; }
  $DB -q -c "delete from provas_concorrencia.execucoes where token = '$TOKEN'" >/dev/null 2>&1
  # o registro desta execução tem de ter saído (senão: falha visível)
  [ "$($DB -q -c "select count(*) from provas_concorrencia.execucoes where token = '$TOKEN'" 2>/dev/null)" = "0" ]
}

# Apaga com o SQL $1 e confere com o SQL $2 (tem de devolver 0); repete até 5
# vezes, com prazo generoso por tentativa (disco lento e máquina carregada).
# Devolve 0 se ficou limpo; senão imprime a sobra e devolve 1.
apagar_e_conferir() {
  _sobra=erro
  for _ in 1 2 3 4 5; do
    $DB -q -c "set statement_timeout = '120s'; $1" >/dev/null 2>&1 || true
    _sobra=$($DB -q -c "set statement_timeout = '120s'; $2" 2>/dev/null || echo erro)
    [ "$_sobra" = "0" ] && return 0
    sleep 5
  done
  LIMPEZA_FALHOU=1
  echo "FALHOU: a limpeza não terminou (sobra: $_sobra)"
  return 1
}
