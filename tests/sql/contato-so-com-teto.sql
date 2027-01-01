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
   'usa o telefone da PRÓPRIA conta (auth.uid) para validar a entrada na fila; devolve só ok/code, não o contato de ninguém');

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
-- passa pelo teto: o corpo chama brizu_exige_contato ou brizu_somar_contato
CREATE FUNCTION pg_temp.tem_teto(_src text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT _src ~* 'brizu_(exige|somar)_contato\s*\('
$f$;

CREATE FUNCTION pg_temp.catalogo() RETURNS TABLE(assinatura text, tem_teto boolean) LANGUAGE sql STABLE AS $f$
  SELECT p.oid::regprocedure::text, pg_temp.tem_teto(p.prosrc)
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))
     AND pg_temp.devolve_contato(p.prosrc, pg_catalog.pg_get_function_result(p.oid))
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

  -- 3) a prova se enxerga: uma função NOVA de public que devolve contato, concedida à equipe, sem teto, é acusada
  CREATE FUNCTION public.prova_contato_nova(_shop uuid) RETURNS TABLE(phone text)
    LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT c.phone FROM public.clients c WHERE c.shop_id = _shop';
  GRANT EXECUTE ON FUNCTION public.prova_contato_nova(uuid) TO authenticated;
  SELECT string_agg(a.assinatura, ', ') INTO n_sem
    FROM pg_temp.catalogo() a
   WHERE NOT a.tem_teto AND NOT EXISTS (SELECT 1 FROM decisao d WHERE d.funcao = a.assinatura);
  IF n_sem IS DISTINCT FROM 'prova_contato_nova(uuid)' THEN
    RAISE EXCEPTION 'FALHOU: a prova não acusa só a função nova sem decisão: %', coalesce(n_sem, '(nada)');
  END IF;
  DROP FUNCTION public.prova_contato_nova(uuid);
END $$;

SELECT 'todo contato de mais de uma pessoa tem teto ou motivo: OK' AS resultado;

ROLLBACK;
