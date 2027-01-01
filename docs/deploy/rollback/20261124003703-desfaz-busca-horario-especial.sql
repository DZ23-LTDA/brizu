-- Desfaz 20261124003703: a busca por data volta a olhar só o horário da semana. Nenhum dado muda.
-- Rode ANTES do desfazer da 003701, que apaga a tabela lida aqui.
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

SELECT pg_temp.trocar('public.brizu_catalogo_atende_no_dia(uuid,date,text)',
  $de$            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca; '%' e '_' digitados são texto
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR pg_catalog.strpos(private.brizu_normalizar_busca(sv.name),
                                      private.brizu_normalizar_busca(_servico)) > 0)
$de$,
  $para$            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR private.brizu_normalizar_busca(sv.name)
                    LIKE '%' || private.brizu_normalizar_busca(_servico) || '%')
$para$);
SELECT pg_temp.trocar('public.brizu_catalogo_atende_no_dia(uuid,date,text)',
  $de$       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035); ou, no dia fechado da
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
$de$,
  $para$       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035)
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
$para$);

DROP FUNCTION private.brizu_tem_horario_especial(uuid, date);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
