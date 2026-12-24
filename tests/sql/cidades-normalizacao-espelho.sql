-- Espelho da normalização de cidade (R58 F0.2a). As sugestões de cidade de /sou-cliente
-- agrupam os nomes NO SERVIDOR (src/lib/marketplace/cidades-do-catalogo.ts) e a busca
-- compara a cidade NO BANCO (private.brizu_normalizar_busca, migração 20261124003115).
-- Se os dois divergirem, uma sugestão leva a uma lista vazia de uma cidade que existe.
--
-- A tabela abaixo é a fonte única: aqui ela é provada contra a função do banco, e o teste
-- tests/unit/cidades-do-catalogo-espelho.test.ts lê ESTE arquivo e prova a mesma tabela
-- contra o servidor. Formato fixo, uma linha por caso: ('nome', 'esperado'), ou
-- ('nome', NULL), com aspas simples dobradas dentro do texto. Só leitura; nada é gravado.
-- Roda numa transação desfeita (ROLLBACK), como o scripts/test-db-local.mjs exige de todo .sql.
BEGIN;

DO $teste$
DECLARE
  c record;
  n integer := 0;
  espacos constant integer[] := ARRAY[9,10,11,12,13,28,29,30,31,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288];
  nao_espacos constant integer[] := ARRAY[6158,8203,65279];
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('São Paulo', 'sao paulo'),
      ('SÃO PAULO', 'sao paulo'),
      ('sao paulo', 'sao paulo'),
      ('  São   Paulo  ', 'sao paulo'),
      ('São João del-Rei', 'sao joao del-rei'),
      ('São João Del Rei', 'sao joao del rei'),
      ('Santa Bárbara d''Oeste', 'santa barbara d''oeste'),
      ('Santa Bárbara D''Oeste', 'santa barbara d''oeste'),
      ('Santa Bárbara D’Oeste', 'santa barbara d’oeste'),
      ('Mogi-Guaçu', 'mogi-guacu'),
      ('Mogi Guaçu', 'mogi guacu'),
      ('Açailândia', 'acailandia'),
      ('Conceição do Araguaia', 'conceicao do araguaia'),
      ('Brasília', 'brasilia'),
      ('Belém', 'belem'),
      ('Maceió', 'maceio'),
      ('Goiânia', 'goiania'),
      ('Uberlândia', 'uberlandia'),
      ('Itaú de Minas', 'itau de minas'),
      ('Pôrto Alegre', 'porto alegre'),
      ('Santo Antônio do Içá', 'santo antonio do ica'),
      ('Ñuñoa', 'nunoa'),
      ('Übach', 'ubach'),
      ('S. José dos Campos', 's. jose dos campos'),
      ('Cidade 27', 'cidade 27'),
      ('   ', NULL),
      ('', NULL)
    ) AS t(nome, esperado)
  LOOP
    n := n + 1;
    IF private.brizu_normalizar_busca(c.nome) IS DISTINCT FROM c.esperado THEN
      RAISE EXCEPTION 'normalização divergente para [%]: o banco deu [%], a tabela espera [%]',
        c.nome, private.brizu_normalizar_busca(c.nome), c.esperado;
    END IF;
  END LOOP;
  IF n <> 27 THEN
    RAISE EXCEPTION 'a tabela do espelho deveria ter 27 casos, tem %', n;
  END IF;
  -- Espaços: o que o \s do banco junta num espaço só (depende da localidade do banco; a
  -- deste projeto é UTF-8) e o que ele NÃO trata como espaço. Códigos em decimal.
  FOR c IN SELECT * FROM unnest(espacos) AS t(codigo) LOOP
    IF private.brizu_normalizar_busca('a' || chr(c.codigo) || 'b') IS DISTINCT FROM 'a b' THEN
      RAISE EXCEPTION 'o banco deveria tratar o caractere % como espaço', c.codigo;
    END IF;
  END LOOP;
  FOR c IN SELECT * FROM unnest(nao_espacos) AS t(codigo) LOOP
    IF private.brizu_normalizar_busca('a' || chr(c.codigo) || 'b') IS DISTINCT FROM 'a' || chr(c.codigo) || 'b' THEN
      RAISE EXCEPTION 'o banco não deveria tratar o caractere % como espaço', c.codigo;
    END IF;
  END LOOP;
  RAISE NOTICE 'normalização de cidade: banco confere com a tabela do espelho (% casos)', n;
END;
$teste$;

ROLLBACK;
