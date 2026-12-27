-- Rollback da 20261124003479 (aparelho a confirmar). Desfaça antes da 20261124003447.
-- Depois dele, quem herdou o número de uma conta só de WhatsApp volta a ver nela tudo o que é de antes: só use se a pessoa certa ficou
-- sem ver a própria conta, e avise o Brizu.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER zz_brizu_primeiro_email_da_conta ON auth.users;
DROP FUNCTION private.brizu_primeiro_email_da_conta();

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.brizu_entrada_whatsapp(text,text,uuid,text)'::regprocedure);
  v_de constant text := 'AND a.provado_em IS NOT NULL ';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003479: a entrada pelo WhatsApp não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_de, '');
END $$;

DROP POLICY "customers read own appointments" ON public.appointments;
CREATE POLICY "customers read own appointments" ON public.appointments
  FOR SELECT TO authenticated
  USING (public.eh_agendamento_do_usuario(client_id, agendado_por)
     AND (agendado_por = (SELECT auth.uid()) OR public.brizu_horario_mostra(id)));

CREATE OR REPLACE FUNCTION public.brizu_ficha_mostra(_client uuid, _desde timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_ficha_ligada l
     WHERE l.client_id = _client AND l.user_id = auth.uid()
       AND l.so_telefone AND l.confirmada_em IS NULL
       AND (_desde IS NULL OR _desde < coalesce(l.ligada_em, 'infinity'::timestamptz))
  )
$$;

CREATE OR REPLACE FUNCTION public.brizu_horario_mostra(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT private.brizu_horario_a_conferir(_appointment_id)
$$;

CREATE OR REPLACE FUNCTION private.brizu_horario_de_antes_nao_muda()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND OLD.agendado_por IS DISTINCT FROM auth.uid()
     AND EXISTS (SELECT 1 FROM public.clients c
                  WHERE c.id = OLD.client_id AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid()))
     AND NOT public.is_shop_member(OLD.shop_id, auth.uid())
     AND private.brizu_horario_a_conferir(OLD.id) THEN
    RAISE EXCEPTION 'horario_a_conferir' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.brizu_reconhecer_aparelho(_segredo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao auth.sessions%ROWTYPE;
  v_hash text;
  v_estreia timestamptz;
BEGIN
  IF _segredo IS NULL OR _segredo !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'aparelho inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_sessao FROM auth.sessions s
   WHERE s.id::text = auth.jwt() ->> 'session_id' AND s.user_id = v_conta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501';
  END IF;
  v_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(_segredo, 'UTF8')), 'hex');

  INSERT INTO private.brizu_aparelhos AS a (user_id, segredo_hash, estreia) VALUES (v_conta, v_hash, v_sessao.created_at)
  ON CONFLICT (user_id, segredo_hash) DO UPDATE SET visto_em = pg_catalog.now()
  RETURNING a.estreia INTO v_estreia;

  -- só vale o que estreou numa sessão ANTERIOR a esta. Data de sessão com data de sessão, do mesmo relógio: com o do banco, uma
  -- diferença entre os dois calaria o aviso; e duas sessões novas, trocando segredos, não se avalizam
  IF v_estreia < v_sessao.created_at THEN
    UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'aparelho_conhecido'
     WHERE e.user_id = v_conta AND e.tipo = 'conta.entrada_nova' AND e.dados ->> 'sessao' = v_sessao.id::text
       AND e.estado = 'pendente' AND e.primeira_tentativa_em IS NULL;
    RETURN;
  END IF;
  -- os 20 usados por último bastam, e ninguém enche a tabela com segredos inventados
  DELETE FROM private.brizu_aparelhos a
   WHERE a.user_id = v_conta
     AND a.segredo_hash NOT IN (SELECT n.segredo_hash FROM private.brizu_aparelhos n WHERE n.user_id = v_conta
                                 ORDER BY n.visto_em DESC, n.estreia DESC, n.segredo_hash LIMIT 20);
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_responde_pelo_numero(_user_id uuid, _segredo text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                   JOIN private.brizu_aparelhos quem ON quem.user_id = p.user_id AND quem.segredo_hash = private.brizu_hash_do_aparelho(_segredo)
                   LEFT JOIN private.brizu_aparelhos pediu ON pediu.user_id = p.user_id AND pediu.segredo_hash = p.aparelho_hash
                  WHERE p.user_id = _user_id AND quem.segredo_hash <> p.aparelho_hash
                    AND quem.estreia < coalesce(pediu.estreia, p.pedido_em));
$$;

DROP FUNCTION public.brizu_sessao_ve(uuid, timestamptz);
DROP FUNCTION public.brizu_sessao_ve_desde();
DROP FUNCTION private.brizu_sessao_da_conta_ve_desde(uuid, text);
DROP TABLE private.brizu_contas_por_aparelho;
DROP TRIGGER zz_brizu_ficha_anonimizada_fecha_aparelhos ON public.clients;
DROP FUNCTION private.brizu_ficha_anonimizada_fecha_aparelhos();
DO $$
DECLARE
  v_def text := pg_get_functiondef('private.lgpd_decisao_por_tabela()'::regprocedure);
  v_de constant text := E'\n    (''private.brizu_fichas_do_aparelho'', ''client_id'', ''apagar''),';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003479: a lista da anonimização não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_de, '');
END $$;
DROP TABLE private.brizu_fichas_do_aparelho;
DROP TABLE private.brizu_sessoes_do_aparelho;
ALTER TABLE private.brizu_aparelhos DROP COLUMN provado_em, DROP COLUMN id;
COMMIT;

NOTIFY pgrst, 'reload schema';
