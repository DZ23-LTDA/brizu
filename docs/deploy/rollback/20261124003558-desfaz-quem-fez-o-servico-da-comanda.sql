-- Desfaz 20261124003558 (quem fez o serviço da comanda). Primeiro o app volta, depois este arquivo, ANTES do da 003532.
-- As comissões que nasceram de item de comanda FICAM, sem dizer de onde vieram: são de quem fez o serviço, e podem já estar pagas. Antes de
-- rodar, guarde a origem delas:
--   select id, professional_id, amount, status, comanda_item_id, base_centavos, percentual from public.commissions where comanda_item_id is not null;
-- Quem fez cada serviço, gravado no item, também se perde:
--   select id, comanda_id, professional_id from public.comanda_items where professional_id is not null;
BEGIN;
SET LOCAL lock_timeout = '10s';

-- com serviço marcado ou comissão de comanda, só segue quem disser que já copiou: SET brizu.historico_guardado = 'sim'; na mesma sessão
DO $$
BEGIN
  IF coalesce(current_setting('brizu.historico_guardado', true), '') <> 'sim'
     AND (EXISTS (SELECT 1 FROM public.commissions WHERE comanda_item_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.comanda_items WHERE professional_id IS NOT NULL)) THEN
    RAISE EXCEPTION '3558: há serviço marcado. Guarde a origem (roteiro, item 1.295) e rode antes: SET brizu.historico_guardado = ''sim'';';
  END IF;
END $$;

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

SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de)
                                              + private.brizu_devolvido_da_comissao_do_item(c.comanda_item_id, c.diferenca_de) > 0 END)$de$,
$para$THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de) > 0 END)$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de)
                                                 + private.brizu_devolvido_da_comissao_do_item(p.comanda_item_id, p.diferenca_de) END,
                 'servico_da_comanda', (SELECT jsonb_build_object('nome', i.name, 'base_centavos', p.base_centavos, 'percentual', p.percentual)
                                          FROM public.comanda_items i WHERE i.id = p.comanda_item_id),$de$,
$para$THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de) END,$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$c.client_package_id, c.comanda_item_id, c.sessao_do_pacote,$de$,
$para$c.client_package_id, c.sessao_do_pacote,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);
  PERFORM private.brizu_comissoes_da_comanda(_comanda_id);
$de$,
$para$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);
$para$);
SELECT pg_temp.trocar('private.brizu_item_da_comanda_registra()',
$de$  IF NEW.professional_id IS NOT NULL
     AND (NEW.kind <> 'service' OR NOT private.brizu_faz_servico_aqui(NEW.shop_id, NEW.professional_id)) THEN
    RAISE EXCEPTION 'profissional_invalido' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
$de$,
$para$  RETURN NEW;
$para$);
SELECT pg_temp.trocar('private.brizu_profissional_com_historico_nao_se_apaga()',
$de$OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = OLD.id)
          OR EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.professional_id = OLD.id)) THEN$de$,
$para$OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = OLD.id)) THEN$para$);

DROP FUNCTION private.brizu_devolvido_da_comissao_do_item(uuid, uuid);
DROP FUNCTION public.brizu_dizer_quem_fez(uuid, uuid);
DROP FUNCTION public.brizu_servicos_sem_quem_fez(uuid);
DROP FUNCTION private.brizu_servicos_sem_dono(uuid, uuid);
DROP FUNCTION private.brizu_comissoes_da_comanda(uuid);
DROP FUNCTION private.brizu_criar_comissao_do_item(uuid, uuid);
DROP FUNCTION public.brizu_marcar_quem_fez(uuid, uuid);
DROP FUNCTION private.brizu_faz_servico_aqui(uuid, uuid);

ALTER TABLE public.commissions DROP COLUMN comanda_item_id;
ALTER TABLE public.comanda_items DROP COLUMN professional_id;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
