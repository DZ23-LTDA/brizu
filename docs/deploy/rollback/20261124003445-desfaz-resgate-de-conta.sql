-- Rollback da 20261124003445 (resgate de conta). Apaga os pedidos e as esperas em andamento, a lista da conferência e as travas: antes,
-- cancele pela tela o que estiver em espera. O e-mail novo de um resgate já concluído continua valendo.
-- A 20261124003447 e a 20261124003453 usam private.brizu_recusa_credencial: desfaça as duas ANTES desta. Volte o app ANTES.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.tirar(_funcao regprocedure, _trecho text, _volta text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _trecho, ''))) / length(_trecho) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003445: % não é a esperada', _funcao;
  END IF;
  EXECUTE replace(v_def, _trecho, _volta);
END $$;

DO $$
BEGIN
  IF pg_get_functiondef('private.brizu_recusa_credencial(uuid,text)'::regprocedure) !~ 'brizu_recusa_por_resgate\(_usuario, _mudanca\) /\* \[encaixe:motivo\] \*/' THEN
    RAISE EXCEPTION 'reversão da 20261124003445: outra migração pôs um motivo em brizu_recusa_credencial; desfaça essa antes';
  END IF;
END $$;

SELECT pg_temp.tirar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '
  -- resgate de conta (20261124003445)
  IF private.brizu_loja_travada_por_resgate(_shop_id) IS NOT NULL THEN
    RAISE EXCEPTION ''resgate_em_andamento'' USING ERRCODE = ''42501'', DETAIL = private.brizu_loja_travada_por_resgate(_shop_id)::text;
  END IF;', '');
SELECT pg_temp.tirar(
  'private.brizu_descartar_vencidos(integer)',
  '
      (''private.brizu_resgates'', ''estado IN (''''concluido'''', ''''recusado'''', ''''cancelado'''', ''''vencido'''') AND coalesce(trava_ate, encerrado_em) < pg_catalog.now() - interval ''''6 months''''''),', '');

DROP TRIGGER IF EXISTS aa_brizu_guarda_credencial ON auth.users;
DROP TRIGGER IF EXISTS aa_brizu_guarda_identidade ON auth.identities;
DROP TRIGGER aa_brizu_guarda_fator_no_resgate ON public.user_passkeys;
DROP TRIGGER aa_brizu_guarda_fator_no_resgate ON private.brizu_segundo_fator_email;
DROP TRIGGER aa_brizu_guarda_fator_no_resgate ON private.brizu_codigos_de_recuperacao;
DROP TRIGGER aa_brizu_guarda_loja_no_resgate ON public.shops;
DROP TRIGGER aa_brizu_guarda_loja_no_resgate ON public.shop_members;
DROP TRIGGER aa_brizu_guarda_loja_no_resgate ON public.tenant_payment_accounts;

DROP FUNCTION public.brizu_devolver_conta_pela_plataforma(uuid, text[], text);
DROP FUNCTION public.brizu_buscar_conta_guardada(text, text, text);
DROP FUNCTION public.brizu_link_do_resgate_enviado(uuid, text);
DROP FUNCTION public.brizu_gravar_link_do_resgate(uuid, text);
DROP FUNCTION public.brizu_registrar_mensagem_do_resgate(uuid, boolean);
DROP FUNCTION public.brizu_tarefas_do_resgate();
DROP FUNCTION public.brizu_fechar_resgate(uuid);
DROP FUNCTION public.brizu_abrir_conclusao_do_resgate(text);
DROP FUNCTION public.brizu_resgates_para_mim();
DROP FUNCTION public.brizu_cancelar_resgate_da_conta(uuid);
DROP FUNCTION public.brizu_cancelar_resgate_pelo_aviso(uuid, uuid);
DROP FUNCTION private.brizu_cancelar_resgate(uuid, uuid, text);
DROP FUNCTION public.brizu_reenviar_link_do_resgate(uuid);
DROP FUNCTION public.brizu_encerrar_resgate(uuid, text);
DROP FUNCTION public.brizu_confirmar_resgate(uuid);
DROP FUNCTION public.brizu_aprovar_resgate(uuid, uuid, text[], text, boolean);
DROP FUNCTION public.brizu_resgates_da_plataforma();
DROP FUNCTION private.brizu_mascarar_email(text);
DROP FUNCTION public.brizu_gravar_lista_do_resgate(text[]);
DROP FUNCTION public.brizu_lista_do_resgate();
DROP FUNCTION private.brizu_exigir_lista(text[]);
DROP FUNCTION private.brizu_plataforma_ativa(uuid);
DROP FUNCTION private.brizu_exigir_motivo(text);
DROP FUNCTION private.brizu_exigir_plataforma();
DROP FUNCTION public.brizu_confirmar_pedido_de_resgate(uuid, text);
DROP FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text);
DROP FUNCTION private.brizu_parar_avisos_do_resgate(uuid);
DROP FUNCTION private.brizu_avisar_resgate(uuid, integer);
DROP FUNCTION private.brizu_resgate_sem_espera(uuid);
DROP FUNCTION private.brizu_canais_do_resgate(uuid);
DROP FUNCTION public.brizu_loja_em_resgate(uuid);
DROP FUNCTION private.brizu_guarda_loja_no_resgate();
DROP FUNCTION private.brizu_guarda_fator_no_resgate();
DROP FUNCTION private.brizu_guarda_identidade();
DROP FUNCTION private.brizu_guarda_credencial();
DROP FUNCTION private.brizu_recusa_credencial(uuid, text);
DROP FUNCTION private.brizu_recusa_por_resgate(uuid, text);
DROP FUNCTION private.brizu_loja_travada_por_resgate(uuid);
DROP FUNCTION private.brizu_lojas_e_donas(uuid);
DROP TABLE private.brizu_resgate_avisos;
DROP TABLE private.brizu_resgates;
DROP TABLE private.brizu_resgate_lista;
-- o app de antes não conhece estes avisos
DELETE FROM private.brizu_avisos_por_email WHERE tipo LIKE 'resgate.%' OR tipo = 'conta.guardada_devolvida';

COMMIT;

NOTIFY pgrst, 'reload schema';
