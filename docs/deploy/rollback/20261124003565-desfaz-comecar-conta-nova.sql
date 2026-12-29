-- Rollback da 20261124003565. Volte o app ANTES: a tela "Começar uma conta nova" chama a função daqui. Desfaça antes da 20261124003552.
-- Só desfaz enquanto ninguém começou uma conta nova por aqui: depois disso, tirar as tabelas mostraria à conta antiga o horário de quem
-- saiu, e quem está no meio da troca perderia o dele. Nesse caso, voltar o app basta: sem a tela, ninguém chama a função.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE private.brizu_mudancas_de_conta, private.brizu_contas_separadas, private.brizu_numeros_soltos IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_mudancas_de_conta) OR EXISTS (SELECT 1 FROM private.brizu_contas_separadas)
     OR EXISTS (SELECT 1 FROM private.brizu_numeros_soltos WHERE motivo = 'comecou_conta_nova') THEN
    RAISE EXCEPTION '3565 (volta): já há conta nova começada por aqui. Volte só o app e deixe o banco como está';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3565 (volta): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '                 THEN _conta_logada END)
    RETURNING id INTO _client;
    PERFORM private.brizu_troca_de_telefone_conciliar(_shop_id, f.id, _client) FROM unnest(_do_anterior) AS f(id);',
  '                 THEN _conta_logada END)
    RETURNING id INTO _client;');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '    -- a ficha de quem usava o número antes sai do caminho; a equipe corrige o telefone dela na conciliação
    UPDATE public.clients c SET telefone_em_conciliacao = true
     WHERE c.id = ANY (_do_anterior) AND NOT c.telefone_em_conciliacao;
    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,',
  '    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name, _do_anterior);',
  '      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name);');
SELECT pg_temp.trocar(
  'private.brizu_ficha_pendente_da_reserva(uuid,text,text,uuid[])',
  '     AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
     AND c.id <> ALL (_do_anterior)
   ORDER BY c.telefone_em_conciliacao, c.created_at, c.id',
  '     AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
   ORDER BY c.telefone_em_conciliacao, c.created_at, c.id');
SELECT pg_temp.trocar(
  'private.brizu_ficha_pendente_da_reserva(uuid,text,text,uuid[])',
  '_nome text, _do_anterior uuid[])',
  '_nome text)');
DROP FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text, uuid[]);
REVOKE ALL ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text) IS
  'Brizu 3411: ficha a conferir para a reserva sem login num número de quem tem conta. NULL = o número está livre.';
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '  IF _conta_logada IS NOT NULL THEN
    _do_anterior := private.brizu_fichas_do_dono_anterior(_shop_id, _conta_logada, _fone);
  END IF;
  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica',
  '  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
    AND c.id <> ALL (_do_anterior)
  ORDER BY c.created_at',
  '    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at');
SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
  '  _achou boolean := false;
  -- 20261124003565: fichas de quem usava o número antes
  _do_anterior uuid[] := ''{}'';
BEGIN',
  '  _achou boolean := false;
BEGIN');
SELECT pg_temp.trocar(
  'public.brizu_conta_ficou_sem_porta(uuid)',
  's.motivo IN (''nao_fui_eu'', ''comecou_conta_nova'')',
  's.motivo = ''nao_fui_eu''');
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''private.brizu_mudancas_de_conta'', ''ate < pg_catalog.now() - interval ''''1 day''''''),
      (''private.brizu_numeros_soltos'', ',
  '(''private.brizu_numeros_soltos'', ');
SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  '  PERFORM private.brizu_cadastro_ligar(_user_id, ''phone'', true);
  PERFORM private.brizu_levar_para_a_conta_nova(_user_id, _fone);',
  '  PERFORM private.brizu_cadastro_ligar(_user_id, ''phone'', true);');
SELECT pg_temp.trocar(
  'public.brizu_apagar_deste_aparelho()',
  'v_so_ele := NOT private.brizu_outro_aparelho_usou(v_conta, v_aparelho, v_desde);',
  'v_so_ele := NOT EXISTS (
    SELECT 1 FROM private.brizu_aparelhos o
      LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.user_id = o.user_id AND x.segredo_hash = o.segredo_hash
      LEFT JOIN auth.sessions s ON s.id = x.session_id
     WHERE o.user_id = v_conta AND o.id <> v_aparelho AND greatest(o.visto_em, s.updated_at) >= v_desde);');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  'WHERE (a.client_id = ANY (v_fichas) AND a.created_at >= private.brizu_ficha_corte(a.client_id, _user_id)
          AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_separadas s WHERE s.conta_antiga = _user_id AND s.conta_nova = a.agendado_por)) OR',
  'WHERE (a.client_id = ANY (v_fichas) AND a.created_at >= private.brizu_ficha_corte(a.client_id, _user_id)) OR');
SELECT pg_temp.trocar(
  'private.brizu_sessao_do_cliente(uuid)',
  'AND public.eh_cliente_do_usuario(ap.client_id) AND NOT private.brizu_marcado_por_quem_saiu(ap.agendado_por)',
  'AND public.eh_cliente_do_usuario(ap.client_id)');
SELECT pg_temp.trocar(
  'public.eh_agendamento_do_usuario(uuid,uuid)',
  'OR (public.eh_cliente_do_usuario(_client_id) AND NOT private.brizu_marcado_por_quem_saiu(_agendado_por))',
  'OR public.eh_cliente_do_usuario(_client_id)');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION public.brizu_comecar_conta_nova(uuid, uuid, text);
DROP FUNCTION private.brizu_fichas_do_dono_anterior(uuid, uuid, text);
DROP FUNCTION private.brizu_levar_para_a_conta_nova(uuid, text);
DROP FUNCTION private.brizu_outro_aparelho_usou(uuid, uuid, timestamptz);
DROP FUNCTION private.brizu_marcado_por_quem_saiu(uuid);
DROP TABLE private.brizu_mudancas_de_conta;
DROP TABLE private.brizu_contas_separadas;
ALTER TABLE private.brizu_numeros_soltos DROP CONSTRAINT brizu_numeros_soltos_motivo_check;
ALTER TABLE private.brizu_numeros_soltos ADD CONSTRAINT brizu_numeros_soltos_motivo_check
  CHECK (motivo IN ('email_nao_e_meu', 'nao_fui_eu'));
COMMIT;
