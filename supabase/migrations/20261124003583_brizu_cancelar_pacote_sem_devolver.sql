-- Cancelar um pacote vendido sem devolver o valor (PLANO-BRIZU, item 1.311).
--   - antes era um UPDATE direto de client_packages.status: a gerência cancelava pacote pago, com horário marcado, sem rastro;
--   - pacote com valor recebido: só a dona e a sócia, as mesmas que devolvem (20261124003519). Sem valor: a gestão;
--   - motivo obrigatório; fica quem cancelou e quando. O cliente vê a data, nunca o motivo;
--   - horário em aberto marcado com o pacote segura, como na devolução. Assim nenhuma sessão volta para pacote cancelado;
--   - plano vencido cancela, porque encerra o que existe; suspenso, não;
--   - receita, comissão e pontos não mudam. Devolver depois continua possível, por brizu_devolver_do_pacote.
-- Travas: pacote, ficha do cliente. Usar sessão, marcar horário e devolver travam o mesmo pacote: um espera o outro.
-- Desfazer: docs/deploy/rollback/20261124003583-desfaz-cancelar-pacote-sem-devolver.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

-- igual, para mudar o que a função devolve: o Postgres exige apagar antes de criar
CREATE OR REPLACE FUNCTION pg_temp.trocar_retorno(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE 'DROP FUNCTION ' || _funcao;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- 1) o rastro. IF NOT EXISTS: o rollback deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_cancelamentos_do_pacote (
  client_package_id uuid PRIMARY KEY REFERENCES public.client_packages (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- texto livre: some quando a ficha do cliente é anonimizada
  motivo text CHECK (length(motivo) <= 200),
  cancelado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  cancelado_em timestamp with time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS brizu_cancelamentos_do_pacote_loja_idx ON private.brizu_cancelamentos_do_pacote (shop_id);
ALTER TABLE private.brizu_cancelamentos_do_pacote ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_cancelamentos_do_pacote FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_cancelamentos_do_pacote IS
  'Quem cancelou cada pacote sem devolver, quando e por quê. Grava brizu_cancelar_pacote; a gestão lê por brizu_cancelamentos_dos_pacotes.';

-- 2) cancelar
CREATE FUNCTION public.brizu_cancelar_pacote(_client_package_id uuid, _motivo text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p public.client_packages%ROWTYPE;
  v_motivo text := nullif(btrim(_motivo), '');
  v_horarios integer;
  v_anonimizada boolean;
BEGIN
  -- antes de travar: quem não pode cancelar não segura o pacote de ninguém. Pacote que não existe e o de outro
  -- estabelecimento respondem igual
  SELECT cp.* INTO p FROM public.client_packages AS cp WHERE cp.id = _client_package_id;
  IF NOT FOUND OR auth.uid() IS NULL
     OR (CASE WHEN p.price_paid_cents > 0 THEN public.brizu_dona_da_loja(p.shop_id, auth.uid())
              ELSE public.is_shop_manager(p.shop_id, auth.uid()) END) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(p.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) NOT BETWEEN 3 AND 200 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
  END IF;

  SELECT cp.* INTO p FROM public.client_packages AS cp WHERE cp.id = _client_package_id FOR UPDATE;
  IF p.status = 'canceled' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_CANCELADO');
  END IF;
  IF p.status = 'depleted' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESGOTADO');
  END IF;
  SELECT count(*) INTO v_horarios FROM private.brizu_horarios_do_pacote(p.id);
  IF v_horarios > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_MARCADO', 'horarios', v_horarios);
  END IF;

  -- a ficha travada: a anonimização que corre junto espera e apaga o motivo, ou já terminou e ele não entra
  SELECT c.anonimizada_em IS NOT NULL INTO v_anonimizada FROM public.clients AS c WHERE c.id = p.client_id FOR SHARE;
  UPDATE public.client_packages AS cp SET status = 'canceled' WHERE cp.id = p.id;
  INSERT INTO private.brizu_cancelamentos_do_pacote (client_package_id, shop_id, motivo, cancelado_por, cancelado_em)
  VALUES (p.id, p.shop_id, CASE WHEN v_anonimizada THEN NULL ELSE v_motivo END, auth.uid(), clock_timestamp());
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_cancelar_pacote(uuid, text) IS
  'Cancela um pacote vendido sem devolver nada, com motivo. Com valor recebido, dona e sócia (brizu_dona_da_loja); sem valor, a gestão (is_shop_manager). Horário em aberto com o pacote segura (HORARIO_MARCADO).';
REVOKE ALL ON FUNCTION public.brizu_cancelar_pacote(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_pacote(uuid, text) TO authenticated;

-- 3) o que a gestão lê na lista de pacotes vendidos
CREATE FUNCTION public.brizu_cancelamentos_dos_pacotes(_shop_id uuid)
    RETURNS TABLE (client_package_id uuid, cancelado_em timestamp with time zone, cancelado_por text, motivo text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT x.client_package_id, x.cancelado_em, nullif(btrim(q.full_name), ''), x.motivo
    FROM private.brizu_cancelamentos_do_pacote AS x
    LEFT JOIN public.profiles AS q ON q.id = x.cancelado_por
   WHERE x.shop_id = _shop_id
   ORDER BY x.cancelado_em DESC, x.client_package_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_cancelamentos_dos_pacotes(uuid) IS
  'Os pacotes do estabelecimento cancelados sem devolução: quando, por quem e por quê. Só a gestão (is_shop_manager).';
REVOKE ALL ON FUNCTION public.brizu_cancelamentos_dos_pacotes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelamentos_dos_pacotes(uuid) TO authenticated;

-- 4) o status não se grava mais direto: nem pela API, nem pelo servidor, que não usa
DROP POLICY "ClientPkg: gestao cancela" ON public.client_packages;
REVOKE UPDATE ON public.client_packages FROM authenticated, service_role;

-- 5) o motivo é texto livre: some com a ficha do cliente
SELECT pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  RETURN NULL;
$de$,
$para$  UPDATE private.brizu_cancelamentos_do_pacote AS x SET motivo = NULL
    FROM public.client_packages AS cp
   WHERE cp.id = x.client_package_id AND cp.client_id = NEW.id AND x.motivo IS NOT NULL;
  RETURN NULL;
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_motivo_da_devolucao_some()'::regprocedure), $m$brizu_cancelamentos_do_pacote$m$) = 0;

-- 6) o cliente vê quando foi cancelado, com ou sem devolução, em "Meus pacotes" e em Baixar meus dados
CREATE FUNCTION private.brizu_pacote_cancelado_em(_client_package_id uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(
           (SELECT x.cancelado_em FROM private.brizu_cancelamentos_do_pacote AS x WHERE x.client_package_id = cp.id),
           (SELECT min(d.feita_em) FROM private.brizu_devolucoes_do_pacote AS x
              JOIN private.brizu_devolucoes_de_balcao AS d ON d.id = x.devolucao_id
             WHERE x.client_package_id = cp.id AND d.desfeita_em IS NULL AND x.status_antes <> 'canceled'))
    FROM public.client_packages AS cp
   WHERE cp.id = _client_package_id AND cp.status = 'canceled'
$$;
COMMENT ON FUNCTION private.brizu_pacote_cancelado_em(uuid) IS
  'Quando o pacote foi cancelado: por brizu_cancelar_pacote ou pela devolução. Nulo: não está cancelado, ou foi antes da 20261124003583.';
REVOKE ALL ON FUNCTION private.brizu_pacote_cancelado_em(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- sem conferir o corpo entre um passo e outro: a coluna nova só é preenchida na troca seguinte
SET LOCAL check_function_bodies = off;
SELECT pg_temp.trocar_retorno('public.brizu_meus_pacotes()', 'devolvido_cents bigint)', 'devolvido_cents bigint, cancelado_em timestamp with time zone)');
SET LOCAL check_function_bodies = on;
SELECT pg_temp.trocar('public.brizu_meus_pacotes()',
$de$         private.brizu_devolvido_do_pacote(cp.id)
$de$,
$para$         private.brizu_devolvido_do_pacote(cp.id),
         private.brizu_pacote_cancelado_em(cp.id)
$para$);
COMMENT ON FUNCTION public.brizu_meus_pacotes() IS
  'Brizu: pacotes do próprio cliente (fichas ligadas ao auth.uid(), em todas as lojas), só com os campos da tela /app/pacotes, com o que já foi devolvido e quando foi cancelado, sem o motivo. Sem sessão: 42501. Só leitura.';
REVOKE ALL ON FUNCTION public.brizu_meus_pacotes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_pacotes() TO authenticated, service_role;

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'devolvido_centavos', private.brizu_devolvido_do_pacote(k.id),
$de$,
$para$           'devolvido_centavos', private.brizu_devolvido_do_pacote(k.id),
           'cancelado_em', private.brizu_pacote_cancelado_em(k.id),
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION pg_temp.trocar_retorno(regprocedure, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
