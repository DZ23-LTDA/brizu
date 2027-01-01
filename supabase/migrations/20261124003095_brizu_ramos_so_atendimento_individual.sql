-- R56 (decisão da dona, 2026-12-23): o Brizu atende só atendimento individual com hora marcada.
-- Os ramos 'aulas' e 'cursos' (turmas e matrículas) saem do produto; 'academia' continua, com o mesmo id,
-- como "Pilates e personal". A vitrine e o cadastro já deixaram de oferecê-los (commits da interface,
-- que entram antes ou junto desta migração).
--
-- O que muda no banco:
--   1) shops_ramos_validos (migração 20261124000400) passa a aceitar 15 ramos: sem 'aulas' e 'cursos';
--   2) public.brizu_ramos_texto (migração 20261124000700) deixa de indexar 'aulas' e 'cursos', e o texto
--      de 'academia' fica só 'academia pilates personal trainer' (saem yoga, ioga, musculação, crossfit,
--      funcional e treino). Quem vende aula individual de yoga segue achável pelo nome do serviço, que a
--      busca indexa à parte. As duas buscas da vitrine (search_barber_catalog e _nearby) chamam esta
--      função e não mudam; a função é IMMUTABLE, mas nenhum índice nem coluna gerada depende dela.
--
-- Loja que já tenha 'aulas' ou 'cursos': a migração PARA, sem mudar nada, e diz quantas são. Reclassificar
-- um negócio (o que vira um estúdio de dança?) é decisão de quem cuida da loja, não da migração. Não há
-- produção com esses ramos; só um banco local poderia ter uma loja criada pela tela.
--
-- A tabela é travada ANTES de contar (nenhum cadastro novo com esses ramos entra entre a conferência e a
-- troca da regra); lock_timeout curto para não segurar a fila do app se houver transação longa na tabela.
-- Pré-voo: passo 35. Roteiro: item 1.31.
-- Rollback: docs/deploy/rollback/20261124003095-volta-ramos-aulas-e-cursos.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.shops IN ACCESS EXCLUSIVE MODE;

-- A regra nova também baixa o máximo de 17 para 15 posições. A antiga não exigia ramos sem repetição, então uma
-- loja gravada por fora do cadastro poderia ter 16 ou 17 posições só com ramos válidos: conta-se também essa,
-- para a parada ter mensagem clara em vez do erro genérico da constraint.
DO $$
DECLARE
  v_lojas bigint;
  v_longas bigint;
BEGIN
  SELECT count(*) FILTER (WHERE ramos && ARRAY['aulas', 'cursos']::text[]),
         count(*) FILTER (WHERE cardinality(ramos) > 15)
    INTO v_lojas, v_longas
    FROM public.shops;
  IF v_lojas > 0 THEN
    RAISE EXCEPTION 'R56: % loja(s) ainda têm o ramo ''aulas'' ou ''cursos''; nada foi mudado.', v_lojas
      USING HINT = 'Liste com: SELECT id, name, ramos FROM public.shops WHERE ramos && ARRAY[''aulas'',''cursos'']; '
                || 'troque o ramo de cada uma pelo painel da loja (ou com UPDATE, decidindo o ramo certo do negócio) '
                || 'e rode a migração de novo. O pré-voo (passo 35) mostra a mesma contagem.';
  END IF;
  IF v_longas > 0 THEN
    RAISE EXCEPTION 'R56: % loja(s) têm mais de 15 posições em ramos (a regra nova aceita até 15); nada foi mudado.', v_longas
      USING HINT = 'Liste com: SELECT id, ramos FROM public.shops WHERE cardinality(ramos) > 15; '
                || 'tire os ramos repetidos de cada uma e rode a migração de novo. O pré-voo (passo 35) mostra a mesma contagem.';
  END IF;
END
$$;

ALTER TABLE public.shops DROP CONSTRAINT shops_ramos_validos;
ALTER TABLE public.shops ADD CONSTRAINT shops_ramos_validos CHECK (
  cardinality(ramos) BETWEEN 1 AND 15
  AND array_position(ramos, NULL) IS NULL
  AND ramos <@ ARRAY[
    'barbearia', 'salao', 'nails', 'cilios', 'estetica', 'tattoo', 'massagem',
    'maquiagem', 'depilacao', 'micro', 'clinica', 'podologia', 'bronze',
    'academia', 'holistico'
  ]::text[]
);

CREATE OR REPLACE FUNCTION public.brizu_ramos_texto(_ramos text[])
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path TO 'pg_catalog'
  AS $$
  SELECT coalesce(string_agg(
    CASE r
      WHEN 'barbearia' THEN 'barbearia barbeiro barba corte masculino visagismo'
      WHEN 'salao' THEN 'salão salao cabelo cabeleireiro cabeleireira corte escova coloração coloracao'
      WHEN 'nails' THEN 'unhas unha manicure pedicure esmaltação esmaltacao gel nail'
      WHEN 'cilios' THEN 'cílios cilios sobrancelha sobrancelhas lash brow design'
      WHEN 'estetica' THEN 'estética estetica spa facial corporal limpeza de pele drenagem'
      WHEN 'tattoo' THEN 'tattoo tatuagem tatuador piercing'
      WHEN 'massagem' THEN 'massagem massoterapia relaxante bem-estar bem estar'
      WHEN 'maquiagem' THEN 'maquiagem make maquiador maquiadora noiva'
      WHEN 'depilacao' THEN 'depilação depilacao cera laser'
      WHEN 'micro' THEN 'micropigmentação micropigmentacao sobrancelha lábios labios'
      WHEN 'clinica' THEN 'clínica clinica harmonização harmonizacao estética estetica avançada avancada botox'
      WHEN 'podologia' THEN 'podologia podólogo podologo pés pes unha encravada'
      WHEN 'bronze' THEN 'bronzeamento bronze'
      WHEN 'academia' THEN 'academia pilates personal trainer'
      WHEN 'holistico' THEN 'terapias integrativas terapia reiki acupuntura aromaterapia reflexologia holística holistica'
      ELSE ''
    END, ' '), '')
  FROM unnest(coalesce(_ramos, ARRAY[]::text[])) AS r
$$;

COMMENT ON FUNCTION public.brizu_ramos_texto(text[]) IS
  'Brizu: palavras de busca (nome + sinônimos) dos ramos de uma empresa. Sem aulas e cursos desde o R56.';

REVOKE ALL ON FUNCTION public.brizu_ramos_texto(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.brizu_ramos_texto(text[]) TO anon, authenticated, service_role;

COMMENT ON COLUMN public.shops.ramos IS
  'Brizu: ramos de atividade da empresa (o primeiro é o principal). Lista em src/lib/loja/ramos.ts; sem aulas e cursos desde o R56.';

COMMIT;
