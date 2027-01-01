-- Rollback da 20261124003533 (prazo dos termos). Volte o app ANTES: o servidor pergunta a brizu_venda_online_liberada antes de abrir cobrança.
-- Os aceites ficam. A venda online que estava parada volta a abrir. Só saem as datas de troca de dona e a marca dos e-mails já enviados.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 3533: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_meus_termos()',
  'jsonb_build_object(''id'', s.id, ''nome'', s.name, ''fuso'', s.timezone,
                                                                       ''venda_para_em'', CASE WHEN private.brizu_vende_online(s.id) THEN private.brizu_termos_prazo(s.id) END)',
  'jsonb_build_object(''id'', s.id, ''nome'', s.name)');
SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
  '       AND (t.card_enabled OR t.pix_enabled)
       AND public.brizu_venda_online_liberada(t.shop_id);',
  '       AND (t.card_enabled OR t.pix_enabled);');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

UPDATE private.brizu_avisos_por_email SET estado = 'desistido', motivo = 'prazo_dos_termos_desfeito', mensagem = NULL
 WHERE estado = 'pendente' AND tipo IN ('termos.venda_vai_parar', 'termos.venda_parou');
DROP TRIGGER zz_brizu_termos_dona_mudou ON public.shops;
DROP FUNCTION private.brizu_termos_dona_mudou();
DROP FUNCTION public.brizu_avisar_prazo_dos_termos();
DROP FUNCTION public.brizu_termos_situacao(integer);
DROP FUNCTION public.brizu_termos_da_loja(uuid);
DROP FUNCTION public.brizu_venda_online_liberada(uuid);
DROP FUNCTION private.brizu_vende_online(uuid);
DROP FUNCTION private.brizu_termos_prazo(uuid);
DROP TABLE private.brizu_termos_avisos;
DROP TABLE private.brizu_termos_dona_desde;
COMMIT;

NOTIFY pgrst, 'reload schema';
