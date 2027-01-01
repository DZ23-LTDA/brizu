-- A tela "Horário da equipe" (R62 B2; roteiro, item 1.704) passa a usar as duas funções da 003700, que estavam fechadas.
--
-- A leitura ganha o nome, se a pessoa está ativa e se é quem está lendo ("Meu horário", no perfil): a recepção abre a
-- tela e não lê o cadastro, que tem a comissão.
-- A gravação recusa o dia de trás para frente (18:00 às 09:00) onde o estabelecimento não passa da meia-noite, e o intervalo
-- fora do horário da pessoa. Horário além do funcionamento continua aceito, porque vale só o que cabe nos dois: a tela avisa.
--
-- Desfazer: docs/deploy/rollback/20261124003704-desfaz-tela-do-horario-da-equipe.sql
-- Prova: tests/sql/horario-do-profissional.sql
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

-- o que recusa um dia já no formato certo; nulo: serve. As horas de trabalho e do intervalo são contadas a partir do
-- início do turno, para o que passa da meia-noite.
CREATE FUNCTION private.brizu_recusa_do_turno(_shop_id uuid, _d jsonb)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN _d ->> 'fim' < _d ->> 'inicio' AND _d ->> 'fim' <> '00:00'
         AND NOT EXISTS (SELECT 1 FROM public.business_hours AS h
                          WHERE h.shop_id = _shop_id AND h.weekday = (_d ->> 'weekday')::int
                            AND h.closed = false AND h.closes_at <= h.opens_at)
      THEN 'FIM_ANTES_DO_INICIO'
    WHEN _d ->> 'pausa_inicio' IS NOT NULL
         AND NOT (t.pausa > 0 AND t.pausa < t.volta AND t.volta < t.total)
      THEN 'INTERVALO_FORA'
  END
    FROM (
      SELECT mod(extract(epoch FROM (_d ->> 'pausa_inicio')::time - (_d ->> 'inicio')::time)::int + 86400, 86400) AS pausa,
             mod(extract(epoch FROM (_d ->> 'pausa_fim')::time - (_d ->> 'inicio')::time)::int + 86400, 86400) AS volta,
             coalesce(nullif(mod(extract(epoch FROM (_d ->> 'fim')::time - (_d ->> 'inicio')::time)::int + 86400, 86400), 0), 86400) AS total
    ) AS t
   WHERE (_d ->> 'trabalha')::boolean
$$;
REVOKE ALL ON FUNCTION private.brizu_recusa_do_turno(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.brizu_horarios_dos_profissionais(uuid)',
  $de$jsonb_build_object('professional_id', p.id, 'proprio',$de$,
  $para$jsonb_build_object('professional_id', p.id, 'nome', p.name, 'ativo', p.active, 'eu', coalesce(p.user_id = auth.uid(), false), 'proprio',$para$);
SELECT pg_temp.trocar('public.brizu_salvar_horario_do_profissional(uuid,jsonb,integer,text)',
  $de$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
$de$,
  $para$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
    -- 3704: de trás para frente, ou com o intervalo fora do horário da pessoa
    SELECT jsonb_build_object('ok', false, 'code', t.motivo, 'weekday', (d ->> 'weekday')::int)
      INTO v_recusa
      FROM jsonb_array_elements(_dias) AS d
     CROSS JOIN LATERAL private.brizu_recusa_do_turno(v_loja, d) AS t(motivo)
     WHERE t.motivo IS NOT NULL
     ORDER BY d ->> 'weekday'
     LIMIT 1;
    IF v_recusa IS NOT NULL THEN
      RETURN v_recusa;
    END IF;
$para$);
COMMENT ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text) IS
  'Salva o horário próprio do profissional (sete dias) ou, com _dias nulo, volta ao do estabelecimento: dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, HORARIO, FIM_ANTES_DO_INICIO, INTERVALO_FORA, MUDOU, FICAM_DE_FORA.';

GRANT EXECUTE ON FUNCTION public.brizu_horarios_dos_profissionais(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
