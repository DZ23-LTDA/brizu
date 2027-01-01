-- A busca por data respeita o horário especial (item 1.703).
-- A vitrine perguntava só ao horário da semana: um domingo de plantão não aparecia na busca por aquele dia. Dia fechado
-- continua vencendo. A data especial só é lida quando a semana diz "fechado": a loja aberta na semana não paga nada a
-- mais. O filtro de serviço deixa de tratar '%' e '_' digitados como curinga.
-- Da função da busca só muda o corpo: assinatura e permissões ficam.
--
-- Desfazer: docs/deploy/rollback/20261124003703-desfaz-busca-horario-especial.sql
-- Prova: tests/sql/busca-tem-horario.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para, em vez de apagar outra entrega
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- o estabelecimento tem horário especial nesta data? Só se grava com abertura e fechamento válidos: existir é abrir.
-- Função, e não consulta dentro da outra, porque a consulta seria preparada para toda loja da busca, e a função só roda
-- onde a semana diz "fechado" (medido com 5 mil lojas)
CREATE FUNCTION private.brizu_tem_horario_especial(_shop_id uuid, _dia date) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.brizu_horarios_especiais AS e WHERE e.shop_id = _shop_id AND e.dia = _dia)
$$;
REVOKE ALL ON FUNCTION private.brizu_tem_horario_especial(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.brizu_catalogo_atende_no_dia(uuid,date,text)',
  $de$       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035)
       AND EXISTS (
         SELECT 1 FROM public.business_hours AS h
          WHERE h.shop_id = dia.id
            AND h.weekday = extract(dow FROM _data)::int
            AND h.closed = false
            AND h.opens_at IS NOT NULL
            AND h.closes_at IS NOT NULL
            AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
                 AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
       )
$de$,
  $para$       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035); ou, no dia fechado da
       -- semana, um horário especial naquela data (20261124003701)
       AND (EXISTS (
         SELECT 1 FROM public.business_hours AS h
          WHERE h.shop_id = dia.id
            AND h.weekday = extract(dow FROM _data)::int
            AND h.closed = false
            AND h.opens_at IS NOT NULL
            AND h.closes_at IS NOT NULL
            AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
                 AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
       ) OR private.brizu_tem_horario_especial(dia.id, _data))
$para$);
SELECT pg_temp.trocar('public.brizu_catalogo_atende_no_dia(uuid,date,text)',
  $de$            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR private.brizu_normalizar_busca(sv.name)
                    LIKE '%' || private.brizu_normalizar_busca(_servico) || '%')
$de$,
  $para$            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca; '%' e '_' digitados são texto
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR pg_catalog.strpos(private.brizu_normalizar_busca(sv.name),
                                      private.brizu_normalizar_busca(_servico)) > 0)
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
