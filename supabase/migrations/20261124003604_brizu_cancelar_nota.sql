-- Cancelar a nota fiscal pelo app (R66, fatia 5).
--
--  - Só dona e sócia pedem, só de nota emitida, com motivo e por quê. Plano vencido e loja suspensa cancelam.
--  - Um pedido vivo por nota. A nota só vira "cancelada" quando o emissor confirma; o XML e o PDF continuam guardados.
--  - Resposta perdida fica "conferindo". O app pergunta antes de repetir, e o motor consulta o órgão antes de reenviar.
--    Depois de 24 horas sem desfecho a consulta para ("sem_definicao"): a tela manda conferir no emissor, a dona recebe um
--    e-mail e a rotina responde 503 por um dia. "Conferir de novo" abre outras 24 horas.
--  - Com o cancelamento confirmado, a comanda aceita outra nota.
--  - Devolver dinheiro não depende disto: nada aqui olha nem trava a devolução.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_nota_cancelamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nota_id uuid NOT NULL REFERENCES private.brizu_notas(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  estado text NOT NULL DEFAULT 'pedido' CHECK (estado IN (
    'pedido', 'conferindo', 'cancelada', 'recusada', 'fora_do_prazo', 'sem_definicao')),
  -- por que cancelar, na escolha da tela e nas palavras de quem pediu: as duas vão para o emissor
  razao text NOT NULL CHECK (razao IN ('erro', 'nao_prestado', 'outro')),
  explicacao text NOT NULL CHECK (char_length(btrim(explicacao)) BETWEEN 15 AND 255),
  -- o que o emissor respondeu
  motivo text,
  detalhe text CHECK (char_length(detalhe) <= 500),
  -- a fila
  reserva uuid,
  reservada_ate timestamptz,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  tentativas integer NOT NULL DEFAULT 0,
  -- quando a consulta para
  ate timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  -- o e-mail do pedido sem definição: quando tentar, e quando saiu
  avisar_em timestamptz,
  avisada_em timestamptz,
  mudou_em timestamptz NOT NULL DEFAULT now(),
  pedido_em timestamptz NOT NULL DEFAULT now(),
  pedido_por uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
COMMENT ON TABLE private.brizu_nota_cancelamentos IS
  'Cada pedido de cancelamento de nota: quem, quando, por quê e o que o emissor respondeu (20261124003604). Só o servidor, pelas funções brizu_cancelamento_* e brizu_cancelamentos_*.';
CREATE UNIQUE INDEX brizu_nota_cancelamentos_um_vivo ON private.brizu_nota_cancelamentos (nota_id)
  WHERE estado IN ('pedido', 'conferindo', 'sem_definicao');
CREATE INDEX brizu_nota_cancelamentos_da_nota ON private.brizu_nota_cancelamentos (nota_id, pedido_em);
CREATE INDEX brizu_nota_cancelamentos_da_loja ON private.brizu_nota_cancelamentos (shop_id);
CREATE INDEX brizu_nota_cancelamentos_a_fazer ON private.brizu_nota_cancelamentos (proxima_em)
  WHERE estado IN ('pedido', 'conferindo');
REVOKE ALL ON TABLE private.brizu_nota_cancelamentos FROM PUBLIC, anon, authenticated, service_role;

-- Uma nota viva por comanda: a cancelada deixa de contar. O pedido da nota usa a mesma regra.
DROP INDEX private.brizu_notas_uma_viva;
CREATE UNIQUE INDEX brizu_notas_uma_viva ON private.brizu_notas (comanda_id, ambiente)
  WHERE estado NOT IN ('recusada', 'cancelada');
-- a troca é na definição que estiver no banco, e falha se o trecho não aparecer exatamente uma vez. Nesta forma ela é lida
-- também por tests/support/schema-brizu.ts
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003604: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_nota_pedir(uuid, uuid, uuid, text, text)',
  $de$ON CONFLICT (comanda_id, ambiente) WHERE estado <> 'recusada' DO NOTHING$de$,
  $para$ON CONFLICT (comanda_id, ambiente) WHERE estado NOT IN ('recusada', 'cancelada') DO NOTHING$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- Pede o cancelamento. Num pedido "sem definição", volta a conferir o MESMO pedido: _razao e _explicacao não mudam nada.
CREATE FUNCTION public.brizu_cancelamento_pedir(_shop_id uuid, _nota_id uuid, _quem uuid, _razao text, _explicacao text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  n private.brizu_notas%ROWTYPE;
  v_vivo private.brizu_nota_cancelamentos%ROWTYPE;
BEGIN
  IF public.brizu_dona_da_loja(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'nao_encontrada';
  END IF;
  -- a trava faz o segundo clique esperar o primeiro; o resultado do emissor usa a mesma, na mesma ordem
  SELECT * INTO n FROM private.brizu_notas x WHERE x.id = _nota_id AND x.shop_id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrada';
  END IF;
  IF n.estado = 'cancelada' THEN
    RETURN 'ja_cancelada';
  ELSIF n.estado <> 'emitida' THEN
    RETURN 'nao_emitida';
  END IF;
  SELECT * INTO v_vivo FROM private.brizu_nota_cancelamentos c
   WHERE c.nota_id = n.id AND c.estado IN ('pedido', 'conferindo', 'sem_definicao') FOR UPDATE;
  IF v_vivo.estado IN ('pedido', 'conferindo') THEN
    RETURN 'ja_pedido';
  END IF;
  -- sem a chave deste CNPJ ninguém atende o pedido
  IF NOT EXISTS (SELECT 1 FROM private.brizu_emissor_pronto(_shop_id) e
                  WHERE e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador) THEN
    RETURN 'falta_configurar';
  END IF;
  IF v_vivo.id IS NOT NULL THEN
    UPDATE private.brizu_nota_cancelamentos c
       SET estado = 'conferindo', motivo = NULL, detalhe = NULL, proxima_em = now(), tentativas = 0,
           ate = now() + interval '24 hours', avisar_em = NULL, avisada_em = NULL, mudou_em = now()
     WHERE c.id = v_vivo.id;
    RETURN 'ok';
  END IF;
  IF _razao IS NULL OR _razao NOT IN ('erro', 'nao_prestado', 'outro')
     OR char_length(btrim(_explicacao)) BETWEEN 15 AND 255 IS NOT TRUE THEN
    RETURN 'motivo_invalido';
  END IF;
  INSERT INTO private.brizu_nota_cancelamentos (nota_id, shop_id, razao, explicacao, pedido_por)
  VALUES (n.id, _shop_id, _razao, btrim(_explicacao), _quem);
  RETURN 'ok';
END;
$$;

-- A rotina pega os próximos pedidos por 5 minutos.
CREATE FUNCTION public.brizu_cancelamentos_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, id_no_emissor uuid,
              razao text, explicacao text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH vez AS (
    SELECT c.id FROM private.brizu_nota_cancelamentos c
      JOIN private.brizu_notas n ON n.id = c.nota_id
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
     WHERE c.estado IN ('pedido', 'conferindo') AND c.proxima_em <= now() AND c.ate > now()
       AND (c.reservada_ate IS NULL OR c.reservada_ate < now())
     ORDER BY c.proxima_em, c.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF c SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_nota_cancelamentos c
       -- daqui em diante o servidor pode cair no meio, e ninguém saberia se o pedido chegou
       SET estado = 'conferindo', reserva = gen_random_uuid(), reservada_ate = now() + interval '5 minutes',
           tentativas = c.tentativas + 1,
           mudou_em = CASE WHEN c.estado = 'pedido' THEN now() ELSE c.mudou_em END
      FROM vez WHERE c.id = vez.id
    RETURNING c.*
  )
  SELECT m.id, m.reserva, m.shop_id, n.emissor, n.ambiente, e.chave_cifrada, n.id_no_emissor, m.razao, m.explicacao
    FROM minha m
    JOIN private.brizu_notas n ON n.id = m.nota_id
    JOIN private.brizu_emissor_da_loja e ON e.shop_id = m.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                        AND e.cnpj_conferido = n.cnpj_prestador;
END;
$$;

-- O que o emissor disse do pedido reservado. "incerta" = ninguém sabe: continua conferindo.
CREATE FUNCTION public.brizu_cancelamento_resultado(
  _id uuid, _reserva uuid, _resposta text, _motivo text, _detalhe text, _espera_segundos integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_nota uuid;
BEGIN
  IF _resposta IS NULL OR _resposta NOT IN ('cancelada', 'recusada', 'fora_do_prazo', 'incerta') THEN
    RAISE EXCEPTION 'resposta inválida' USING ERRCODE = '22023';
  END IF;
  -- a nota primeiro, como em brizu_cancelamento_pedir
  SELECT n.id INTO v_nota FROM private.brizu_notas n
   WHERE n.id = (SELECT c.nota_id FROM private.brizu_nota_cancelamentos c WHERE c.id = _id) FOR UPDATE;
  UPDATE private.brizu_nota_cancelamentos c
     SET estado = CASE _resposta WHEN 'incerta' THEN 'conferindo' ELSE _resposta END,
         motivo = _motivo, detalhe = left(_detalhe, 500), reserva = NULL, reservada_ate = NULL,
         mudou_em = CASE WHEN _resposta <> 'incerta' OR _motivo IS DISTINCT FROM c.motivo THEN now() ELSE c.mudou_em END,
         -- 1, 5, 15 e 60 minutos; depois, a cada 3 horas. Nunca antes do que o emissor pediu
         proxima_em = now() + greatest(
           CASE c.tentativas WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes' WHEN 3 THEN interval '15 minutes'
                             WHEN 4 THEN interval '1 hour' ELSE interval '3 hours' END,
           make_interval(secs => least(greatest(coalesce(_espera_segundos, 0), 0), 86400)))
   -- reserva vencida e pega por outro, ou pedido já decidido: não vale
   WHERE c.id = _id AND c.reserva = _reserva AND c.estado = 'conferindo';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF _resposta = 'cancelada' THEN
    UPDATE private.brizu_notas n SET estado = 'cancelada', motivo = NULL, detalhe = NULL, mudou_em = now()
     WHERE n.id = v_nota AND n.estado = 'emitida';
  END IF;
  RETURN true;
END;
$$;

-- Para os pedidos que passaram de 24 horas, e devolve os sem definição: quantos no último dia (para a plataforma) e quem
-- avisar, de hora em hora até o e-mail sair. A rotina chama sempre, mesmo com o motor desligado: a consulta tem fim.
CREATE FUNCTION public.brizu_cancelamentos_sem_definicao()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_parados jsonb;
BEGIN
  UPDATE private.brizu_nota_cancelamentos c
     SET estado = 'sem_definicao', reserva = NULL, reservada_ate = NULL, mudou_em = now()
   WHERE c.estado IN ('pedido', 'conferindo') AND c.ate <= now() AND (c.reservada_ate IS NULL OR c.reservada_ate < now());
  WITH agora AS (
    UPDATE private.brizu_nota_cancelamentos c SET avisar_em = now() + interval '1 hour'
     WHERE c.estado = 'sem_definicao' AND c.avisada_em IS NULL AND (c.avisar_em IS NULL OR c.avisar_em <= now())
    RETURNING c.shop_id
  )
  SELECT jsonb_build_object(
    'quantas', (SELECT count(*) FROM private.brizu_nota_cancelamentos c
                 WHERE c.estado = 'sem_definicao' AND c.mudou_em > now() - interval '1 day'),
    'avisar', coalesce((SELECT jsonb_agg(DISTINCT a.shop_id) FROM agora a), '[]'::jsonb))
    INTO v_parados;
  RETURN v_parados;
END;
$$;

CREATE FUNCTION public.brizu_cancelamento_avisado(_shop_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_nota_cancelamentos c SET avisada_em = now()
   WHERE c.shop_id = _shop_id AND c.estado = 'sem_definicao' AND c.avisar_em IS NOT NULL AND c.avisada_em IS NULL;
$$;

-- Igual à da 20261124003603, com o cancelamento e as notas canceladas antes da atual. A explicação e o texto do emissor só
-- vão para quem pode cancelar.
CREATE OR REPLACE FUNCTION public.brizu_nota_ver(_shop_id uuid, _comanda_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH notas AS (
    SELECT n.*, a.numero, a.xml IS NOT NULL AS tem_xml, a.pdf IS NOT NULL AS tem_pdf,
           row_number() OVER (ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC) AS ordem
      FROM private.brizu_notas n LEFT JOIN private.brizu_nota_arquivos a ON a.nota_id = n.id
     WHERE n.comanda_id = _comanda_id
  )
  SELECT jsonb_build_object(
    'usa_emissor', EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'recusa', q.recusa, 'valor_centavos', q.valor_centavos, 'pode_cancelar', p.dona,
    -- a nota não muda sozinha quando o dinheiro volta: a tela lembra que ela continua valendo
    'dinheiro_voltou', EXISTS (SELECT 1 FROM private.brizu_devolucoes_de_balcao d
                                WHERE d.comanda_id = c.id AND d.desfeita_em IS NULL)
                    OR EXISTS (SELECT 1 FROM public.customer_payments k
                                WHERE k.appointment_id = c.appointment_id AND (k.refunded_cents > 0 OR k.status = 'CHARGEBACK')),
    'nota', (
      SELECT jsonb_build_object('estado', n.estado, 'motivo', n.motivo, 'detalhe', n.detalhe, 'de_teste', n.ambiente <> 'producao',
                                'valor_centavos', n.valor_centavos, 'mudou_em', n.mudou_em, 'id', n.id, 'numero', n.numero,
                                'tem_xml', n.tem_xml, 'tem_pdf', n.tem_pdf,
                                'cancelamento', (
        SELECT jsonb_build_object('estado', k.estado, 'motivo', k.motivo, 'mudou_em', k.mudou_em)
               || CASE WHEN p.dona THEN jsonb_build_object('detalhe', k.detalhe, 'explicacao', k.explicacao) ELSE '{}'::jsonb END
          FROM private.brizu_nota_cancelamentos k WHERE k.nota_id = n.id ORDER BY k.pedido_em DESC, k.id LIMIT 1))
        FROM notas n WHERE n.ordem = 1),
    'canceladas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', n.id, 'numero', n.numero, 'tem_xml', n.tem_xml, 'tem_pdf', n.tem_pdf,
                                          'mudou_em', n.mudou_em) ORDER BY n.ordem)
        FROM notas n WHERE n.ordem > 1 AND n.estado = 'cancelada'), '[]'::jsonb))
    FROM public.comandas c, private.brizu_nota_conta(c.id) q,
         LATERAL (SELECT public.brizu_dona_da_loja(_shop_id, _quem) IS TRUE AS dona) p
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id AND public.is_shop_staff(_shop_id, _quem);
$$;

DO $permissoes$
DECLARE
  v_rotina text;
BEGIN
  FOREACH v_rotina IN ARRAY ARRAY[
    'public.brizu_cancelamento_pedir(uuid, uuid, uuid, text, text)',
    'public.brizu_cancelamentos_reservar(integer)',
    'public.brizu_cancelamento_resultado(uuid, uuid, text, text, text, integer)',
    'public.brizu_cancelamentos_sem_definicao()',
    'public.brizu_cancelamento_avisado(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_rotina);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_rotina);
  END LOOP;
END $permissoes$;

NOTIFY pgrst, 'reload schema';
COMMIT;
