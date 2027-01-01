-- Aceite dos termos com versão: quem aceitou, que versão, quando e em nome de qual estabelecimento.
--
--   1. public.brizu_termos_versoes: cada versão publicada, com o texto inteiro. Não muda nem sai depois de publicada. A versão 1
--      é o texto que já está no ar em /termos desde 21/06/2026, palavra por palavra.
--   2. private.brizu_termos_aceites: uma linha por pessoa, versão e estabelecimento. Não muda. Sem IP e sem navegador.
--   3. Pelo estabelecimento, só a dona (shops.owner_id) aceita. Sócia, equipe e a sessão de "entrar como" não aceitam.
--   4. private.brizu_termos_aceitos(estabelecimento, instante): o contrato com a contestação de cartão. Só responde quando a última
--      versão aceita traz a cláusula. Depois da troca de dona, vale só o que a dona atual aceitou.
-- Esta fatia não muda nenhuma tela, não bloqueia nada e não deixa o navegador chamar função nenhuma daqui. O prazo de guarda e o texto são da dona e do advogado.
-- Depois das 20261124003414 e 20261124003445. Prova: tests/sql/aceite-dos-termos.sql. Roteiro: item 1.189.
-- Rollback: docs/deploy/rollback/20261124003449-desfaz-aceite-dos-termos.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE public.brizu_termos_versoes (
  numero integer PRIMARY KEY CHECK (numero > 0),
  publicada_em timestamptz NOT NULL DEFAULT now(),
  vale_desde timestamptz NOT NULL,
  -- o que mudou, em uma ou duas frases
  resumo text NOT NULL CHECK (length(btrim(resumo)) BETWEEN 10 AND 2000),
  -- "## " abre um título; linha em branco separa parágrafos. Nenhuma outra marcação
  texto text NOT NULL CHECK (length(btrim(texto)) >= 200),
  exige_novo_aceite boolean NOT NULL,
  -- a versão traz a cláusula da contestação de cartão
  clausula_contestacao boolean NOT NULL DEFAULT false,
  -- cláusula que mexe no dinheiro da dona nunca entra calada
  CONSTRAINT brizu_termos_clausula_pede_aceite CHECK (NOT clausula_contestacao OR exige_novo_aceite)
);
ALTER TABLE public.brizu_termos_versoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_termos_versoes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.brizu_termos_versoes TO anon, authenticated, service_role;
CREATE POLICY "termos: todos leem" ON public.brizu_termos_versoes FOR SELECT TO anon, authenticated USING (true);
COMMENT ON TABLE public.brizu_termos_versoes IS
  'Brizu 3449: versões publicadas dos termos de uso, com o texto inteiro. Pública. Só entra por brizu_publicar_termos e não muda.';

CREATE TABLE private.brizu_termos_aceites (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- sem chave para a conta nem para o estabelecimento: é prova de contrato, e fica só o identificador depois da exclusão
  user_id uuid NOT NULL,
  versao integer NOT NULL REFERENCES public.brizu_termos_versoes (numero),
  -- vazio: a pessoa aceitou o uso da própria conta
  shop_id uuid,
  tela text NOT NULL CHECK (tela IN ('cadastro', 'primeira_entrada', 'loja_nova', 'posse', 'versao_nova')),
  aceito_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (user_id, versao, shop_id)
);
CREATE INDEX brizu_termos_aceites_loja ON private.brizu_termos_aceites (shop_id, user_id, versao) WHERE shop_id IS NOT NULL;
ALTER TABLE private.brizu_termos_aceites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_termos_aceites FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_termos_aceites IS
  'Brizu 3449: quem aceitou qual versão dos termos, quando, em que tela e em nome de qual estabelecimento. Linha que não muda.';

CREATE FUNCTION private.brizu_termos_nao_mudam()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'termos publicados e aceites não mudam: publique outra versão' USING ERRCODE = '42501';
END;
$$;
-- por linha: quem varre todas as tabelas de um estabelecimento sem aceite nenhum não tem o que mudar aqui, e segue
CREATE TRIGGER brizu_termos_nao_mudam BEFORE UPDATE OR DELETE ON public.brizu_termos_versoes
  FOR EACH ROW EXECUTE FUNCTION private.brizu_termos_nao_mudam();
CREATE TRIGGER brizu_termos_nao_esvaziam BEFORE TRUNCATE ON public.brizu_termos_versoes
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_termos_nao_mudam();
CREATE TRIGGER brizu_termos_nao_mudam BEFORE UPDATE OR DELETE ON private.brizu_termos_aceites
  FOR EACH ROW EXECUTE FUNCTION private.brizu_termos_nao_mudam();
CREATE TRIGGER brizu_termos_nao_esvaziam BEFORE TRUNCATE ON private.brizu_termos_aceites
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_termos_nao_mudam();

INSERT INTO public.brizu_termos_versoes (numero, publicada_em, vale_desde, resumo, exige_novo_aceite, texto)
VALUES (1, '2026-06-21 00:00:00-03', '2026-06-21 00:00:00-03', 'Primeira versão dos termos de uso.', true,
$termos$## 1. Aceitação

Ao criar uma conta no Brizu você concorda com estes Termos de Uso e com a nossa Política de Privacidade.

## 2. Cadastro e conta

Você é responsável por manter a confidencialidade das credenciais de acesso e por todas as atividades realizadas em sua conta.

## 3. Planos e pagamentos

Oferecemos planos mensais e anuais com renovação automática. O cancelamento pode ser feito a qualquer momento direto pelo painel, sem multa.

## 4. Uso aceitável

É proibido utilizar a plataforma para envio de spam, conteúdo ilegal, violação de direitos de terceiros ou qualquer atividade que comprometa a segurança do serviço.

## 5. Disponibilidade

Trabalhamos para manter o serviço disponível 24/7, mas podem ocorrer interrupções para manutenção programada.

## 6. Limitação de responsabilidade

O Brizu não se responsabiliza por perdas indiretas decorrentes do uso ou indisponibilidade temporária do serviço.

## 7. Alterações

Estes termos podem ser atualizados a qualquer momento. A versão vigente estará sempre publicada nesta página.

## 8. Foro

Fica eleito o foro da comarca de Águas Lindas de Goiás, GO, para dirimir quaisquer controvérsias.$termos$);

-- a que vale agora
CREATE FUNCTION private.brizu_termos_em_vigor()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT max(v.numero) FROM public.brizu_termos_versoes v WHERE v.vale_desde <= pg_catalog.now();
$$;

-- a menor que ainda serve: a última em vigor que pediu aceite novo
CREATE FUNCTION private.brizu_termos_exigidos()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT max(v.numero) FROM public.brizu_termos_versoes v WHERE v.vale_desde <= pg_catalog.now() AND v.exige_novo_aceite;
$$;

-- "entrar como" nunca aceita no lugar da pessoa; sessão encerrada ou que deve o segundo fator também não
CREATE FUNCTION private.brizu_sessao_pode_aceitar()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND coalesce(auth.role(), '') = 'authenticated' AND public.brizu_sessao_viva()
         AND NOT EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada s
                          WHERE s.session_id::text = auth.jwt() ->> 'session_id' AND s.meio = 'suporte');
$$;

CREATE FUNCTION public.brizu_publicar_termos(
  _vale_desde timestamptz, _resumo text, _texto text, _exige_novo_aceite boolean, _clausula_contestacao boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := private.brizu_exigir_plataforma();
  v_numero integer;
  v_ultima timestamptz;
BEGIN
  LOCK TABLE public.brizu_termos_versoes IN SHARE ROW EXCLUSIVE MODE;
  SELECT max(v.numero) + 1, max(v.vale_desde) INTO v_numero, v_ultima FROM public.brizu_termos_versoes v;
  -- ninguém fica obrigado por um texto que ainda não podia ler
  IF _vale_desde IS NULL OR _vale_desde < pg_catalog.now() OR _vale_desde <= v_ultima THEN
    RAISE EXCEPTION 'a versão nova vale a partir de agora ou depois, e depois da anterior' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.brizu_termos_versoes (numero, vale_desde, resumo, texto, exige_novo_aceite, clausula_contestacao)
  VALUES (v_numero, _vale_desde, pg_catalog.btrim(_resumo), pg_catalog.btrim(_texto), _exige_novo_aceite, _clausula_contestacao);
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('termos.publicados', v_quem, pg_catalog.jsonb_build_object('versao', v_numero, 'vale_desde', _vale_desde,
          'exige_novo_aceite', _exige_novo_aceite, 'clausula_contestacao', _clausula_contestacao));
  RETURN v_numero;
END;
$$;
COMMENT ON FUNCTION public.brizu_publicar_termos(timestamptz, text, text, boolean, boolean) IS
  'Brizu 3449: publica a próxima versão dos termos. Só super administração, com segundo fator e entrada recente.';

-- com _shop_id, a dona aceita por ela e pelo estabelecimento, no mesmo clique
CREATE FUNCTION public.brizu_aceitar_termos(_versao integer, _tela text, _shop_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := auth.uid();
BEGIN
  IF NOT private.brizu_sessao_pode_aceitar() THEN
    RAISE EXCEPTION 'termos: só a própria pessoa aceita' USING ERRCODE = '42501';
  END IF;
  -- a versão que a pessoa leu: a que vale, ou a já publicada que vai valer
  IF NOT EXISTS (SELECT 1 FROM public.brizu_termos_versoes v WHERE v.numero = _versao AND v.numero >= private.brizu_termos_em_vigor()) THEN
    RAISE EXCEPTION 'termos: versão antiga' USING ERRCODE = '22023';
  END IF;
  IF _shop_id IS NOT NULL THEN
    -- presa: a troca de dona no mesmo instante espera, e não herda este aceite
    PERFORM 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = v_quem FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'termos: só a dona aceita pelo estabelecimento' USING ERRCODE = '42501';
    END IF;
    INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela) VALUES (v_quem, _versao, _shop_id, _tela)
    ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO private.brizu_termos_aceites (user_id, versao, tela) VALUES (v_quem, _versao, _tela) ON CONFLICT DO NOTHING;
END;
$$;
COMMENT ON FUNCTION public.brizu_aceitar_termos(integer, text, uuid) IS
  'Brizu 3449: a pessoa aceita uma versão dos termos por si e, sendo a dona, também pelo estabelecimento.';

-- o que falta aceitar. A sessão de "entrar como" não vê pedido nenhum
CREATE FUNCTION public.brizu_meus_termos()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'versao', v.numero, 'resumo', v.resumo, 'vale_desde', v.vale_desde,
    'falta_eu', p.pode AND NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites a
                                        WHERE a.user_id = auth.uid() AND a.shop_id IS NULL AND a.versao >= private.brizu_termos_exigidos()),
    'faltam_lojas', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'nome', s.name) ORDER BY s.name, s.id)
                                FROM public.shops s
                               WHERE p.pode AND s.owner_id = auth.uid()
                                 AND NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites a
                                                  WHERE a.shop_id = s.id AND a.user_id = s.owner_id AND a.versao >= private.brizu_termos_exigidos())),
                             '[]'::jsonb))
    FROM public.brizu_termos_versoes v, (SELECT private.brizu_sessao_pode_aceitar() AS pode) p
   WHERE v.numero = private.brizu_termos_em_vigor();
$$;
COMMENT ON FUNCTION public.brizu_meus_termos() IS
  'Brizu 3449: a versão em vigor, e se falta o aceite de quem chama e dos estabelecimentos de que é dona.';

-- a 20261124003396 (contestação perdida) cria esta função devolvendo NULL; aqui ela ganha corpo, com a mesma assinatura
CREATE OR REPLACE FUNCTION private.brizu_termos_aceitos(_shop_id uuid, _quando timestamptz)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  -- a última aceita decide: se ela já não traz a cláusula, a de antes não volta a valer
  SELECT CASE WHEN v.clausula_contestacao THEN v.numero END
    FROM public.shops s
    JOIN private.brizu_termos_aceites a ON a.shop_id = s.id AND a.user_id = s.owner_id
    JOIN public.brizu_termos_versoes v ON v.numero = a.versao
   WHERE s.id = _shop_id AND a.aceito_em <= _quando AND v.vale_desde <= _quando
   ORDER BY v.numero DESC
   LIMIT 1;
$$;
COMMENT ON FUNCTION private.brizu_termos_aceitos(uuid, timestamptz) IS
  'A última versão dos termos que a dona atual tinha aceitado pelo estabelecimento, já valendo naquele instante, se ela traz a cláusula da contestação de cartão. NULL: nenhuma, ou sem a cláusula.';

-- "baixar meus dados"
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3449: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''telefone_guardado'',',
  '''termos_aceitos'', (SELECT jsonb_agg(jsonb_build_object(''versao'', a.versao, ''estabelecimento'', a.shop_id, ''tela'', a.tela, ''em'', a.aceito_em) ORDER BY a.id)
                                FROM private.brizu_termos_aceites AS a WHERE a.user_id = u.id),
           ''telefone_guardado'',');

-- as três de public nascem fechadas ao navegador: a permissão entra com as telas que as chamam (fatias 2 e 4)
-- ── permissões ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION private.brizu_termos_nao_mudam() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_termos_em_vigor() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_termos_exigidos() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_sessao_pode_aceitar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_termos_aceitos(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_publicar_termos(timestamptz, text, text, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_aceitar_termos(integer, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_meus_termos() FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
