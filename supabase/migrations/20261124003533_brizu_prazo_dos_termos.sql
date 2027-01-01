-- O prazo para aceitar os termos: 30 dias sem o aceite da dona param só a venda online do estabelecimento.
--
--   1. Só conta versão em vigor COM a cláusula da contestação de cartão. Enquanto a versão em vigor não a traz (é o caso da versão 1),
--      ninguém tem prazo e nada para.
--   2. Os 30 dias correm do dia em que aquela pessoa passou a dever o aceite: a versão entrou em vigor, o estabelecimento nasceu ou ela
--      virou a dona, o que vier por último. Outra versão com a cláusula, antes do aceite, não recomeça o prazo.
--   3. O que para: abrir cobrança nova de agendamento e segurar horário à espera de pagamento. O cliente marca e paga no local. Estorno,
--      contestação, falta combinada, comanda, caixa, exportação e exclusão da conta nem consultam esta regra.
--   4. A dona recebe um e-mail 7 dias antes e outro no dia em que a venda para, um de cada. O aceite cancela o que ainda não saiu.
--   5. A plataforma vê quem falta aceitar e até quando.
-- Usa a 20261124003449 e a 20261124003477, que recria brizu_meus_termos: por isso o número maior (a 003450 não existe e não deve existir).
-- Prova: tests/sql/prazo-dos-termos.sql. Roteiro: item 1.190.
-- Rollback: docs/deploy/rollback/20261124003533-desfaz-prazo-dos-termos.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── desde quando o estabelecimento é da dona atual ──────────────────────────────────────────────────────────────────────────────
-- sem linha: já era dela antes desta migração, e nenhuma versão com a cláusula é mais antiga que isso
CREATE TABLE private.brizu_termos_dona_desde (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  desde timestamptz NOT NULL
);
ALTER TABLE private.brizu_termos_dona_desde ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_termos_dona_desde FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_termos_dona_desde IS
  'Brizu 3533: quando o estabelecimento passou a ser da dona atual. Só data: o prazo dos termos corre daqui.';

CREATE FUNCTION private.brizu_termos_dona_mudou()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.owner_id IS NOT DISTINCT FROM OLD.owner_id THEN
    RETURN NULL;
  END IF;
  INSERT INTO private.brizu_termos_dona_desde AS d (shop_id, desde) VALUES (NEW.id, pg_catalog.now())
  ON CONFLICT (shop_id) DO UPDATE SET desde = EXCLUDED.desde;
  RETURN NULL;
END;
$$;
CREATE TRIGGER zz_brizu_termos_dona_mudou AFTER INSERT OR UPDATE OF owner_id ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_termos_dona_mudou();

-- ── a regra ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION private.brizu_termos_prazo(_shop_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- a versão que começou a dever: a primeira com a cláusula depois da última que a dona aceitou e da última que veio sem ela
  SELECT greatest(min(v.vale_desde), d.desde) + interval '30 days'
    FROM public.shops s
    JOIN public.brizu_termos_versoes v
      ON v.clausula_contestacao AND v.vale_desde <= pg_catalog.now()
     AND v.numero > coalesce((SELECT max(a.versao) FROM private.brizu_termos_aceites a WHERE a.shop_id = s.id AND a.user_id = s.owner_id), 0)
     AND v.numero > coalesce((SELECT max(o.numero) FROM public.brizu_termos_versoes o
                               WHERE NOT o.clausula_contestacao AND o.vale_desde <= pg_catalog.now()), 0)
    LEFT JOIN private.brizu_termos_dona_desde d ON d.shop_id = s.id
   WHERE s.id = _shop_id
   GROUP BY d.desde;
$$;
COMMENT ON FUNCTION private.brizu_termos_prazo(uuid) IS
  'Brizu 3533: quando a venda online do estabelecimento para, ou parou, por falta do aceite da dona. NULL: não falta aceite que pare nada.';

CREATE FUNCTION public.brizu_venda_online_liberada(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.shops s
                  WHERE s.id = _shop_id AND coalesce(private.brizu_termos_prazo(s.id) > pg_catalog.now(), true));
$$;
COMMENT ON FUNCTION public.brizu_venda_online_liberada(uuid) IS
  'Brizu 3533: o estabelecimento pode ABRIR cobrança online nova. Só o servidor pergunta. Estorno, contestação e falta não passam por aqui.';

-- quem não vende online não tem o que perder: não recebe e-mail nem aviso de prazo
CREATE FUNCTION private.brizu_vende_online(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenant_payment_accounts t
                  WHERE t.shop_id = _shop_id AND t.policy_type IN ('FULL', 'DEPOSIT') AND t.stripe_status = 'ACTIVE'
                    AND t.stripe_connected_account_id IS NOT NULL AND (t.card_enabled OR t.pix_enabled));
$$;

-- ── quem vê ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- dona, sócia, gerência e recepção: a venda parou, ou vai parar, e quem resolve. NULL para os outros
CREATE FUNCTION public.brizu_termos_da_loja(_shop_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object('prazo', p.prazo, 'parada', coalesce(p.prazo <= pg_catalog.now(), false), 'fuso', s.timezone,
                                       'sou_a_dona', s.owner_id = auth.uid() AND private.brizu_sessao_pode_aceitar())
    FROM public.shops s, LATERAL (SELECT private.brizu_termos_prazo(s.id) AS prazo) p
   WHERE s.id = _shop_id AND auth.uid() IS NOT NULL AND public.is_shop_staff(s.id, auth.uid());
$$;
COMMENT ON FUNCTION public.brizu_termos_da_loja(uuid) IS
  'Brizu 3533: para a tela de recebimentos, o prazo dos termos e se quem chama é a dona, que é quem aceita.';

-- super administração com segundo fator. É só leitura: não pede entrada recente
CREATE FUNCTION public.brizu_termos_situacao(_pagina integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_exigida constant integer := private.brizu_termos_exigidos();
  v_j jsonb;
BEGIN
  IF auth.uid() IS NULL OR coalesce(auth.role(), '') <> 'authenticated' OR (auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
     OR NOT public.has_role(auth.uid(), 'super_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  WITH falta AS (
    SELECT s.id, s.name AS nome, s.timezone AS fuso, u.ultima, private.brizu_termos_prazo(s.id) AS prazo, private.brizu_vende_online(s.id) AS vende_online
      FROM public.shops s,
           LATERAL (SELECT max(a.versao) AS ultima FROM private.brizu_termos_aceites a WHERE a.shop_id = s.id AND a.user_id = s.owner_id) u
     WHERE coalesce(u.ultima, 0) < v_exigida
  ), pagina AS (
    SELECT f.* FROM falta f ORDER BY f.prazo NULLS LAST, f.nome, f.id
     LIMIT 50 OFFSET least(greatest(coalesce(_pagina, 0), 0), 100000) * 50
  )
  SELECT pg_catalog.jsonb_build_object(
           'exigida', v_exigida,
           'faltam', (SELECT count(*) FROM falta),
           'paradas', (SELECT count(*) FROM falta f WHERE f.vende_online AND f.prazo <= pg_catalog.now()),
           'estabelecimentos', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                                 'id', p.id, 'nome', p.nome, 'fuso', p.fuso, 'ultima_aceita', p.ultima, 'prazo', p.prazo, 'vende_online', p.vende_online)
                               ORDER BY p.prazo NULLS LAST, p.nome, p.id) FROM pagina p), '[]'::jsonb))
    INTO v_j;
  RETURN v_j;
END;
$$;
COMMENT ON FUNCTION public.brizu_termos_situacao(integer) IS
  'Brizu 3533: os estabelecimentos cuja dona ainda não aceitou a versão exigida dos termos, de 50 em 50. Só a super administração.';

-- ── os dois e-mails ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- a fila (20261124003433) se esvazia em 30 dias: o "uma vez só" mora aqui
CREATE TABLE private.brizu_termos_avisos (
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  prazo timestamptz NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('termos.venda_vai_parar', 'termos.venda_parou')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, prazo, tipo)
);
ALTER TABLE private.brizu_termos_avisos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_termos_avisos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_termos_avisos IS
  'Brizu 3533: quais e-mails do prazo dos termos já entraram na fila, por estabelecimento e prazo. Impede o segundo igual.';

CREATE FUNCTION public.brizu_avisar_prazo_dos_termos()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  -- aceitou, trocou de dona, a versão mudou, ou o dia chegou com o "vai parar" ainda na fila: o que não saiu não sai mais.
  -- O que já começou a sair só é retirado se a conta deixou de ser a dona: cada nova tentativa ainda iria a ela
  UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'prazo_dos_termos_mudou', mensagem = NULL
   WHERE e.estado = 'pendente' AND e.tipo IN ('termos.venda_vai_parar', 'termos.venda_parou')
     AND CASE WHEN e.primeira_tentativa_em IS NULL
              THEN private.brizu_termos_prazo((e.dados ->> 'loja')::uuid) IS DISTINCT FROM (e.dados ->> 'prazo')::timestamptz
                   OR (e.tipo = 'termos.venda_vai_parar' AND (e.dados ->> 'prazo')::timestamptz <= pg_catalog.now())
              ELSE (e.reservado_ate IS NULL OR e.reservado_ate < pg_catalog.now())
                   AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = (e.dados ->> 'loja')::uuid AND s.owner_id = e.user_id)
         END;

  WITH alvo AS (
    SELECT s.id, s.owner_id, s.name, s.timezone, p.prazo,
           CASE WHEN p.prazo <= pg_catalog.now() THEN 'termos.venda_parou' ELSE 'termos.venda_vai_parar' END AS tipo
      FROM public.tenant_payment_accounts t
      JOIN public.shops s ON s.id = t.shop_id
     CROSS JOIN LATERAL (SELECT private.brizu_termos_prazo(s.id) AS prazo) p
     WHERE private.brizu_vende_online(s.id)
       -- três dias de folga para a rotina que ficou fora do ar; quem ligou a venda depois disso vê o aviso na tela
       AND p.prazo > pg_catalog.now() - interval '3 days' AND p.prazo <= pg_catalog.now() + interval '7 days'
  ), novo AS (
    INSERT INTO private.brizu_termos_avisos (shop_id, prazo, tipo) SELECT a.id, a.prazo, a.tipo FROM alvo a
    ON CONFLICT DO NOTHING RETURNING shop_id
  )
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT a.owner_id, a.tipo, pg_catalog.jsonb_build_object('loja', a.id, 'estabelecimento', a.name, 'fuso', a.timezone, 'prazo', a.prazo)
    FROM alvo a JOIN novo n ON n.shop_id = a.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION public.brizu_avisar_prazo_dos_termos() IS
  'Brizu 3533: põe na fila os e-mails do prazo dos termos (7 dias antes e no dia), um de cada, e tira os que perderam o sentido. Só o servidor.';

-- ── o que já existe passa a olhar a regra ───────────────────────────────────────────────────────────────────────────────────────
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3533: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- a dona vê, na faixa do aceite, quando a venda para
SELECT pg_temp.trocar(
  'public.brizu_meus_termos()',
  'jsonb_build_object(''id'', s.id, ''nome'', s.name)',
  'jsonb_build_object(''id'', s.id, ''nome'', s.name, ''fuso'', s.timezone,
                                                                       ''venda_para_em'', CASE WHEN private.brizu_vende_online(s.id) THEN private.brizu_termos_prazo(s.id) END)');

-- com a venda parada, o horário não fica preso à espera de um pagamento que não vai abrir
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
  '       AND (t.card_enabled OR t.pix_enabled);',
  '       AND (t.card_enabled OR t.pix_enabled)
       AND public.brizu_venda_online_liberada(t.shop_id);');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- ── permissões ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION private.brizu_termos_dona_mudou() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_termos_prazo(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_vende_online(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_venda_online_liberada(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_termos_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_termos_situacao(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_avisar_prazo_dos_termos() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_venda_online_liberada(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_avisar_prazo_dos_termos() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_termos_da_loja(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_termos_situacao(integer) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
