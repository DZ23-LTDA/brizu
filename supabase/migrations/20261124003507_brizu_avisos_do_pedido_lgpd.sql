-- Avisos de prazo dos Pedidos LGPD: até aqui, o pedido só aparecia para quem abrisse a tela.
--
-- Sai um aviso por e-mail e no aparelho quando o pedido chega, faltando 5 dias, quando o prazo vence e depois a cada 7 dias,
-- enquanto estiver aberto. Para a dona, as sócias e a administração; a gerência recebe só o da chegada. Conta excluída ou
-- bloqueada não recebe. Suspensão, vitrine e plano vencido não mudam nada: a obrigação continua.
-- Só das 9h às 21h, no relógio de cada estabelecimento.
-- A rotina que já existe (/api/public/hooks/lgpd-arquivos, a cada 10 min) reserva um aviso por vez e envia. A tabela guarda o
-- que saiu, sem nenhum dado de quem pediu.
-- Ordem: esta migração ANTES do app.
-- Roteiro: item 1.221. Rollback: docs/deploy/rollback/20261124003507-desfaz-avisos-do-pedido-lgpd.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.lgpd_avisos_de_prazo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id uuid NOT NULL REFERENCES public.lgpd_pedidos_titular (id) ON DELETE CASCADE,
  -- 0 chegou; 1 faltam 5 dias; 2 venceu; 3 em diante, mais uma semana vencido
  marco integer NOT NULL CHECK (marco >= 0),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  reserva uuid NOT NULL DEFAULT gen_random_uuid(),
  tentativas integer NOT NULL DEFAULT 1,
  -- enquanto não for entregue, quando pode ser tentado de novo. Serve também para a rotina que caiu no meio
  proxima_em timestamptz NOT NULL,
  canais text[] NOT NULL DEFAULT '{}' CHECK (canais <@ ARRAY['email', 'push']),
  entregue_em timestamptz,
  CONSTRAINT lgpd_avisos_de_prazo_unico UNIQUE (pedido_id, marco, user_id),
  CONSTRAINT lgpd_avisos_de_prazo_entregue CHECK ((entregue_em IS NULL) = (canais = '{}'))
);
-- a exclusão da conta apaga por aqui
CREATE INDEX lgpd_avisos_de_prazo_user_id_idx ON private.lgpd_avisos_de_prazo (user_id);
REVOKE ALL ON TABLE private.lgpd_avisos_de_prazo FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.lgpd_avisos_de_prazo IS
  'Avisos de prazo dos Pedidos LGPD, um por pedido, momento e pessoa da gestão. Sem dado de quem pediu; cai com o pedido e com a conta.';

-- ── o horário de avisar ───────────────────────────────────────────────────────
CREATE FUNCTION private.lgpd_hora_de_avisar(_fuso text, _agora timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT EXTRACT(HOUR FROM _agora AT TIME ZONE _fuso) BETWEEN 9 AND 20;
$$;
REVOKE ALL ON FUNCTION private.lgpd_hora_de_avisar(text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ── reservar o próximo aviso ──────────────────────────────────────────────────
-- Um por vez: quem recebe e a situação do pedido são conferidos na hora de cada envio.
CREATE FUNCTION public.lgpd_reservar_aviso_de_prazo()
RETURNS TABLE (id uuid, reserva uuid, user_id uuid, email text, marco integer, prazo_em timestamptz, loja text, fuso text, loja_id uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v record;
  v_id uuid;
  v_reserva uuid := pg_catalog.gen_random_uuid();
BEGIN
  -- duas rodadas ao mesmo tempo não pegam o mesmo aviso
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lgpd.avisos_de_prazo', 0));
  SELECT p.id AS pedido, p.prazo_em AS prazo, m.marco, u.id AS pessoa, s.name AS loja, f.fuso, s.id AS loja_id,
         -- o endereço interno da conta do WhatsApp não recebe nada
         CASE WHEN u.email_confirmed_at IS NOT NULL AND u.email NOT ILIKE '%@dz23.local' THEN u.email::text END AS endereco
    INTO v
    FROM public.lgpd_pedidos_titular AS p
    JOIN public.shops AS s ON s.id = p.shop_id
    LEFT JOIN public.brizu_municipios AS c ON c.codigo_ibge = s.codigo_ibge
    -- o relógio que o estabelecimento disse usar; sem resposta, o do município. shops.timezone ainda é o de Brasília para todos
   CROSS JOIN LATERAL (SELECT COALESCE(s.fuso_escolhido, c.fuso, s.timezone) AS fuso) AS f
   CROSS JOIN LATERAL (SELECT CASE
           WHEN p.prazo_em <= pg_catalog.now()
             THEN 2 + pg_catalog.floor(EXTRACT(EPOCH FROM pg_catalog.now() - p.prazo_em) / 604800)::integer
           -- pelo calendário de lá, como o texto: contando horas, o prazo das 22h só avisaria no dia seguinte, já com 4 dias
           WHEN (p.prazo_em AT TIME ZONE f.fuso)::date - (pg_catalog.now() AT TIME ZONE f.fuso)::date <= 5 THEN 1
           ELSE 0 END AS marco) AS m
   CROSS JOIN LATERAL (
           SELECT s.owner_id AS conta
            UNION
           SELECT e.user_id FROM public.shop_members AS e
            WHERE e.shop_id = s.id AND (e.role::text IN ('owner', 'admin') OR (e.role::text = 'manager' AND m.marco = 0))) AS g
    JOIN auth.users AS u ON u.id = g.conta AND u.deleted_at IS NULL
                        AND (u.banned_until IS NULL OR u.banned_until <= pg_catalog.now())
    LEFT JOIN private.lgpd_avisos_de_prazo AS a ON a.pedido_id = p.id AND a.marco = m.marco AND a.user_id = u.id
   WHERE p.status = 'aberto' AND p.client_id IS NOT NULL
     AND private.lgpd_hora_de_avisar(f.fuso, pg_catalog.now())
     AND (a.id IS NULL OR (a.entregue_em IS NULL AND a.proxima_em <= pg_catalog.now()))
   ORDER BY (a.id IS NOT NULL), p.prazo_em, p.id, u.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- travas na ordem das exclusões em cascata: conta, depois pedido. O que mudou no meio fica para a próxima rodada
  PERFORM 1 FROM auth.users AS u WHERE u.id = v.pessoa FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.lgpd_pedidos_titular AS p WHERE p.id = v.pedido AND p.status = 'aberto' FOR SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- a espera dobra a cada tentativa, de 10 minutos até um dia
  INSERT INTO private.lgpd_avisos_de_prazo AS a (pedido_id, marco, user_id, reserva, proxima_em)
  VALUES (v.pedido, v.marco, v.pessoa, v_reserva, pg_catalog.now() + interval '10 minutes')
  ON CONFLICT ON CONSTRAINT lgpd_avisos_de_prazo_unico DO UPDATE
     SET reserva = EXCLUDED.reserva, tentativas = a.tentativas + 1,
         proxima_em = pg_catalog.now()
           + LEAST(interval '10 minutes' * pg_catalog.power(2, LEAST(a.tentativas, 10)), interval '1 day')
  RETURNING a.id INTO v_id;
  RETURN QUERY SELECT v_id, v_reserva, v.pessoa, v.endereco, v.marco, v.prazo, v.loja, v.fuso, v.loja_id;
END;
$$;

-- ── registrar a entrega ───────────────────────────────────────────────────────
-- Só com a reserva em mãos. O que não foi entregue não precisa de registro: volta sozinho depois da espera.
CREATE FUNCTION public.lgpd_aviso_entregue(_id uuid, _reserva uuid, _canais text[])
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF COALESCE(pg_catalog.cardinality(_canais), 0) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'canais_invalidos';
  END IF;
  UPDATE private.lgpd_avisos_de_prazo AS a
     SET entregue_em = pg_catalog.now(), canais = _canais
   WHERE a.id = _id AND a.reserva = _reserva AND a.entregue_em IS NULL;
  RETURN FOUND;
END;
$$;

-- ── a plataforma vê o último aviso entregue ───────────────────────────────────
-- troca só o trecho: o resto da função continua como está
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003507: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  $de$'vencido', pg_catalog.now() >= x.prazo_em)$de$,
  $para$'vencido', pg_catalog.now() >= x.prazo_em,
               'ultimo_aviso_em', (SELECT pg_catalog.max(a.entregue_em) FROM private.lgpd_avisos_de_prazo AS a WHERE a.pedido_id = x.id))$para$);

REVOKE ALL ON FUNCTION public.lgpd_reservar_aviso_de_prazo() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.lgpd_aviso_entregue(uuid, uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_reservar_aviso_de_prazo() TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_aviso_entregue(uuid, uuid, text[]) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
