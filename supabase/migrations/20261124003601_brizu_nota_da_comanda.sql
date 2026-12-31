-- A nota fiscal da comanda (R66, fatia 3).
--
-- A equipe pede a nota de uma comanda FECHADA; a rotina a cada minuto envia ao emissor do estabelecimento e guarda o que
-- ele respondeu. O que não se repete nunca:
--  - uma comanda tem no máximo UMA nota viva por ambiente (índice único). Só a recusada libera outra;
--  - o pedido fica congelado na linha, e o id dela é a referência no emissor: reenviar é perguntar pela mesma nota, nunca
--    pedir outra;
--  - resposta perdida vira "conferindo", nunca volta a "na fila".
-- Só serviço entra, pelo valor já com desconto. Produto é outra nota, fora daqui.
-- Enquanto brizu_emissor_da_loja só aceita o ambiente de testes (20261124003600), toda nota daqui é de teste, sem valor
-- fiscal, e a tela diz isso.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_notas (
  -- vai ao emissor como referência: não diz nada do cliente
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  comanda_id uuid NOT NULL REFERENCES public.comandas(id) ON DELETE CASCADE,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  emissor text NOT NULL,
  ambiente text NOT NULL,
  estado text NOT NULL DEFAULT 'na_fila' CHECK (estado IN (
    'na_fila', 'enviando', 'conferindo', 'emitida', 'recusada', 'falta_configurar', 'emissor_fora', 'cancelada')),
  -- o pedido congelado
  cnpj_prestador text NOT NULL,
  valor_centavos integer NOT NULL CHECK (valor_centavos > 0),
  descricao text NOT NULL CHECK (btrim(descricao) <> ''),
  dia_do_servico date NOT NULL,
  -- CPF ou CNPJ de quem recebe a nota: só quando o cliente informou
  cpf_ou_cnpj text CHECK (cpf_ou_cnpj ~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$'),
  nome_na_nota text CHECK (btrim(nome_na_nota) <> '' AND char_length(nome_na_nota) <= 150),
  -- o que o emissor respondeu
  id_no_emissor uuid,
  motivo text,
  detalhe text CHECK (char_length(detalhe) <= 500),
  -- a fila
  reserva uuid,
  reservada_ate timestamptz,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  tentativas integer NOT NULL DEFAULT 0,
  primeira_em timestamptz,
  -- o e-mail da nota presa: quando tentar, e quando saiu
  avisar_em timestamptz,
  avisada_em timestamptz,
  mudou_em timestamptz NOT NULL DEFAULT now(),
  emitida_em timestamptz,
  pedida_em timestamptz NOT NULL DEFAULT now(),
  pedida_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK ((cpf_ou_cnpj IS NULL) = (nome_na_nota IS NULL)),
  CHECK (estado <> 'emitida' OR (emitida_em IS NOT NULL AND id_no_emissor IS NOT NULL))
);
COMMENT ON TABLE private.brizu_notas IS
  'Nota fiscal de serviço de cada comanda e a fila dela (20261124003601). Só o servidor, pelas funções brizu_nota_* e brizu_notas_*.';
CREATE UNIQUE INDEX brizu_notas_uma_viva ON private.brizu_notas (comanda_id, ambiente) WHERE estado <> 'recusada';
CREATE INDEX brizu_notas_da_loja ON private.brizu_notas (shop_id);
CREATE INDEX brizu_notas_da_ficha ON private.brizu_notas (client_id);
CREATE INDEX brizu_notas_a_fazer ON private.brizu_notas (proxima_em)
  WHERE estado IN ('na_fila', 'enviando', 'conferindo', 'falta_configurar');

-- Cópia própria: o emissor pode apagar a dele. Fora da linha da nota, que a fila lê a cada minuto.
CREATE TABLE private.brizu_nota_arquivos (
  nota_id uuid PRIMARY KEY REFERENCES private.brizu_notas(id) ON DELETE CASCADE,
  xml text CHECK (octet_length(xml) <= 1048576),
  pdf bytea CHECK (octet_length(pdf) <= 2097152),
  proxima_em timestamptz NOT NULL DEFAULT now(),
  tentativas integer NOT NULL DEFAULT 0
);
COMMENT ON TABLE private.brizu_nota_arquivos IS
  'XML e PDF da nota emitida (20261124003601). Nasce vazia com a emissão; a rotina baixa e repete o que faltar.';
CREATE INDEX brizu_nota_arquivos_a_baixar ON private.brizu_nota_arquivos (proxima_em) WHERE xml IS NULL OR pdf IS NULL;

-- O aviso que o emissor manda quando a nota sai. O segredo vale só para a chave com que foi cadastrado (versao).
CREATE TABLE private.brizu_emissor_aviso (
  shop_id uuid PRIMARY KEY REFERENCES private.brizu_emissor_da_loja(shop_id) ON DELETE CASCADE,
  versao uuid NOT NULL,
  -- vai no endereço do aviso: não diz qual é o estabelecimento
  referencia uuid NOT NULL UNIQUE,
  segredo_cifrado text NOT NULL CHECK (segredo_cifrado LIKE 'enc1:%')
);
COMMENT ON TABLE private.brizu_emissor_aviso IS
  'Endereço e segredo cifrado do aviso de nota de cada estabelecimento (20261124003601).';

REVOKE ALL ON TABLE private.brizu_notas, private.brizu_nota_arquivos, private.brizu_emissor_aviso
  FROM PUBLIC, anon, authenticated, service_role;

-- O emissor do estabelecimento está pronto? Chave testada com sucesso e para o CNPJ de hoje.
CREATE FUNCTION private.brizu_emissor_pronto(_shop_id uuid)
RETURNS SETOF private.brizu_emissor_da_loja
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT e.* FROM private.brizu_emissor_da_loja e
   WHERE e.shop_id = _shop_id AND e.testada_em IS NOT NULL AND e.motivo IS NULL
     AND e.cnpj_conferido = private.brizu_cnpj_da_loja(_shop_id);
$$;
REVOKE ALL ON FUNCTION private.brizu_emissor_pronto(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- O que dá para pedir desta comanda. recusa nula = dá.
CREATE FUNCTION private.brizu_nota_conta(_comanda_id uuid)
RETURNS TABLE(recusa text, valor_centavos integer, descricao text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  c public.comandas%ROWTYPE;
  v_codigo text;
  v_subtotal bigint;
  v_servicos bigint;
  v_outro_codigo boolean;
BEGIN
  SELECT * INTO c FROM public.comandas k WHERE k.id = _comanda_id;
  SELECT e.codigo_no_emissor INTO v_codigo FROM private.brizu_emissor_pronto(c.shop_id) e;
  SELECT sum(i.total_cents), sum(i.total_cents) FILTER (WHERE i.kind = 'service'),
         string_agg(left(coalesce(n.texto, i.name), 200) || CASE WHEN i.quantity > 1 THEN ' (' || i.quantity || ')' ELSE '' END,
                    '; ' ORDER BY i.created_at, i.id) FILTER (WHERE i.kind = 'service' AND i.total_cents > 0),
         bool_or(i.kind = 'service' AND i.total_cents > 0 AND n.codigo IS NOT NULL AND n.codigo <> v_codigo)
    INTO v_subtotal, v_servicos, descricao, v_outro_codigo
    FROM public.comanda_items i
    LEFT JOIN private.brizu_servico_na_nota n ON n.service_id = i.service_id
   WHERE i.comanda_id = _comanda_id;
  descricao := left(descricao, 1000);
  -- o desconto da comanda vale para todos os itens, em proporção
  valor_centavos := CASE WHEN v_subtotal > 0 THEN round(c.total_cents::numeric * coalesce(v_servicos, 0) / v_subtotal) ELSE 0 END;
  recusa := CASE
    WHEN c.status <> 'closed' THEN 'comanda_aberta'
    WHEN EXISTS (SELECT 1 FROM public.shops s WHERE s.id = c.shop_id AND s.suspensa_em IS NOT NULL) THEN 'suspensa'
    WHEN v_codigo IS NULL THEN 'falta_configurar'
    WHEN coalesce(v_servicos, 0) = 0 THEN 'sem_servico'
    WHEN valor_centavos <= 0 THEN 'valor_zero'
    WHEN v_outro_codigo THEN 'outro_codigo'
    -- cancelar, trocar ou emitir pelo resto depende do contador (fatia 5)
    WHEN EXISTS (SELECT 1 FROM private.brizu_devolucoes_de_balcao d
                  WHERE d.comanda_id = _comanda_id AND d.desfeita_em IS NULL)
      OR EXISTS (SELECT 1 FROM public.customer_payments p
                  WHERE p.appointment_id = c.appointment_id AND p.refunded_cents > 0) THEN 'houve_devolucao'
  END;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- O pedido congelado ainda corresponde à comanda? Suspensão e configuração só fazem esperar: não o invalidam.
CREATE FUNCTION private.brizu_nota_ainda_vale(_comanda_id uuid, _valor_centavos integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE WHEN q.recusa IS NULL THEN q.valor_centavos = _valor_centavos
              ELSE q.recusa IN ('suspensa', 'falta_configurar') END
    FROM private.brizu_nota_conta(_comanda_id) q;
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_ainda_vale(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;

-- O que a comanda mostra. Nulo para quem não é da equipe de atendimento e para comanda de outro estabelecimento.
CREATE FUNCTION public.brizu_nota_ver(_shop_id uuid, _comanda_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT jsonb_build_object(
    'usa_emissor', EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'recusa', q.recusa, 'valor_centavos', q.valor_centavos,
    'nota', (
      SELECT jsonb_build_object('estado', n.estado, 'motivo', n.motivo, 'detalhe', n.detalhe, 'de_teste', n.ambiente <> 'producao',
                                'valor_centavos', n.valor_centavos, 'mudou_em', n.mudou_em)
        FROM private.brizu_notas n WHERE n.comanda_id = _comanda_id
       ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC LIMIT 1))
    FROM public.comandas c, private.brizu_nota_conta(c.id) q
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id AND public.is_shop_staff(_shop_id, _quem);
$$;

-- Pede a nota, ou põe de volta na fila a que parou por falta de configuração ou por emissor fora do ar.
CREATE FUNCTION public.brizu_nota_pedir(_shop_id uuid, _comanda_id uuid, _quem uuid, _nome text, _documento text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  c public.comandas%ROWTYPE;
  q record;
  v_nome text;
  v_documento text;
BEGIN
  IF public.is_shop_staff(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'nao_encontrada';
  END IF;
  -- a trava faz o segundo clique esperar o primeiro; a devolução usa a mesma
  SELECT * INTO c FROM public.comandas k WHERE k.id = _comanda_id AND k.shop_id = _shop_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrada';
  END IF;
  SELECT * INTO q FROM private.brizu_nota_conta(_comanda_id);
  IF q.recusa IS NOT NULL THEN
    RETURN q.recusa;
  END IF;

  -- o mesmo pedido, congelado: se a tentativa anterior chegou ao emissor, ele reconhece a referência
  UPDATE private.brizu_notas n
     SET estado = 'na_fila', motivo = NULL, detalhe = NULL, proxima_em = now(), tentativas = 0, primeira_em = NULL, mudou_em = now()
    FROM private.brizu_emissor_da_loja e
   WHERE n.comanda_id = _comanda_id AND n.estado IN ('falta_configurar', 'emissor_fora')
     AND e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador;
  IF FOUND THEN
    RETURN 'ok';
  END IF;
  -- parou, e o CNPJ ou o emissor de hoje já é outro: aquele pedido nunca saiu e não volta. Dá lugar a um novo, que leva o nome
  -- e o documento que o cliente já tinha dado
  UPDATE private.brizu_notas n SET estado = 'recusada', motivo = 'emissor_mudou', mudou_em = now()
    FROM private.brizu_emissor_pronto(_shop_id) e
   WHERE n.comanda_id = _comanda_id AND n.ambiente = e.ambiente AND n.estado IN ('falta_configurar', 'emissor_fora')
     AND n.id_no_emissor IS NULL
  RETURNING n.nome_na_nota, n.cpf_ou_cnpj INTO v_nome, v_documento;
  IF _documento IS NOT NULL THEN
    v_nome := _nome;
    v_documento := _documento;
  END IF;

  INSERT INTO private.brizu_notas
    (shop_id, comanda_id, client_id, emissor, ambiente, cnpj_prestador, valor_centavos, descricao, dia_do_servico,
     cpf_ou_cnpj, nome_na_nota, pedida_por)
  SELECT _shop_id, _comanda_id, c.client_id, e.emissor, e.ambiente, e.cnpj_conferido, q.valor_centavos, q.descricao,
         private.brizu_dia_da_loja(_shop_id, c.closed_at), v_documento, v_nome, _quem
    FROM private.brizu_emissor_pronto(_shop_id) e
  ON CONFLICT (comanda_id, ambiente) WHERE estado <> 'recusada' DO NOTHING;
  RETURN CASE WHEN FOUND THEN 'ok' ELSE 'ja_pedida' END;
END;
$$;

-- A rotina pega as próximas notas por 5 minutos, com tudo que o envio precisa.
CREATE FUNCTION public.brizu_notas_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, estado text, emissor text, ambiente text, chave_cifrada text,
              valor_centavos integer, descricao text, dia_do_servico date, cpf_ou_cnpj text, nome_na_nota text, id_no_emissor uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  -- a configuração foi corrigida e testada depois que a nota parou: volta sozinha
  UPDATE private.brizu_notas n
     SET estado = 'na_fila', motivo = NULL, detalhe = NULL, proxima_em = now(), tentativas = 0, primeira_em = NULL, mudou_em = now()
    FROM private.brizu_emissor_da_loja e
   WHERE n.estado = 'falta_configurar' AND e.shop_id = n.shop_id AND e.testada_em > n.mudou_em
     AND e.motivo IS NULL AND e.emissor = n.emissor AND e.ambiente = n.ambiente
     AND e.cnpj_conferido = n.cnpj_prestador AND e.cnpj_conferido = private.brizu_cnpj_da_loja(n.shop_id);
  -- a chave saiu, está com problema ou é de outro CNPJ: a nota que ainda não foi enviada para aqui
  UPDATE private.brizu_notas n
     SET estado = 'falta_configurar', motivo = 'emissor_mudou', mudou_em = now()
   WHERE n.estado = 'na_fila' AND NOT EXISTS (
     SELECT 1 FROM private.brizu_emissor_pronto(n.shop_id) e
      WHERE e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador);
  -- a comanda mudou depois do pedido (devolução, valor, código): a nota que o emissor ainda não conhece não sai. Devolver
  -- daqui em diante é igual a devolver com a nota já emitida
  UPDATE private.brizu_notas n
     SET estado = 'recusada', motivo = 'comanda_mudou', mudou_em = now()
   WHERE n.estado = 'na_fila' AND n.proxima_em <= now() AND n.id_no_emissor IS NULL
     AND NOT private.brizu_nota_ainda_vale(n.comanda_id, n.valor_centavos);

  RETURN QUERY
  WITH vez AS (
    SELECT n.id FROM private.brizu_notas n
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
      JOIN public.shops s ON s.id = n.shop_id
     WHERE n.estado IN ('na_fila', 'enviando', 'conferindo') AND n.proxima_em <= now()
       AND (n.reservada_ate IS NULL OR n.reservada_ate < now())
       -- suspensa não emite, mas o que já saiu continua sendo conferido
       AND (n.estado <> 'na_fila' OR s.suspensa_em IS NULL)
       -- outra vez, no mesmo comando que reserva: a devolução confirmada depois do UPDATE de cima também segura a nota
       AND (n.estado <> 'na_fila' OR n.id_no_emissor IS NOT NULL
            OR private.brizu_nota_ainda_vale(n.comanda_id, n.valor_centavos))
     ORDER BY n.proxima_em, n.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF n SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_notas n
       SET reserva = gen_random_uuid(), reservada_ate = now() + interval '5 minutes', tentativas = n.tentativas + 1,
           primeira_em = coalesce(n.primeira_em, now()),
           -- achada em "enviando": o servidor caiu no meio, e ninguém sabe se o pedido chegou
           estado = CASE WHEN n.estado = 'na_fila' THEN 'enviando' ELSE 'conferindo' END
      FROM vez WHERE n.id = vez.id
    RETURNING n.*
  )
  SELECT m.id, m.reserva, m.shop_id, m.estado, m.emissor, m.ambiente, e.chave_cifrada, m.valor_centavos, m.descricao,
         m.dia_do_servico, m.cpf_ou_cnpj, m.nome_na_nota, m.id_no_emissor
    FROM minha m JOIN private.brizu_emissor_da_loja e ON e.shop_id = m.shop_id;
END;
$$;

-- O que aconteceu com a nota reservada. _resposta:
--   emitida, recusada, falta_configurar, cancelada: o emissor disse;
--   incerta: ninguém sabe se saiu. Fica em "conferindo" até o emissor dizer;
--   repetir: o emissor não processou. Depois de 24 h sem conseguir, "emissor_fora" (se nunca foi incerta).
CREATE FUNCTION public.brizu_nota_resultado(
  _id uuid, _reserva uuid, _resposta text, _motivo text, _detalhe text, _id_no_emissor uuid, _espera_segundos integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  n private.brizu_notas%ROWTYPE;
  v_estado text;
BEGIN
  IF _resposta IS NULL OR _resposta NOT IN ('emitida', 'recusada', 'falta_configurar', 'cancelada', 'incerta', 'repetir') THEN
    RAISE EXCEPTION 'resposta inválida' USING ERRCODE = '22023';
  END IF;
  -- reserva vencida e pega por outro, ou nota já decidida: não vale
  SELECT * INTO n FROM private.brizu_notas x
   WHERE x.id = _id AND x.reserva = _reserva AND x.estado IN ('enviando', 'conferindo') FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  v_estado := CASE
    WHEN _resposta = 'incerta' THEN 'conferindo'
    -- em conferência, só o desfecho do emissor tira daqui: configuração ou emissor fora não dizem se a nota saiu
    WHEN n.estado = 'conferindo' AND _resposta IN ('repetir', 'falta_configurar') THEN 'conferindo'
    WHEN _resposta = 'repetir' THEN CASE WHEN n.primeira_em < now() - interval '24 hours' THEN 'emissor_fora' ELSE 'na_fila' END
    ELSE _resposta END;
  UPDATE private.brizu_notas x
     SET estado = v_estado, motivo = _motivo, detalhe = left(_detalhe, 500), reserva = NULL, reservada_ate = NULL,
         id_no_emissor = coalesce(_id_no_emissor, x.id_no_emissor),
         emitida_em = CASE WHEN v_estado = 'emitida' THEN now() ELSE x.emitida_em END,
         mudou_em = CASE WHEN v_estado IS DISTINCT FROM x.estado OR _motivo IS DISTINCT FROM x.motivo THEN now() ELSE x.mudou_em END,
         -- 1, 5, 15 e 60 minutos; depois, a cada 6 horas. Nunca antes do que o emissor pediu
         proxima_em = now() + greatest(
           CASE x.tentativas WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes' WHEN 3 THEN interval '15 minutes'
                             WHEN 4 THEN interval '1 hour' ELSE interval '6 hours' END,
           make_interval(secs => least(greatest(coalesce(_espera_segundos, 0), 0), 86400)))
   WHERE x.id = _id;
  IF v_estado = 'emitida' THEN
    INSERT INTO private.brizu_nota_arquivos (nota_id) VALUES (_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN true;
END;
$$;

-- As notas emitidas cujo XML ou PDF ainda não foi guardado. A próxima tentativa já fica marcada.
CREATE FUNCTION public.brizu_notas_a_baixar(_limite integer)
RETURNS TABLE(id uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, id_no_emissor uuid, falta_xml boolean, falta_pdf boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH vez AS (
    SELECT a.nota_id FROM private.brizu_nota_arquivos a
      JOIN private.brizu_notas n ON n.id = a.nota_id
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
     WHERE (a.xml IS NULL OR a.pdf IS NULL) AND a.proxima_em <= now()
     ORDER BY a.proxima_em
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF a SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_nota_arquivos a
       SET tentativas = a.tentativas + 1,
           proxima_em = now() + CASE WHEN a.tentativas < 5 THEN interval '10 minutes' ELSE interval '6 hours' END
      FROM vez WHERE a.nota_id = vez.nota_id
    RETURNING a.nota_id, a.xml IS NULL AS falta_xml, a.pdf IS NULL AS falta_pdf
  )
  SELECT n.id, n.shop_id, n.emissor, n.ambiente, e.chave_cifrada, n.id_no_emissor, m.falta_xml, m.falta_pdf
    FROM minha m
    JOIN private.brizu_notas n ON n.id = m.nota_id
    JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id;
$$;

-- Guarda o que baixou (nulo = não veio). O que já está guardado não é trocado.
CREATE FUNCTION public.brizu_nota_guardar(_id uuid, _xml text, _pdf_base64 text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_nota_arquivos a
     SET xml = coalesce(a.xml, _xml), pdf = coalesce(a.pdf, decode(_pdf_base64, 'base64'))
   WHERE a.nota_id = _id;
$$;

-- As notas em conferência há mais de 24 horas: quantas são e quem avisar. Repete a cada hora até o e-mail sair.
CREATE FUNCTION public.brizu_notas_presas()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH agora AS (
    UPDATE private.brizu_notas n SET avisar_em = now() + interval '1 hour'
     WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours' AND n.avisada_em IS NULL
       AND (n.avisar_em IS NULL OR n.avisar_em <= now())
    RETURNING n.shop_id
  )
  SELECT jsonb_build_object(
    'quantas', (SELECT count(*) FROM private.brizu_notas n
                 WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours'),
    'avisar', coalesce((SELECT jsonb_agg(DISTINCT a.shop_id) FROM agora a), '[]'::jsonb));
$$;

-- O e-mail saiu: as notas presas que ele cobriu não avisam de novo.
CREATE FUNCTION public.brizu_nota_presa_avisada(_shop_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_notas n SET avisada_em = now()
   WHERE n.shop_id = _shop_id AND n.avisar_em IS NOT NULL AND n.avisada_em IS NULL;
$$;

-- Guarda a referência que o servidor cadastrou no emissor e o segredo que ele devolveu. Falso: sem permissão, ou a chave
-- mudou no meio.
CREATE FUNCTION public.brizu_emissor_aviso_gravar(_shop_id uuid, _quem uuid, _versao uuid, _referencia uuid, _segredo_cifrado text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO private.brizu_emissor_aviso (shop_id, versao, referencia, segredo_cifrado)
  SELECT e.shop_id, e.versao, _referencia, _segredo_cifrado FROM private.brizu_emissor_da_loja e
   WHERE e.shop_id = _shop_id AND e.versao = _versao AND public.is_shop_owner(_shop_id, _quem)
  ON CONFLICT (shop_id) DO UPDATE
    SET versao = excluded.versao, referencia = excluded.referencia, segredo_cifrado = excluded.segredo_cifrado;
  RETURN FOUND;
END;
$$;

-- O segredo para conferir a assinatura de um aviso. Sem linha: referência desconhecida ou de chave que já foi trocada.
CREATE FUNCTION public.brizu_emissor_aviso_segredo(_referencia uuid)
RETURNS TABLE(shop_id uuid, emissor text, ambiente text, segredo_cifrado text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT e.shop_id, e.emissor, e.ambiente, a.segredo_cifrado
    FROM private.brizu_emissor_aviso a
    JOIN private.brizu_emissor_da_loja e ON e.shop_id = a.shop_id AND e.versao = a.versao
   WHERE a.referencia = _referencia;
$$;

-- O aviso só adianta a conferência: quem diz o que aconteceu é o emissor, quando a rotina perguntar. Repetido, velho ou
-- fora de ordem, o efeito é o mesmo.
CREATE FUNCTION public.brizu_notas_conferir_ja(_shop_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_notas n SET proxima_em = now()
   WHERE n.shop_id = _shop_id AND n.estado = 'conferindo' AND n.proxima_em > now();
$$;

CREATE FUNCTION public.brizu_agendar_notas_fiscais()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-notas-fiscais', '* * * * *', 'notas-fiscais');
END;
$fn$;

DO $permissoes$
DECLARE
  v_rotina text;
BEGIN
  FOREACH v_rotina IN ARRAY ARRAY[
    'public.brizu_nota_ver(uuid, uuid, uuid)',
    'public.brizu_nota_pedir(uuid, uuid, uuid, text, text)',
    'public.brizu_notas_reservar(integer)',
    'public.brizu_nota_resultado(uuid, uuid, text, text, text, uuid, integer)',
    'public.brizu_notas_a_baixar(integer)',
    'public.brizu_nota_guardar(uuid, text, text)',
    'public.brizu_notas_presas()',
    'public.brizu_nota_presa_avisada(uuid)',
    'public.brizu_emissor_aviso_gravar(uuid, uuid, uuid, uuid, text)',
    'public.brizu_emissor_aviso_segredo(uuid)',
    'public.brizu_notas_conferir_ja(uuid)',
    'public.brizu_agendar_notas_fiscais()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_rotina);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_rotina);
  END LOOP;
END $permissoes$;

-- LGPD: a nota fica (obrigação fiscal). Acrescenta a linha à definição EM VIGOR, sem reescrever as de outras migrações.
-- a troca é na definição que estiver no banco, e falha se o trecho não aparecer exatamente uma vez. Nesta forma ela é lida
-- também por tests/support/schema-brizu.ts
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003601: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('private.lgpd_decisao_por_tabela()',
  $de$('public.comandas', 'client_id', 'manter'),$de$,
  $para$('public.comandas', 'client_id', 'manter'),
    ('private.brizu_notas', 'client_id', 'manter'),$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

SELECT public.brizu_agendar_notas_fiscais();
COMMIT;

NOTIFY pgrst, 'reload schema';
