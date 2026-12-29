-- Aviso de exclusão de conta por e-mail, com nova tentativa (item 1.261). O e-mail também é o aviso de
-- segurança para quem NÃO pediu a exclusão: não pode falhar calado. O próprio banco enfileira, por gatilho em
-- account_deletion_requests, e a rotina brizu-avisos-de-exclusao envia.
--   recebido   só para endereço CONFIRMADO da conta; na exclusão imediata espera 2 minutos, para a conclusão
--              cancelar antes (a pessoa recebe só o "excluída").
--   concluida  guarda o endereço de quem já saiu até enviar ou desistir.
-- 6 tentativas em até 23 h: a chave de idempotência do provedor vale 24 h, e passar disso repetiria o e-mail.
-- LGPD: a tabela guarda só o endereço; ele é apagado ao enviar, ao desistir, ao cancelar e ao concluir, e a
-- linha que ainda tiver endereço com 35 h sai pela rotina brizu-descarte-do-que-venceu (003382), que roda de
-- hora em hora: no máximo 36 h, mesmo com o envio parado. A rotina muda por troca de um trecho na definição EM VIGOR.
-- Provas: tests/sql/avisos-de-exclusao.sql; docs/deploy/pos-voo-migracoes.sql, passo 201.
-- Desfazer: docs/deploy/rollback/20261124003522-desfaz-avisos-de-exclusao.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_avisos_de_exclusao (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  pedido_id uuid NOT NULL REFERENCES public.account_deletion_requests (id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('recebido', 'concluida')),
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'desistido')),
  email text,
  tentativas integer NOT NULL DEFAULT 0,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  primeira_tentativa_em timestamptz,
  reservado_ate timestamptz,
  motivo text CHECK (motivo IN ('cancelado', 'recusado', 'tentativas', 'prazo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pedido_id, tipo),
  -- o endereço existe enquanto, e só enquanto, há envio por fazer
  CONSTRAINT brizu_avisos_de_exclusao_endereco CHECK ((estado = 'pendente') = (email IS NOT NULL))
);
CREATE INDEX brizu_avisos_de_exclusao_pendentes
  ON private.brizu_avisos_de_exclusao (proxima_em) WHERE estado = 'pendente';
COMMENT ON TABLE private.brizu_avisos_de_exclusao IS
  'Fila do e-mail de exclusão de conta (item 1.261). Dado de pessoa: só o endereço. Tratamento: apagado ao enviar, desistir, cancelar ou concluir; com mais de 35 h e ainda com endereço, a linha sai pela rotina brizu-descarte-do-que-venceu. Fora de private.lgpd_decisao_por_tabela porque não chega à ficha.';
ALTER TABLE private.brizu_avisos_de_exclusao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_avisos_de_exclusao FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_aviso_de_exclusao_confirmado(_user_id uuid, _email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _user_id AND u.email_confirmed_at IS NOT NULL
       AND pg_catalog.lower(u.email) = pg_catalog.lower(_email)
       -- o endereço interno da conta só com telefone não recebe nada
       AND u.email !~* '@dz23\.local$')
$$;
REVOKE ALL ON FUNCTION private.brizu_aviso_de_exclusao_confirmado(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_aviso_de_exclusao_enfileirar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'pendente' AND private.brizu_aviso_de_exclusao_confirmado(NEW.user_id, NEW.email) THEN
      INSERT INTO private.brizu_avisos_de_exclusao (pedido_id, tipo, email, proxima_em)
      VALUES (NEW.id, 'recebido', NEW.email,
              pg_catalog.now() + CASE WHEN NEW.tipo = 'imediata' THEN interval '2 minutes' ELSE interval '0' END);
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  -- quem concluiu já apagou o e-mail da linha nova: o endereço é o da linha antiga. A conta pode já não
  -- existir; a linha "recebido" prova que o endereço era confirmado quando o pedido entrou.
  IF NEW.status = 'concluida' AND OLD.email IS NOT NULL
     AND (EXISTS (SELECT 1 FROM private.brizu_avisos_de_exclusao AS f
                   WHERE f.pedido_id = NEW.id AND f.tipo = 'recebido')
          OR private.brizu_aviso_de_exclusao_confirmado(OLD.user_id, OLD.email)) THEN
    INSERT INTO private.brizu_avisos_de_exclusao (pedido_id, tipo, email)
    VALUES (NEW.id, 'concluida', OLD.email)
    ON CONFLICT (pedido_id, tipo) DO NOTHING;
  END IF;
  IF NEW.status IN ('concluida', 'cancelada') THEN
    UPDATE private.brizu_avisos_de_exclusao AS f
       SET estado = 'desistido', motivo = 'cancelado', email = NULL, reservado_ate = NULL
     WHERE f.pedido_id = NEW.id AND f.tipo = 'recebido' AND f.estado = 'pendente';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_aviso_de_exclusao_enfileirar()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_aviso_de_exclusao
  AFTER INSERT OR UPDATE OF status ON public.account_deletion_requests
  FOR EACH ROW EXECUTE FUNCTION private.brizu_aviso_de_exclusao_enfileirar();

-- Pedido aberto antes desta migração: a conclusão apaga a conta ANTES de fechar o pedido, e a prova de que o
-- endereço era confirmado tem de ficar agora. A linha nasce sem endereço e não envia nada.
INSERT INTO private.brizu_avisos_de_exclusao (pedido_id, tipo, estado, motivo)
SELECT r.id, 'recebido', 'desistido', 'cancelado' FROM public.account_deletion_requests AS r
 WHERE r.status = 'pendente' AND private.brizu_aviso_de_exclusao_confirmado(r.user_id, r.email);

-- Reserva por 5 min os próximos avisos. A reserva É a tentativa: se o servidor cair no meio, ela conta.
CREATE FUNCTION public.brizu_avisos_de_exclusao_a_enviar(_limite integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_lista jsonb;
BEGIN
  UPDATE private.brizu_avisos_de_exclusao AS f
     SET estado = 'desistido', email = NULL, reservado_ate = NULL,
         motivo = CASE WHEN f.tentativas >= 6 THEN 'tentativas' ELSE 'prazo' END
   WHERE f.estado = 'pendente'
     AND (f.tentativas >= 6 OR f.primeira_tentativa_em < pg_catalog.now() - interval '23 hours')
     AND (f.reservado_ate IS NULL OR f.reservado_ate < pg_catalog.now());

  WITH c AS (
    SELECT f.id FROM private.brizu_avisos_de_exclusao AS f
     WHERE f.estado = 'pendente' AND f.proxima_em <= pg_catalog.now()
       AND (f.reservado_ate IS NULL OR f.reservado_ate < pg_catalog.now())
     -- quem nunca foi tentado vai primeiro: é o aviso de quem acabou de pedir, à frente das novas tentativas
     ORDER BY f.tentativas, f.proxima_em, f.id
     LIMIT LEAST(GREATEST(COALESCE(_limite, 0), 0), 50)
     FOR UPDATE SKIP LOCKED
  ), r AS (
    UPDATE private.brizu_avisos_de_exclusao AS f
       SET reservado_ate = pg_catalog.now() + interval '5 minutes',
           tentativas = f.tentativas + 1,
           primeira_tentativa_em = COALESCE(f.primeira_tentativa_em, pg_catalog.now())
      FROM c WHERE f.id = c.id
    RETURNING f.id, f.tipo, f.email, f.proxima_em
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('id', r.id, 'tipo', r.tipo, 'destino', r.email)
           ORDER BY r.proxima_em), '[]'::jsonb)
    INTO v_lista FROM r;
  RETURN v_lista;
END;
$$;

-- enviado e recusado encerram; falhou marca a próxima (contada da primeira tentativa); sem_envio (e-mail não
-- configurado) devolve a tentativa.
CREATE FUNCTION public.brizu_registrar_aviso_de_exclusao(_id uuid, _resultado text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _resultado IS NULL OR _resultado NOT IN ('enviado', 'recusado', 'falhou', 'sem_envio') THEN
    RAISE EXCEPTION 'resultado inválido' USING ERRCODE = '22023';
  END IF;
  IF _resultado = 'sem_envio' THEN
    UPDATE private.brizu_avisos_de_exclusao AS f
       SET tentativas = f.tentativas - 1,
           primeira_tentativa_em = CASE WHEN f.tentativas > 1 THEN f.primeira_tentativa_em END,
           proxima_em = pg_catalog.now() + interval '5 minutes',
           reservado_ate = NULL
     WHERE f.id = _id AND f.estado = 'pendente' AND f.tentativas > 0;
    RETURN FOUND;
  END IF;
  UPDATE private.brizu_avisos_de_exclusao AS f SET
    estado = CASE WHEN _resultado = 'enviado' THEN 'enviado'
                  WHEN _resultado = 'recusado' OR f.tentativas >= 6 THEN 'desistido'
                  ELSE f.estado END,
    motivo = CASE WHEN _resultado = 'recusado' THEN 'recusado'
                  WHEN _resultado = 'falhou' AND f.tentativas >= 6 THEN 'tentativas' END,
    email = CASE WHEN _resultado = 'falhou' AND f.tentativas < 6 THEN f.email END,
    proxima_em = CASE WHEN _resultado = 'falhou' AND f.tentativas BETWEEN 1 AND 5
                      -- depois de uma pausa sem envio o horário previsto pode já ter passado
                      THEN GREATEST(pg_catalog.now() + interval '5 minutes',
                             f.primeira_tentativa_em + (ARRAY[interval '5 minutes', interval '30 minutes',
                               interval '2 hours', interval '8 hours', interval '22 hours'])[f.tentativas])
                      ELSE f.proxima_em END,
    reservado_ate = NULL
   WHERE f.id = _id AND f.estado = 'pendente';
  RETURN FOUND;
END;
$$;

-- A falha definitiva dos últimos 30 dias aparece para a plataforma na tela de Exclusões. Sem endereço.
CREATE FUNCTION public.brizu_avisos_de_exclusao_falhos()
RETURNS TABLE (pedido_id uuid, tipo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT f.pedido_id, f.tipo FROM private.brizu_avisos_de_exclusao AS f
   WHERE f.estado = 'desistido' AND f.motivo <> 'cancelado'
     AND f.created_at > pg_catalog.now() - interval '30 days'
$$;

REVOKE ALL ON FUNCTION public.brizu_avisos_de_exclusao_a_enviar(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_avisos_de_exclusao_a_enviar(integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_aviso_de_exclusao(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_aviso_de_exclusao(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_avisos_de_exclusao_falhos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_avisos_de_exclusao_falhos() TO service_role;

-- O endereço some em até 36 h mesmo com o envio parado.
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3522: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('private.brizu_r49_provas_antes', $de$,
  $para$('private.brizu_avisos_de_exclusao', 'email IS NOT NULL AND created_at < pg_catalog.now() - interval ''35 hours'''),
      ('private.brizu_r49_provas_antes', $para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

CREATE FUNCTION public.brizu_agendar_avisos_de_exclusao()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-avisos-de-exclusao', '*/5 * * * *', 'avisos-de-exclusao');
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_avisos_de_exclusao() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_avisos_de_exclusao() TO service_role;
SELECT public.brizu_agendar_avisos_de_exclusao();

DO $$
BEGIN
  IF has_table_privilege('service_role', 'private.brizu_avisos_de_exclusao', 'SELECT')
     OR has_function_privilege('authenticated', 'public.brizu_avisos_de_exclusao_a_enviar(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_avisos_de_exclusao_falhos()', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas no aviso de exclusão';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
