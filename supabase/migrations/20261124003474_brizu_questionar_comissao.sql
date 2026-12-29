-- O profissional questiona a própria comissão, e a dona ou a sócia mantém ou corrige (item 1.214, primeira parte).
--  1. private.brizu_questionamentos_de_comissao guarda a pergunta, a resposta e o valor antes e depois. Um aberto por
--     comissão; no máximo dois respondidos; até 90 dias depois de a comissão nascer ou ser paga.
--  2. Corrigir muda o valor de verdade. Pendente: a própria linha passa a valer o valor certo. Paga: a linha paga nunca é
--     reescrita, e a diferença vira uma comissão nova, pendente, ligada a ela (commissions.diferenca_de). Se pagou a mais,
--     o app não desconta sozinho.
--  3. Quem corrige sem ter havido pergunta usa a mesma rotina, e o histórico fica igual.
--  4. Nada trava o pagamento. A tela avisa quantas das pendentes estão questionadas.
--  5. Sessão de pacote desfeita cancela a comissão e, refeita, calcula de novo: o que foi perguntado ou corrigido antes deixa
--     de valer e o histórico diz isso. A diferença segue a comissão de origem.
-- Administração, gerência e recepção continuam sem ver comissões; quem delas atende questiona só as próprias.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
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

ALTER TABLE public.commissions
  ADD COLUMN diferenca_de uuid REFERENCES public.commissions (id) ON DELETE CASCADE;
COMMENT ON COLUMN public.commissions.diferenca_de IS
  'Diferença de uma comissão corrigida depois de paga: a comissão de origem, que não muda.';
CREATE INDEX commissions_diferenca_de_idx ON public.commissions (diferenca_de) WHERE diferenca_de IS NOT NULL;

CREATE TABLE private.brizu_questionamentos_de_comissao (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  commission_id uuid NOT NULL REFERENCES public.commissions (id) ON DELETE CASCADE,
  -- 'encerrado': a comissão foi cancelada com a pergunta em aberto
  situacao text NOT NULL CHECK (situacao IN ('aberto', 'retirado', 'mantida', 'corrigida', 'encerrado')),
  -- sem motivo: a dona corrigiu sem ninguém perguntar
  motivo text CHECK (motivo IN ('valor', 'percentual', 'servico', 'outro')),
  texto text CHECK (length(texto) <= 300),
  aberto_em timestamp with time zone NOT NULL DEFAULT now(),
  aberto_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  resposta text CHECK (length(resposta) <= 300),
  respondido_em timestamp with time zone,
  respondido_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  antes_centavos bigint,
  depois_centavos bigint,
  desfeito_em timestamp with time zone,
  CHECK (motivo IS NOT NULL OR situacao = 'corrigida'),
  CHECK ((situacao = 'corrigida') = (antes_centavos IS NOT NULL AND depois_centavos IS NOT NULL))
);
COMMENT ON TABLE private.brizu_questionamentos_de_comissao IS
  'Pergunta do profissional sobre a própria comissão, resposta e valor antes e depois. Só as rotinas do banco leem e gravam.';
CREATE UNIQUE INDEX brizu_questionamentos_um_aberto ON private.brizu_questionamentos_de_comissao (commission_id)
  WHERE situacao = 'aberto';
CREATE INDEX brizu_questionamentos_comissao_idx ON private.brizu_questionamentos_de_comissao (commission_id);
CREATE INDEX brizu_questionamentos_aberto_por_idx ON private.brizu_questionamentos_de_comissao (aberto_por) WHERE aberto_por IS NOT NULL;
CREATE INDEX brizu_questionamentos_respondido_por_idx ON private.brizu_questionamentos_de_comissao (respondido_por)
  WHERE respondido_por IS NOT NULL;
ALTER TABLE private.brizu_questionamentos_de_comissao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_questionamentos_de_comissao FROM PUBLIC, anon, authenticated, service_role;

-- por que esta comissão não pode ser questionada agora, ou NULL. O prazo e o limite estão só aqui
CREATE FUNCTION private.brizu_bloqueio_do_questionamento(_commission_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
           WHEN c.status IS NULL OR c.status = 'canceled' THEN 'cancelada'
           -- a diferença já paga faz parte da conta da original: é a original que se questiona e se corrige
           WHEN c.status = 'paid' AND c.diferenca_de IS NOT NULL THEN 'diferenca_paga'
           WHEN greatest(c.created_at, c.paid_at) < statement_timestamp() - interval '90 days' THEN 'prazo'
           WHEN q.abertos > 0 THEN 'ja_aberto'
           WHEN q.respondidos >= 2 THEN 'limite'
         END
    FROM (SELECT count(*) FILTER (WHERE x.situacao = 'aberto') AS abertos,
                 count(*) FILTER (WHERE x.motivo IS NOT NULL AND x.situacao IN ('mantida', 'corrigida') AND x.desfeito_em IS NULL)
                   AS respondidos
            FROM private.brizu_questionamentos_de_comissao x WHERE x.commission_id = _commission_id) q
    LEFT JOIN public.commissions c ON c.id = _commission_id
$$;
REVOKE ALL ON FUNCTION private.brizu_bloqueio_do_questionamento(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o texto que vai para o histórico: aparado, sem linha em branco, até 300 letras
CREATE FUNCTION private.brizu_texto_da_comissao(_texto text, _obrigatorio boolean)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_texto text := nullif(btrim(_texto, E' \t\r\n'), '');
BEGIN
  IF length(v_texto) > 300 OR (v_texto IS NULL AND _obrigatorio) THEN
    RAISE EXCEPTION 'comissoes: texto inválido' USING ERRCODE = '22023';
  END IF;
  RETURN v_texto;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_texto_da_comissao(text, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_questionar_comissao(_commission_id uuid, _motivo text, _texto text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_texto text;
  v_bloqueio text;
BEGIN
  -- a autorização vem antes da trava. Dona e sócia corrigem, não questionam
  SELECT c.shop_id INTO v_loja
    FROM public.commissions c
    JOIN public.my_professional_records() m ON m.id = c.professional_id AND m.shop_id = c.shop_id
   WHERE c.id = _commission_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT FALSE THEN
    RAISE EXCEPTION 'comissoes: questionamento não autorizado' USING ERRCODE = '42501';
  END IF;
  IF _motivo IS NULL OR _motivo NOT IN ('valor', 'percentual', 'servico', 'outro') THEN
    RAISE EXCEPTION 'comissoes: motivo inválido' USING ERRCODE = '22023';
  END IF;
  v_texto := private.brizu_texto_da_comissao(_texto, _motivo = 'outro');
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.commissions c WHERE c.id = _commission_id FOR NO KEY UPDATE;
  v_bloqueio := private.brizu_bloqueio_do_questionamento(_commission_id);
  IF v_bloqueio IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_bloqueio);
  END IF;
  INSERT INTO private.brizu_questionamentos_de_comissao (commission_id, situacao, motivo, texto, aberto_por)
  VALUES (_commission_id, 'aberto', _motivo, v_texto, auth.uid());
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_questionar_comissao(uuid, text, text) IS
  'O profissional questiona a própria comissão. Não muda valor nem trava pagamento. Só a própria (42501).';

CREATE FUNCTION public.brizu_retirar_questionamento(_questionamento_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT c.shop_id INTO v_loja
    FROM private.brizu_questionamentos_de_comissao q
    JOIN public.commissions c ON c.id = q.commission_id
    JOIN public.my_professional_records() m ON m.id = c.professional_id AND m.shop_id = c.shop_id
   WHERE q.id = _questionamento_id;
  IF auth.uid() IS NULL OR v_loja IS NULL THEN
    RAISE EXCEPTION 'comissoes: questionamento não autorizado' USING ERRCODE = '42501';
  END IF;
  -- retirar encerra: vale com o plano vencido, não com o estabelecimento suspenso
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE private.brizu_questionamentos_de_comissao q SET situacao = 'retirado'
   WHERE q.id = _questionamento_id AND q.situacao = 'aberto';
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_retirar_questionamento(bigint) IS
  'O profissional desiste do próprio questionamento em aberto. Falso se ele já foi respondido.';

CREATE FUNCTION public.brizu_manter_comissao(_questionamento_id bigint, _resposta text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_resposta text;
BEGIN
  SELECT c.shop_id INTO v_loja
    FROM private.brizu_questionamentos_de_comissao q JOIN public.commissions c ON c.id = q.commission_id
   WHERE q.id = _questionamento_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  v_resposta := private.brizu_texto_da_comissao(_resposta, true);
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  UPDATE private.brizu_questionamentos_de_comissao q
     SET situacao = 'mantida', resposta = v_resposta, respondido_em = now(), respondido_por = auth.uid()
   WHERE q.id = _questionamento_id AND q.situacao = 'aberto';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ja_respondido');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_manter_comissao(bigint, text) IS
  'Responde um questionamento mantendo o valor. Só a dona e a sócia (42501).';

CREATE FUNCTION public.brizu_corrigir_comissao(_commission_id uuid, _centavos integer, _resposta text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_original uuid;
  v_resposta text;
  c record;
  v_pago bigint; -- na hora de criar a diferença: o que já está coberto
  v_antes bigint;
BEGIN
  SELECT x.shop_id, x.diferenca_de INTO v_loja, v_original FROM public.commissions x WHERE x.id = _commission_id;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _centavos IS NULL OR _centavos NOT BETWEEN 1 AND 10000000 THEN
    RAISE EXCEPTION 'comissoes: valor inválido' USING ERRCODE = '22023';
  END IF;
  v_resposta := private.brizu_texto_da_comissao(_resposta, true);
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;

  -- a original e as diferenças dela, na ordem em que dz23_pay_commissions trava: pagar e corrigir juntos esperam, sem impasse
  PERFORM 1 FROM public.commissions x
    WHERE x.id = coalesce(v_original, _commission_id) OR x.diferenca_de = coalesce(v_original, _commission_id)
    ORDER BY x.id FOR UPDATE;
  -- quem paga trava a mesma linha: o que valer depois da trava decide se é correção ou diferença
  SELECT x.shop_id, x.professional_id, x.status, round(x.amount * 100)::bigint AS centavos INTO c
    FROM public.commissions x WHERE x.id = _commission_id FOR UPDATE;
  IF c.status = 'canceled' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'cancelada');
  ELSIF c.status = 'paid' AND v_original IS NOT NULL THEN
    -- diferença de diferença sairia da conta da original
    RETURN jsonb_build_object('ok', false, 'code', 'diferenca_paga');
  END IF;
  v_antes := c.centavos;
  IF c.status = 'paid' THEN
    -- a paga vale o que foi pago mais as diferenças que já nasceram dela; a que nasceu durante a espera é travada aqui
    PERFORM 1 FROM public.commissions d WHERE d.diferenca_de = _commission_id ORDER BY d.id FOR UPDATE;
    SELECT c.centavos + coalesce(sum(round(d.amount * 100)) FILTER (WHERE d.status = 'paid'), 0)::bigint,
           c.centavos + coalesce(sum(round(d.amount * 100)), 0)::bigint
      INTO v_pago, v_antes
      FROM public.commissions d WHERE d.diferenca_de = _commission_id AND d.status <> 'canceled';
  END IF;
  IF _centavos = v_antes THEN
    RETURN jsonb_build_object('ok', false, 'code', 'mesmo_valor');
  ELSIF c.status = 'paid' AND _centavos < v_pago THEN
    RETURN jsonb_build_object('ok', false, 'code', 'menor_que_o_pago');
  END IF;

  IF c.status = 'paid' THEN
    IF _centavos < v_antes THEN
      -- baixou: as diferenças por pagar saem, e fica uma só com o que resta
      UPDATE public.commissions d SET status = 'canceled' WHERE d.diferenca_de = _commission_id AND d.status = 'pending';
    ELSE
      v_pago := v_antes;
    END IF;
    IF _centavos > v_pago THEN
      INSERT INTO public.commissions (shop_id, professional_id, amount, status, diferenca_de)
      VALUES (c.shop_id, c.professional_id, (_centavos - v_pago) / 100.0, 'pending', _commission_id);
    END IF;
  ELSE
    UPDATE public.commissions x SET amount = _centavos / 100.0 WHERE x.id = _commission_id;
  END IF;

  UPDATE private.brizu_questionamentos_de_comissao q
     SET situacao = 'corrigida', resposta = v_resposta, respondido_em = now(), respondido_por = auth.uid(),
         antes_centavos = v_antes, depois_centavos = _centavos
   WHERE q.commission_id = _commission_id AND q.situacao = 'aberto';
  IF NOT FOUND THEN
    INSERT INTO private.brizu_questionamentos_de_comissao
      (commission_id, situacao, resposta, respondido_em, respondido_por, antes_centavos, depois_centavos)
    VALUES (_commission_id, 'corrigida', v_resposta, now(), auth.uid(), v_antes, _centavos);
  END IF;
  RETURN jsonb_build_object('ok', true, 'diferenca_centavos', CASE WHEN c.status = 'paid' AND _centavos > v_pago THEN _centavos - v_pago END);
END;
$$;
COMMENT ON FUNCTION public.brizu_corrigir_comissao(uuid, integer, text) IS
  'Põe o valor certo na comissão pendente ou, se já foi paga, cria a diferença a pagar. Só a dona e a sócia (42501).';

REVOKE ALL ON FUNCTION public.brizu_questionar_comissao(uuid, text, text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_retirar_questionamento(bigint) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_manter_comissao(bigint, text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_corrigir_comissao(uuid, integer, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_questionar_comissao(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_retirar_questionamento(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_manter_comissao(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_corrigir_comissao(uuid, integer, text) TO authenticated;

CREATE FUNCTION private.brizu_questionamento_segue_a_comissao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF NEW.status = 'canceled' AND OLD.status <> 'canceled' THEN
    UPDATE private.brizu_questionamentos_de_comissao q
       SET situacao = CASE q.situacao WHEN 'aberto' THEN 'encerrado' ELSE q.situacao END, desfeito_em = now()
     WHERE q.commission_id = NEW.id AND q.desfeito_em IS NULL AND q.situacao <> 'retirado';
  END IF;
  -- a paga cujo atendimento foi desfeito, ou refeito: a diferença por pagar sai e volta; a já paga ganha a mesma marca.
  -- A cancelada por uma correção não tem a marca, e não volta
  IF (NEW.desfeita_em IS NULL) <> (OLD.desfeita_em IS NULL) THEN
    UPDATE public.commissions d
       SET status = CASE WHEN d.status = 'paid' THEN 'paid' WHEN NEW.desfeita_em IS NULL THEN 'pending' ELSE 'canceled' END,
           desfeita_em = NEW.desfeita_em
     WHERE d.diferenca_de = NEW.id AND (d.status <> 'canceled' OR d.desfeita_em IS NOT NULL);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_questionamento_segue_a_comissao() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_questionamento_segue_a_comissao
  AFTER UPDATE OF status, desfeita_em ON public.commissions
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.desfeita_em IS DISTINCT FROM NEW.desfeita_em)
  EXECUTE FUNCTION private.brizu_questionamento_segue_a_comissao();

-- a lista: a mesma para o profissional e para a dona, agora com o histórico, a origem da diferença e o filtro
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  '     OR _situacao NOT IN (''pending'', ''paid'') THEN',
  '     OR _situacao NOT IN (''pending'', ''paid'', ''questioned'') THEN');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  'AND (_situacao IS NULL OR c.status = _situacao)',
  'AND (_situacao IS NULL OR c.status = _situacao
              OR (_situacao = ''questioned'' AND EXISTS (SELECT 1 FROM private.brizu_questionamentos_de_comissao q
                                                        WHERE q.commission_id = c.id AND q.situacao = ''aberto'')))');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  'c.percentual, c.desfeita_em,
',
  'c.percentual, c.desfeita_em, c.diferenca_de,
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  '''desfeita'', p.desfeita_em IS NOT NULL
',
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
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_resumo(uuid)',
  'FILTER (WHERE c.status = ''paid''), 0)::bigint AS pago
        FROM public.commissions c
',
  'FILTER (WHERE c.status = ''paid''), 0)::bigint AS pago,
             count(q.id) AS questionadas,
             count(q.id) FILTER (WHERE c.status = ''pending'') AS pendentes_questionadas
        FROM public.commissions c
        -- no máximo uma em aberto por comissão: a junção não repete linha
        LEFT JOIN private.brizu_questionamentos_de_comissao q ON q.commission_id = c.id AND q.situacao = ''aberto''
');
SELECT pg_temp.trocar(
  'public.brizu_comissoes_resumo(uuid)',
  '''pago_centavos'', r.pago
',
  '''pago_centavos'', r.pago,
                 ''questionadas'', r.questionadas,
                 ''pendentes_questionadas'', r.pendentes_questionadas
');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
