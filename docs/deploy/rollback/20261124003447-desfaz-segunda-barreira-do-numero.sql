-- Rollback da 20261124003447 (segunda barreira do número). Volte o app ANTES: o de agora chama as funções daqui para entrar.
-- O número que já saiu de uma conta não volta sozinho, e as fichas marcadas continuam "a conferir" pela regra da 20261124003279, mas
-- os lembretes voltam a ir a esses números: antes, veja quantas fichas estão assim em private.brizu_ficha_numero (saiu_em).
-- Desfaça a 20261124003453 antes, se ela já entrou, e esta antes da 20261124003445.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.tirar(_funcao regprocedure, _trecho text, _volta text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _trecho, ''))) / length(_trecho) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003447: % não é a esperada', _funcao;
  END IF;
  EXECUTE replace(v_def, _trecho, _volta);
END $$;

SELECT pg_temp.tirar(
  'private.brizu_recusa_credencial(uuid,text)',
  ', private.brizu_recusa_por_numero(_usuario, _mudanca) /* [encaixe:motivo] */',
  ' /* [encaixe:motivo] */');
SELECT pg_temp.tirar(
  'public.excluir_conta_de_cliente(uuid,uuid,boolean)',
  'IF private.brizu_conta_so_de_whatsapp(_user_id)
       AND NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                        WHERE p.user_id = _user_id AND p.acao = ''exclusao'' AND p.liberacao_ate > now()) THEN
      RETURN ''confirmacao_do_numero_pendente'';
    END IF;
    IF _so_conferir', 'IF _so_conferir');
SELECT pg_temp.tirar(
  'public.brizu_pedir_email_da_conta(uuid,text,text)',
  'private.brizu_conta_so_de_whatsapp(u.id)',
  'u.email ~ ''^wa_[0-9]+@dz23\.local$''');
SELECT pg_temp.tirar(
  'public.brizu_horarios_a_conferir(uuid[])',
  '
      OR EXISTS (SELECT 1 FROM public.appointments a JOIN private.brizu_ficha_numero n ON n.client_id = a.client_id
                  WHERE a.id = id.id AND a.created_at < n.saiu_em AND n.saiu_em > coalesce(n.confirmado_em, ''-infinity''))', '');
SELECT pg_temp.tirar(
  'private.brizu_numero_da_ficha_trocado()',
  'IF coalesce(private.brizu_cadastro_fone_nacional(NEW.phone), '''')
       IS DISTINCT FROM coalesce(private.brizu_cadastro_fone_nacional(OLD.phone), '''') THEN
    UPDATE private.brizu_ficha_numero SET saiu_em = NULL WHERE client_id = NEW.id AND saiu_em IS NOT NULL;
  END IF;
  IF NEW.anonimizada_em', 'IF NEW.anonimizada_em');
SELECT pg_temp.tirar(
  'public.brizu_numero_da_ficha(uuid)',
  '''saiu'', EXISTS (SELECT 1 FROM private.brizu_ficha_numero n
                       WHERE n.client_id = c.id AND n.saiu_em > coalesce(n.confirmado_em, ''-infinity'')),
    ', '');
SELECT pg_temp.tirar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''numeros_que_sairam_da_conta'', (SELECT jsonb_agg(jsonb_build_object(''telefone'', s.telefone, ''em'', s.solto_em) ORDER BY s.solto_em)
                                             FROM private.brizu_numeros_soltos AS s WHERE s.user_id = u.id),
           ', '');
SELECT pg_temp.tirar(
  'private.brizu_descartar_vencidos(integer)',
  '
      (''private.brizu_entradas_a_confirmar'', ''expira_em < pg_catalog.now() - interval ''''1 day''''''),
      (''private.brizu_pedidos_do_numero'', ''libera_em < pg_catalog.now() - interval ''''30 days''''''),
      (''private.brizu_numeros_soltos'', ''solto_em < pg_catalog.now() - interval ''''12 months''''''),', '');

DROP FUNCTION private.brizu_recusa_por_numero(uuid, text);
DROP FUNCTION public.brizu_numero_recebe(uuid, text);
DROP FUNCTION public.brizu_conta_ficou_sem_porta(uuid);
DROP FUNCTION public.brizu_responder_pedido_do_numero(text, timestamptz, boolean);
DROP FUNCTION public.brizu_situacao_do_numero(text);
DROP FUNCTION public.brizu_liberar_pelo_numero(uuid, text, text);
DROP FUNCTION public.brizu_comecar_conta_vazia(uuid);
DROP FUNCTION public.brizu_confirmar_entrada(uuid, text);
DROP FUNCTION public.brizu_entrada_whatsapp(text, text, uuid, text);
DROP FUNCTION private.brizu_responde_pelo_numero(uuid, text);
DROP FUNCTION private.brizu_soltar_numero(uuid, text, text);
DROP FUNCTION private.brizu_conta_sem_porta(uuid);
DROP FUNCTION private.brizu_conta_so_de_whatsapp(uuid);
DROP FUNCTION private.brizu_hash_do_aparelho(text);
DROP TABLE private.brizu_pedidos_do_numero;
DROP TABLE private.brizu_numeros_soltos;
DROP TABLE private.brizu_entradas_a_confirmar;
DROP INDEX private.brizu_ficha_numero_saiu;
ALTER TABLE private.brizu_ficha_numero DROP COLUMN saiu_em;
-- o app de antes não conhece este aviso
DELETE FROM private.brizu_avisos_por_email WHERE tipo = 'conta.numero_saiu';

COMMIT;

NOTIFY pgrst, 'reload schema';
