-- Desfaz 20261124003095 (R56: ramos só de atendimento individual).
-- Volta a regra de 17 ramos (com 'aulas' e 'cursos') e o texto de busca da 20261124000700. Não há dado a
-- desfazer: a migração não mudou nenhuma loja (ela para se houver loja com esses ramos). Pode rodar com o
-- app no ar; a interface nova não oferece os dois ramos, então nada passa a gravá-los.
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.shops DROP CONSTRAINT shops_ramos_validos;
ALTER TABLE public.shops ADD CONSTRAINT shops_ramos_validos CHECK (
  cardinality(ramos) BETWEEN 1 AND 17
  AND array_position(ramos, NULL) IS NULL
  AND ramos <@ ARRAY[
    'barbearia', 'salao', 'nails', 'cilios', 'estetica', 'tattoo', 'massagem',
    'maquiagem', 'depilacao', 'micro', 'clinica', 'podologia', 'bronze',
    'academia', 'aulas', 'holistico', 'cursos'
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
      WHEN 'academia' THEN 'academia pilates yoga ioga personal trainer musculação musculacao funcional treino crossfit'
      WHEN 'aulas' THEN 'aulas aula dança danca lutas luta jiu-jitsu muay thai boxe meditação meditacao hidroginástica hidroginastica natação natacao'
      WHEN 'holistico' THEN 'terapias integrativas terapia reiki acupuntura aromaterapia reflexologia holística holistica'
      WHEN 'cursos' THEN 'cursos curso escola escola de beleza workshop formação formacao'
      ELSE r
    END, ' '), '')
  FROM unnest(coalesce(_ramos, ARRAY[]::text[])) AS r
$$;

COMMENT ON FUNCTION public.brizu_ramos_texto(text[]) IS
  'Brizu: palavras de busca (nome + sinônimos) dos ramos de uma empresa.';

REVOKE ALL ON FUNCTION public.brizu_ramos_texto(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.brizu_ramos_texto(text[]) TO anon, authenticated, service_role;


COMMENT ON COLUMN public.shops.ramos IS
  'Brizu: ramos de atividade da empresa (o primeiro é o principal). Lista em src/lib/ramos.ts.';

DO $conferir$
BEGIN
  IF public.brizu_ramos_texto(ARRAY['aulas']) NOT LIKE '%dança%' THEN
    RAISE EXCEPTION 'o texto de busca de aulas não voltou';
  END IF;
  IF NOT pg_get_constraintdef((SELECT oid FROM pg_constraint
                                WHERE conname = 'shops_ramos_validos'
                                  AND conrelid = 'public.shops'::regclass)) LIKE '%cursos%' THEN
    RAISE EXCEPTION 'a regra de ramos não voltou a aceitar cursos';
  END IF;
END
$conferir$;

COMMIT;
