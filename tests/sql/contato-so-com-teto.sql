-- Item 1.192 / 20261124003662: toda função de public concedida a authenticated ou anon que DEVOLVE telefone ou
-- e-mail de MAIS DE UMA PESSOA (no tipo de retorno ou dentro de um jsonb) passa pelo teto de contato
-- (private.brizu_exige_contato / private.brizu_somar_contato, da 20261124003661) OU tem um motivo escrito aqui.
-- Lê o CATÁLOGO do banco: função nova sem decisão reprova; motivo que sobrou (função que já não existe, ou que
-- passou a contar no teto) também. A prova também se enxerga: uma função nova que devolve contato sem teto reprova.
BEGIN;

CREATE TEMP TABLE decisao(funcao text PRIMARY KEY, motivo text NOT NULL CHECK (length(motivo) > 15)) ON COMMIT DROP;
INSERT INTO decisao(funcao, motivo) VALUES
  ('brizu_meu_contato()',
   'contato da PRÓPRIA pessoa (self), as fichas dela; não é de mais de uma pessoa'),
  ('brizu_contato_das_minhas_lojas()',
   'endereço e telefone das LOJAS da própria pessoa (cadastro do estabelecimento), não de clientes'),
  ('brizu_comunicado_quem_leu(uuid)',
   'e-mail de quem leu um comunicado da plataforma (donos de loja), só para o admin da plataforma; não é contato de cliente'),
  ('brizu_conciliacao_da_loja(uuid)',
   'fila de conciliação de telefones (duplicados ou inválidos): conjunto pequeno e operacional, é a própria ferramenta de corrigir o número; o teto bloquearia o conserto'),
  ('brizu_buscar_conta_guardada(text,text,text)',
   'admin da plataforma (brizu_exigir_plataforma): devolve só se a conta tem e-mail (booleano) e os 2 últimos dígitos do telefone, mascarado — nunca o contato'),
  ('brizu_resgates_da_plataforma()',
   'admin da plataforma: e-mail NOVO dos pedidos de resgate de conta (donos de loja), contexto de plataforma; não é contato de cliente'),
  ('brizu_entrar_na_fila(uuid,date,uuid,uuid)',
   'usa o telefone da PRÓPRIA conta (auth.uid) para validar a entrada na fila; devolve só ok/code, não o contato de ninguém'),
  ('brizu_importar_clientes(uuid,uuid,text,jsonb)',
   'importa os clientes que o próprio lojista enviou (jsonb); o array_agg(c.phone) é das fichas RECÉM-criadas e serve só para CONTAR (retorna cardinality), nunca devolve o telefone de ninguém'),
  ('brizu_confirmar_pelo_codigo(uuid,text,boolean)',
   'confirma o aparelho da PRÓPRIA ficha (por id + código); lê phone só para o UPDATE e a checagem de duplicado (booleano via brizu_cadastro_fone_nacional) e retorna só um status text, nunca contato');

-- devolve contato: o tipo de retorno cita telefone/e-mail, OU o corpo monta um jsonb mencionando contato lendo a coluna.
-- A detecção é DE PROPÓSITO ampla: uma prova de segurança erra para o lado de pegar demais (nunca de menos). Por isso
-- algumas funções caem na lista que, no fim, NÃO devolvem contato de mais de uma pessoa (usam o telefone da própria conta,
-- ou devolvem só um código/valor mascarado): essas ganham um motivo escrito abaixo. Se uma delas mudar e sair do catálogo,
-- a checagem de "motivo que sobrou" acusa — é o portão pedindo a revisão, não um defeito.
CREATE FUNCTION pg_temp.devolve_contato(_src text, _ret text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  -- `_` é caractere de palavra no regex do Postgres, então \m/\M não casa snake_case (customer_phone,
  -- phone_number). Por isso a raiz de contato é casada com fronteira OU `_` dos dois lados — pega
  -- customer_phone/phone_number/telefone_cliente, mas não microphone. Erra para o lado de pegar demais.
  SELECT _ret ~* '(\m|_)(phone|email|telefone|celular|whatsapp)(\M|_)'
      OR (_src ~* 'jsonb_build_object' AND _src ~* '''(telefone|phone|email|e-?mail)''' AND _src ~* '\m\w+\.(phone|email)\M')
$f$;
-- tira comentários (-- até o fim da linha; /* ... */) para o texto casado ser só CÓDIGO: assim um comentário que
-- cita brizu_exige_contato não faz a função parecer que passa pelo teto, nem um string_agg comentado dispara a detecção.
CREATE FUNCTION pg_temp.sem_comentarios(_src text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT regexp_replace(
           regexp_replace(coalesce(_src, ''), '/\*.*?\*/', ' ', 'gs'),
           '--[^' || chr(10) || ']*', ' ', 'g')
$f$;
-- passa pelo teto: o corpo (SEM comentário) chama brizu_exige_contato ou brizu_somar_contato
CREATE FUNCTION pg_temp.tem_teto(_src text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT pg_temp.sem_comentarios(_src) ~* 'brizu_(exige|somar)_contato\s*\('
$f$;
-- devolve contato pela FORMA do retorno: o tipo de retorno é a LINHA de uma tabela/view que tem coluna de
-- contato (RETURNS clients / RETURNS SETOF clients / composto). O devolve_contato acima só olhava o texto do
-- retorno (TABLE(phone ...)) e o jsonb_build_object do corpo — deixava passar SETOF clients e to_jsonb(linha).
-- O nome da coluna é casado EXATO (não por fronteira), para pegar a coluna de contato de verdade (phone, email,
-- telefone, celular) e NÃO uma flag de configuração cujo nome apenas contém a palavra (lembrete_whatsapp,
-- confirmacao_email). SETOF clients / RETURNS clients leva phone e email, então cai aqui de qualquer jeito.
CREATE FUNCTION pg_temp.retorna_linha_de_contato(_rettype oid) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_type rt
      JOIN pg_catalog.pg_class rc ON rc.oid = rt.typrelid
      JOIN pg_catalog.pg_attribute a ON a.attrelid = rc.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE rt.oid = _rettype
       -- inclui 'c': RETURNS SETOF <tipo composto> (CREATE TYPE t AS (telefone text)) também leva contato, e o
       -- pg_get_function_result só mostra o nome do tipo, sem citar a coluna — escaparia do devolve_contato.
       AND rc.relkind IN ('r', 'v', 'm', 'p', 'f', 'c')
       AND lower(a.attname) IN ('phone', 'email', 'telefone', 'celular', 'whatsapp', 'mobile', 'phone_number')
  )
$f$;
-- devolve contato via to_jsonb/row_to_json da LINHA inteira de uma tabela de contato (clients/recipients):
-- leva TODAS as colunas, inclusive as de contato. Mas só acusa quando o to_jsonb/row_to_json é do APELIDO que a
-- tabela de contato recebeu no FROM/JOIN — assim to_jsonb(c) de `FROM clients c` é pego, enquanto to_jsonb(m) de
-- um agendamento com `JOIN clients c` (join só para o nome) NÃO é, que é o caso da maioria das funções de agenda.
CREATE FUNCTION pg_temp.jsonb_da_linha_de_contato(_src text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE s text := pg_temp.sem_comentarios(_src); r record;
BEGIN
  IF s !~* '(to_jsonb|row_to_json)\s*\(' THEN
    RETURN false;
  END IF;
  -- apelido da tabela de contato no FROM/JOIN, depois to_jsonb(apelido)
  FOR r IN
    SELECT m[1] AS apelido
      FROM regexp_matches(
             s,
             '\m(?:from|join)\s+(?:public\.)?(?:clients|whatsapp_campaign_recipients)\s+(?:as\s+)?([a-z_][a-z0-9_]*)',
             'gi') AS m
  LOOP
    -- palavra-chave que vem quando a tabela não tem apelido (FROM clients WHERE ...): não é apelido
    IF lower(r.apelido) IN ('where','join','on','using','left','right','inner','outer','full','cross','natural',
                            'group','order','limit','having','window','union','except','intersect','and','or',
                            'returning','for','loop','into') THEN
      CONTINUE;
    END IF;
    IF s ~* ('(to_jsonb|row_to_json)\s*\(\s*' || r.apelido || '\s*\)') THEN
      RETURN true;
    END IF;
  END LOOP;
  -- tabela sem apelido: to_jsonb(clients) / row_to_json(public.whatsapp_campaign_recipients)
  IF s ~* '(to_jsonb|row_to_json)\s*\(\s*(public\.)?(clients|whatsapp_campaign_recipients)\s*\)' THEN
    RETURN true;
  END IF;
  RETURN false;
END
$f$;
-- devolve contato sem citar a coluna no TIPO de retorno: RETURNS SETOF text / text[] / text com o corpo agregando
-- ou selecionando uma coluna de contato de clients (string_agg(c.phone), array_agg(c.email), SELECT c.phone).
-- O devolve_contato (tipo de retorno) e o jsonb (to_jsonb) deixavam passar essas formas de texto puro/agregado.
CREATE FUNCTION pg_temp.texto_de_contato(_src text, _ret text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE s text := pg_temp.sem_comentarios(_src); r record;
BEGIN
  -- agrega uma coluna de contato: o resultado (text/array/jsonb) leva o contato de várias pessoas
  IF s ~* '(string_agg|array_agg|json_agg|jsonb_agg)\s*\(\s*[a-z_][a-z0-9_]*\.(phone|email|telefone|celular|whatsapp)\M'
     OR s ~* 'array\[[^\]]*\m[a-z_][a-z0-9_]*\.(phone|email|telefone|celular|whatsapp)\M' THEN
    RETURN true;
  END IF;
  -- retorno genérico de texto (text / text[] / SETOF text) com o corpo lendo a coluna de contato do apelido de clients
  IF _ret ~* '^\s*(setof\s+)?text(\s*\[\s*\])?\s*$' THEN
    FOR r IN
      SELECT m[1] AS apelido
        FROM regexp_matches(s, '\m(?:from|join)\s+(?:public\.)?clients\s+(?:as\s+)?([a-z_][a-z0-9_]*)', 'gi') AS m
    LOOP
      IF lower(r.apelido) IN ('where','join','on','using','left','right','inner','outer','full','cross','natural',
                              'group','order','limit','having','window','union','except','intersect','and','or',
                              'returning','for','loop','into') THEN
        CONTINUE;
      END IF;
      IF s ~* ('\m' || r.apelido || '\.(phone|email|telefone|celular|whatsapp)\M') THEN
        RETURN true;
      END IF;
    END LOOP;
  END IF;
  RETURN false;
END
$f$;

CREATE FUNCTION pg_temp.catalogo() RETURNS TABLE(assinatura text, tem_teto boolean) LANGUAGE sql STABLE AS $f$
  SELECT p.oid::regprocedure::text, pg_temp.tem_teto(p.prosrc)
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))
     AND (
       pg_temp.devolve_contato(p.prosrc, pg_catalog.pg_get_function_result(p.oid))
       OR pg_temp.retorna_linha_de_contato(p.prorettype)
       OR pg_temp.jsonb_da_linha_de_contato(p.prosrc)
       OR pg_temp.texto_de_contato(p.prosrc, pg_catalog.pg_get_function_result(p.oid))
     )
$f$;

DO $$
DECLARE v text; n_sem text;
BEGIN
  -- sanidade: a leitura acha as funções de contato conhecidas (as 5 com teto + as 4 com motivo)
  IF (SELECT count(*) FROM pg_temp.catalogo()) < 8 THEN
    RAISE EXCEPTION 'FALHOU: a leitura do catálogo achou funções de contato de menos (%); a consulta deixou de enxergar',
      (SELECT count(*) FROM pg_temp.catalogo());
  END IF;

  -- 1) toda função que devolve contato: teto OU motivo
  SELECT string_agg(a.assinatura, E'\n' ORDER BY a.assinatura) INTO v
    FROM pg_temp.catalogo() a
   WHERE NOT a.tem_teto AND NOT EXISTS (SELECT 1 FROM decisao d WHERE d.funcao = a.assinatura);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: função devolve contato de mais de uma pessoa sem teto nem motivo. Passe pelo private.brizu_exige_contato ou escreva o motivo na lista:\n%', v;
  END IF;

  -- 2) motivo que sobrou: a função não existe mais, ou passou a contar no teto (aí o motivo não cabe mais)
  SELECT string_agg(d.funcao, E'\n' ORDER BY d.funcao) INTO v
    FROM decisao d
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp.catalogo() a WHERE a.assinatura = d.funcao AND NOT a.tem_teto);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: motivo que sobrou (função não existe mais ou já conta no teto):\n%', v;
  END IF;

  -- 3) a prova se enxerga: funções NOVAS de public que devolvem contato, concedidas à equipe, sem teto, são
  --    acusadas — por TABLE(phone), por SETOF clients (a linha inteira, achado do lote 6) e por to_jsonb da linha.
  CREATE FUNCTION public.prova_contato_nova(_shop uuid) RETURNS TABLE(phone text)
    LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT c.phone FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_contato_nova(uuid) TO authenticated;
  -- SETOF da linha de clients: o retorno não cita "phone", mas leva todas as colunas de contato
  CREATE FUNCTION public.prova_setof_clientes(_shop uuid) RETURNS SETOF public.clients
    LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT c.* FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_setof_clientes(uuid) TO authenticated;
  -- to_jsonb da linha de clients: idem, todas as colunas, sem citar a coluna num jsonb_build_object
  CREATE FUNCTION public.prova_jsonb_linha(_shop uuid) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER SET search_path = ''
    AS 'SELECT to_jsonb(c) FROM public.clients c WHERE c.shop_id = _shop LIMIT 1';
  GRANT EXECUTE ON FUNCTION public.prova_jsonb_linha(uuid) TO authenticated;
  -- SETOF text: o tipo de retorno não cita "phone", mas o corpo seleciona c.phone de clients
  CREATE FUNCTION public.prova_setof_text(_shop uuid) RETURNS SETOF text
    LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT c.phone FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_setof_text(uuid) TO authenticated;
  -- text[]: array_agg de uma coluna de contato
  CREATE FUNCTION public.prova_array_text(_shop uuid) RETURNS text[]
    LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT array_agg(c.email) FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_array_text(uuid) TO authenticated;
  -- string_agg: telefones concatenados num text só (com um comentário citando brizu_exige_contato, que NÃO conta como teto)
  CREATE FUNCTION public.prova_string_agg(_shop uuid) RETURNS text
    LANGUAGE sql SECURITY DEFINER SET search_path = ''
    AS 'SELECT string_agg(c.phone, '','') /* não passa por brizu_exige_contato */ FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_string_agg(uuid) TO authenticated;
  SELECT string_agg(a.assinatura, ', ' ORDER BY a.assinatura) INTO n_sem
    FROM pg_temp.catalogo() a
   WHERE NOT a.tem_teto AND NOT EXISTS (SELECT 1 FROM decisao d WHERE d.funcao = a.assinatura);
  IF n_sem IS DISTINCT FROM 'prova_array_text(uuid), prova_contato_nova(uuid), prova_jsonb_linha(uuid), prova_setof_clientes(uuid), prova_setof_text(uuid), prova_string_agg(uuid)' THEN
    RAISE EXCEPTION 'FALHOU: a prova não acusa só as funções novas sem decisão (TABLE/phone, SETOF clients, to_jsonb, SETOF text, text[], string_agg): %', coalesce(n_sem, '(nada)');
  END IF;
  DROP FUNCTION public.prova_contato_nova(uuid);
  DROP FUNCTION public.prova_setof_clientes(uuid);
  DROP FUNCTION public.prova_jsonb_linha(uuid);
  DROP FUNCTION public.prova_setof_text(uuid);
  DROP FUNCTION public.prova_array_text(uuid);
  DROP FUNCTION public.prova_string_agg(uuid);
END $$;

SELECT 'todo contato de mais de uma pessoa tem teto ou motivo: OK' AS resultado;

ROLLBACK;
