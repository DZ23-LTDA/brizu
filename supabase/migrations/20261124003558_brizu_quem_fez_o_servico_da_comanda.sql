-- Quem fez o serviço incluído na comanda, e a comissão dele (PLANO-BRIZU, item 1.295).
-- Até aqui a comissão só nascia do atendimento: a barba incluída no corte agendado, e a comanda avulsa inteira, não geravam nada.
--   - cada serviço incluído pela equipe diz quem fez. Sem resposta, ninguém ganha, e a comanda fecha do mesmo jeito;
--   - fechar cria a comissão de cada um, na mesma transação: uma por item, por índice único. O percentual é o de sempre: o do serviço, e sem
--     ele o do profissional. A base é o preço cobrado no item, sem o desconto da comanda, como no atendimento;
--   - o serviço que veio do agendamento (sem incluido_por) não entra: a comissão dele nasce da conclusão;
--   - comanda já fechada não muda. Dona e sócia dizem depois quem fez, por até 90 dias, e só a comissão nasce;
--   - professional_id serve também ao produto (1.226, segunda parte). Por ora o banco só o aceita em serviço.
-- Fechar a comanda é trocado por trecho, na linha que a 003485 pôs: vale antes ou depois da 20261124003525.
-- Desfazer: docs/deploy/rollback/20261124003558-desfaz-quem-fez-o-servico-da-comanda.sql
-- Prova: tests/sql/quem-fez-o-servico-da-comanda.sql e tests/sql/quem-fez-concorrencia.sh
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

-- 1) onde fica. Sem ON DELETE: quem tem item é desativado, não excluído (o gatilho abaixo diz isso à pessoa)
ALTER TABLE public.comanda_items ADD COLUMN professional_id uuid REFERENCES public.professionals (id);
COMMENT ON COLUMN public.comanda_items.professional_id IS
  'Quem fez o serviço incluído pela equipe. Nulo: veio do agendamento, ninguém disse, ou foi dito depois do fechamento (aí está só na comissão).';
CREATE INDEX comanda_items_profissional_idx ON public.comanda_items (professional_id) WHERE professional_id IS NOT NULL;

ALTER TABLE public.commissions ADD COLUMN comanda_item_id uuid REFERENCES public.comanda_items (id) ON DELETE SET NULL;
COMMENT ON COLUMN public.commissions.comanda_item_id IS
  'O serviço da comanda que gerou a comissão, uma por item. A base e o percentual da hora ficam em base_centavos e percentual.';
CREATE UNIQUE INDEX commissions_comanda_item_idx ON public.commissions (comanda_item_id);

SELECT pg_temp.trocar('private.brizu_profissional_com_historico_nao_se_apaga()',
$de$OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = OLD.id)) THEN$de$,
$para$OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = OLD.id)
          OR EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.professional_id = OLD.id)) THEN$para$);

-- 2) dizer quem fez, com a comanda aberta: ao incluir (o gatilho da 003372, que já confere o item) ou depois
CREATE FUNCTION private.brizu_faz_servico_aqui(_shop_id uuid, _professional_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.professionals AS p WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.active)
$$;
COMMENT ON FUNCTION private.brizu_faz_servico_aqui(uuid, uuid) IS 'O profissional é deste estabelecimento e está ativo.';
REVOKE ALL ON FUNCTION private.brizu_faz_servico_aqui(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('private.brizu_item_da_comanda_registra()',
$de$  RETURN NEW;
$de$,
$para$  IF NEW.professional_id IS NOT NULL
     AND (NEW.kind <> 'service' OR NOT private.brizu_faz_servico_aqui(NEW.shop_id, NEW.professional_id)) THEN
    RAISE EXCEPTION 'profissional_invalido' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
$para$);

CREATE FUNCTION public.brizu_marcar_quem_fez(_item_id uuid, _professional_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
  v_comanda uuid;
  v_situacao text;
BEGIN
  SELECT i.shop_id, i.comanda_id INTO v_loja, v_comanda FROM public.comanda_items AS i WHERE i.id = _item_id;
  -- item que não existe e item de outro estabelecimento respondem igual
  IF v_loja IS NULL OR auth.uid() IS NULL OR public.is_shop_staff(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- como fechar: com o plano vencido, a comanda que existe ainda se encerra
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- a mesma trava do fechamento: quem chega depois dele vê a comanda fechada
  SELECT c.status INTO v_situacao FROM public.comandas AS c WHERE c.id = v_comanda FOR UPDATE;
  IF v_situacao IS DISTINCT FROM 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COMANDA_FECHADA');
  END IF;
  IF _professional_id IS NOT NULL AND NOT private.brizu_faz_servico_aqui(v_loja, _professional_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;
  UPDATE public.comanda_items AS i SET professional_id = _professional_id
   WHERE i.id = _item_id AND i.kind = 'service' AND i.incluido_por IS NOT NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ITEM_INVALIDO');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_marcar_quem_fez(uuid, uuid) IS
  'Diz, troca ou apaga (nulo) quem fez um serviço incluído pela equipe, com a comanda aberta. Equipe (is_shop_staff). Não responde nada sobre comissão.';
REVOKE ALL ON FUNCTION public.brizu_marcar_quem_fez(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_marcar_quem_fez(uuid, uuid) TO authenticated;

-- 3) a comissão. NÃO confere papel: quem chama confere e já segura a comanda
CREATE FUNCTION private.brizu_criar_comissao_do_item(_item_id uuid, _professional_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, comanda_item_id, base_centavos, percentual)
  SELECT i.shop_id, p.id, round(i.total_cents * x.pct / 10000, 2), 'pending', i.id, i.total_cents, x.pct
    FROM public.comanda_items AS i
    JOIN public.professionals AS p ON p.id = _professional_id AND p.shop_id = i.shop_id
    LEFT JOIN public.services AS s ON s.id = i.service_id AND s.shop_id = i.shop_id
   -- a regra de on_appointment_completed: o do serviço vale mesmo quando é zero
   CROSS JOIN LATERAL (SELECT coalesce(s.commission_pct, p.commission_pct) AS pct) AS x
   -- o que veio do agendamento (sem incluido_por) já gera a comissão dele na conclusão
   WHERE i.id = _item_id AND i.kind = 'service' AND i.incluido_por IS NOT NULL AND round(i.total_cents * x.pct / 10000, 2) > 0
  ON CONFLICT (comanda_item_id) DO NOTHING;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION private.brizu_criar_comissao_do_item(uuid, uuid) IS
  'Cria a comissão pendente de um serviço incluído na comanda, uma por item. Falso: já existia, ou não há percentual nem valor. NÃO confere papel.';
REVOKE ALL ON FUNCTION private.brizu_criar_comissao_do_item(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_comissoes_da_comanda(_comanda_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT private.brizu_criar_comissao_do_item(i.id, i.professional_id)
    FROM public.comanda_items AS i WHERE i.comanda_id = _comanda_id AND i.professional_id IS NOT NULL ORDER BY i.id
$$;
COMMENT ON FUNCTION private.brizu_comissoes_da_comanda(uuid) IS
  'As comissões dos serviços da comanda que dizem quem fez. Roda dentro do fechamento. NÃO confere papel.';
REVOKE ALL ON FUNCTION private.brizu_comissoes_da_comanda(uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);
$de$,
$para$  PERFORM private.brizu_baixar_produtos_da_comanda(_shop_id, _comanda_id, v_actor);
  PERFORM private.brizu_comissoes_da_comanda(_comanda_id);
$para$);

-- 4) o que fechou sem dizer quem fez. O prazo é o mesmo do atendimento sem comissão (003516)
CREATE FUNCTION private.brizu_servicos_sem_dono(_shop_id uuid, _item_id uuid DEFAULT NULL)
    RETURNS TABLE (id uuid, comanda_id uuid, nome text, base_centavos integer, fechada_em timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT i.id, i.comanda_id, i.name, i.total_cents, c.closed_at
    FROM public.comanda_items AS i JOIN public.comandas AS c ON c.id = i.comanda_id
    LEFT JOIN public.services AS s ON s.id = i.service_id AND s.shop_id = i.shop_id
   WHERE i.shop_id = _shop_id AND (_item_id IS NULL OR i.id = _item_id)
     AND i.kind = 'service' AND i.incluido_por IS NOT NULL AND i.professional_id IS NULL AND i.total_cents > 0
     -- 0% no serviço: ninguém ganha comissão dele, não há o que responder
     AND s.commission_pct IS DISTINCT FROM 0
     AND c.status = 'closed' AND c.closed_at >= private.brizu_desde_do_pedido_de_comissao()
     -- também a cancelada: a dona já tratou deste serviço
     AND NOT EXISTS (SELECT 1 FROM public.commissions AS k WHERE k.comanda_item_id = i.id)
$$;
COMMENT ON FUNCTION private.brizu_servicos_sem_dono(uuid, uuid) IS
  'Serviços incluídos em comanda fechada nos últimos 90 dias, sem quem fez e sem comissão. O único lugar que decide isso.';
REVOKE ALL ON FUNCTION private.brizu_servicos_sem_dono(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_servicos_sem_quem_fez(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH todos AS MATERIALIZED (SELECT x.* FROM private.brizu_servicos_sem_dono(_shop_id) AS x)
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM todos),
      'itens', coalesce(jsonb_agg(jsonb_build_object(
                 'id', t.id, 'comanda_id', t.comanda_id, 'nome', t.nome, 'base_centavos', t.base_centavos,
                 'dia', to_char(t.fechada_em AT TIME ZONE s.timezone, 'DD/MM/YYYY')) ORDER BY t.fechada_em DESC, t.id), '[]'::jsonb))
      FROM (SELECT * FROM todos ORDER BY fechada_em DESC, id LIMIT 50) AS t
      JOIN public.shops AS s ON s.id = _shop_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_servicos_sem_quem_fez(uuid) IS
  'Serviços de comanda fechada nos últimos 90 dias sem dizer quem fez: o total e os 50 mais novos. Só a dona e a sócia (42501).';
REVOKE ALL ON FUNCTION public.brizu_servicos_sem_quem_fez(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_servicos_sem_quem_fez(uuid) TO authenticated;

CREATE FUNCTION public.brizu_dizer_quem_fez(_item_id uuid, _professional_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
  v_comanda uuid;
BEGIN
  SELECT i.shop_id, i.comanda_id INTO v_loja, v_comanda FROM public.comanda_items AS i WHERE i.id = _item_id;
  IF v_loja IS NULL OR auth.uid() IS NULL OR public.brizu_dona_da_loja(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- dois cliques: o segundo espera aqui e já não acha o serviço na lista
  PERFORM 1 FROM public.comandas AS c WHERE c.id = v_comanda FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_servicos_sem_dono(v_loja, _item_id)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORA_DA_LISTA');
  END IF;
  IF NOT private.brizu_faz_servico_aqui(v_loja, _professional_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;
  IF NOT private.brizu_criar_comissao_do_item(_item_id, _professional_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERCENTUAL');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_dizer_quem_fez(uuid, uuid) IS
  'Cria a comissão de um serviço de comanda já fechada, para quem a dona disser que fez. A comanda não muda. Só a dona e a sócia (42501).';
REVOKE ALL ON FUNCTION public.brizu_dizer_quem_fez(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dizer_quem_fez(uuid, uuid) TO authenticated;

-- 5) a lista de comissões diz de onde veio e, à dona, quanto daquela comanda já voltou ao cliente
CREATE FUNCTION private.brizu_devolvido_da_comissao_do_item(_item_id uuid, _diferenca_de uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- a diferença não tem item: vale o da comissão de origem
  SELECT coalesce((
    SELECT CASE WHEN k.appointment_id IS NOT NULL THEN private.brizu_devolvido_da_comissao(k.appointment_id, NULL)
                ELSE (SELECT sum(d.valor_cents) FROM private.brizu_devolucoes_de_balcao AS d WHERE d.comanda_id = k.id AND d.desfeita_em IS NULL) END
      FROM public.comanda_items AS i JOIN public.comandas AS k ON k.id = i.comanda_id
     WHERE i.id = coalesce(_item_id, (SELECT o.comanda_item_id FROM public.commissions AS o WHERE o.id = _diferenca_de))), 0)::bigint
$$;
COMMENT ON FUNCTION private.brizu_devolvido_da_comissao_do_item(uuid, uuid) IS
  'Centavos já devolvidos ao cliente na comanda do serviço da comissão. Zero quando a comissão não é de item. Só informa.';
REVOKE ALL ON FUNCTION private.brizu_devolvido_da_comissao_do_item(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$c.client_package_id, c.sessao_do_pacote,$de$,
$para$c.client_package_id, c.comanda_item_id, c.sessao_do_pacote,$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
$de$THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de) END,$de$,
$para$THEN private.brizu_devolvido_da_comissao(p.appointment_id, p.diferenca_de)
                                                 + private.brizu_devolvido_da_comissao_do_item(p.comanda_item_id, p.diferenca_de) END,
                 'servico_da_comanda', (SELECT jsonb_build_object('nome', i.name, 'base_centavos', p.base_centavos, 'percentual', p.percentual)
                                          FROM public.comanda_items i WHERE i.id = p.comanda_item_id),$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de) > 0 END)$de$,
$para$THEN private.brizu_devolvido_da_comissao(c.appointment_id, c.diferenca_de)
                                              + private.brizu_devolvido_da_comissao_do_item(c.comanda_item_id, c.diferenca_de) > 0 END)$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
