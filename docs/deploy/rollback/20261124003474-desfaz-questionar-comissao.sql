-- Desfaz 20261124003474. Primeiro o app: as telas de comissão chamam as quatro rotinas daqui.
-- Os valores já corrigidos e as diferenças ficam como estão, pendentes ou pagos; só somem as perguntas, as respostas, o valor de
-- antes e a ligação da diferença com a comissão de origem. Guarde antes, com o comando do roteiro (item 1.214).
-- Depois, regere a ACL do corte: o roteiro atual cita as funções que saem daqui.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- com história a perder, só segue quem disser que já guardou: SET brizu.historico_guardado = 'sim'; na mesma sessão
DO $$
BEGIN
  IF coalesce(current_setting('brizu.historico_guardado', true), '') <> 'sim'
     AND (EXISTS (SELECT 1 FROM private.brizu_questionamentos_de_comissao)
          OR EXISTS (SELECT 1 FROM public.commissions WHERE diferenca_de IS NOT NULL)) THEN
    RAISE EXCEPTION '3474: há perguntas ou diferenças. Guarde-as (roteiro, item 1.214) e rode antes: SET brizu.historico_guardado = ''sim'';';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3474: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_comissoes_resumo(uuid)',
  '''pago_centavos'', r.pago,
                 ''questionadas'', r.questionadas,
                 ''pendentes_questionadas'', r.pendentes_questionadas
',
  '''pago_centavos'', r.pago
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_resumo(uuid)',
  'FILTER (WHERE c.status = ''paid''), 0)::bigint AS pago,
             count(q.id) AS questionadas,
             count(q.id) FILTER (WHERE c.status = ''pending'') AS pendentes_questionadas
        FROM public.commissions c
        -- no máximo uma em aberto por comissão: a junção não repete linha
        LEFT JOIN private.brizu_questionamentos_de_comissao q ON q.commission_id = c.id AND q.situacao = ''aberto''
',
  'FILTER (WHERE c.status = ''paid''), 0)::bigint AS pago
        FROM public.commissions c
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  '''desfeita'', p.desfeita_em IS NOT NULL,
                 ''diferenca_de'', (SELECT to_char(o.created_at AT TIME ZONE v_fuso, ''DD/MM/YYYY'')
                                    FROM public.commissions o WHERE o.id = p.diferenca_de),
                 ''pode_questionar'', _professional_id IS NULL AND public.brizu_dona_da_loja(_shop_id, auth.uid()) IS FALSE
                                      AND private.brizu_bloqueio_do_questionamento(p.id) IS NULL,
                 ''questionamentos'', (
                   SELECT coalesce(jsonb_agg(jsonb_build_object(
                            ''id'', q.id, ''situacao'', q.situacao, ''motivo'', q.motivo, ''texto'', q.texto,
                            ''aberto_em'', to_char(q.aberto_em AT TIME ZONE v_fuso, ''DD/MM/YYYY''),
                            ''resposta'', q.resposta,
                            ''respondido_em'', to_char(q.respondido_em AT TIME ZONE v_fuso, ''DD/MM/YYYY''),
                            ''respondido_por'', CASE WHEN q.respondido_em IS NOT NULL
                                                   THEN coalesce(nullif(btrim(u.full_name), ''''), ''Gestão'') END,
                            ''antes_centavos'', q.antes_centavos, ''depois_centavos'', q.depois_centavos,
                            ''desfeito'', q.desfeito_em IS NOT NULL) ORDER BY q.id), ''[]''::jsonb)
                     FROM private.brizu_questionamentos_de_comissao q
                     LEFT JOIN public.profiles u ON u.id = q.respondido_por
                    WHERE q.commission_id = p.id)
',
  '''desfeita'', p.desfeita_em IS NOT NULL
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  'c.percentual, c.desfeita_em, c.diferenca_de,
',
  'c.percentual, c.desfeita_em,
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  'AND (_situacao IS NULL OR c.status = _situacao
              OR (_situacao = ''questioned'' AND EXISTS (SELECT 1 FROM private.brizu_questionamentos_de_comissao q
                                                        WHERE q.commission_id = c.id AND q.situacao = ''aberto'')))',
  'AND (_situacao IS NULL OR c.status = _situacao)');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  '     OR _situacao NOT IN (''pending'', ''paid'', ''questioned'') THEN',
  '     OR _situacao NOT IN (''pending'', ''paid'') THEN');

DROP TRIGGER zz_questionamento_segue_a_comissao ON public.commissions;
DROP FUNCTION private.brizu_questionamento_segue_a_comissao();
DROP FUNCTION public.brizu_corrigir_comissao(uuid, integer, text);
DROP FUNCTION public.brizu_manter_comissao(bigint, text);
DROP FUNCTION public.brizu_retirar_questionamento(bigint);
DROP FUNCTION public.brizu_questionar_comissao(uuid, text, text);
DROP FUNCTION private.brizu_texto_da_comissao(text, boolean);
DROP FUNCTION private.brizu_bloqueio_do_questionamento(uuid);
DROP TABLE private.brizu_questionamentos_de_comissao;
ALTER TABLE public.commissions DROP COLUMN diferenca_de;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
