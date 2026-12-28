-- Desfaz 20261124003521 (dados do profissional que excluiu a conta). ANTES: volte o app, que chama a função com 5 parâmetros.
-- O que já foi apagado NÃO volta: a ficha segue "Profissional que saiu", e os horários cancelados seguem cancelados. Cada
-- tabela à parte fica se tiver alguma linha, e reaplicar a migração continua de onde parou. Enquanto estiver desfeita: as telas
-- mostram "Profissional que saiu" no acerto, quem sai não é lembrado, e a dona volta a poder ficar com o valor de um horário que
-- caiu na saída. Antes de desfazer, peça a ela para devolver o que está pendente em Hoje.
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

SELECT pg_temp.trocar('public.brizu_gorjetas_da_loja(uuid)',
$de$'nome', coalesce(private.brizu_nome_para_o_acerto(t.profissional_id), t.profissional_nome),$de$,
$para$'nome', t.profissional_nome,$para$);
SELECT pg_temp.trocar('public.brizu_gorjetas_da_loja(uuid)',
$de$coalesce(min(private.brizu_nome_para_o_acerto(p.id)), (array_agg$de$,
$para$coalesce(min(p.name), (array_agg$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$ORDER BY r.pendente DESC, private.brizu_nome_para_o_acerto(p.id), r.professional_id)$de$,
$para$ORDER BY r.pendente DESC, p.name, r.professional_id)$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$'nome', private.brizu_nome_para_o_acerto(p.id),$de$,
$para$'nome', p.name,$para$);
-- a coluna nova muda o retorno: apagar e recriar com o corpo em vigor
DO $$
DECLARE
  v text := pg_get_functiondef('public.brizu_devolucoes_que_falharam(uuid)'::regprocedure);
BEGIN
  IF length(v) - length(replace(v, $a$contestacao text, precisa_voltar boolean)$a$, '')) <> length($a$contestacao text, precisa_voltar boolean)$a$) THEN RAISE EXCEPTION 'lista de devoluções: trecho não achado uma vez'; END IF;
  v := replace(v, $a$contestacao text, precisa_voltar boolean)$a$, $a$contestacao text)$a$);
  IF length(v) - length(replace(v, $a$private.brizu_contestacao_do_pagamento(p.id),
         private.brizu_precisa_voltar(p.id)
$a$, '')) <> length($a$private.brizu_contestacao_do_pagamento(p.id),
         private.brizu_precisa_voltar(p.id)
$a$) THEN RAISE EXCEPTION 'lista de devoluções: trecho não achado uma vez'; END IF;
  v := replace(v, $a$private.brizu_contestacao_do_pagamento(p.id),
         private.brizu_precisa_voltar(p.id)
$a$, $a$private.brizu_contestacao_do_pagamento(p.id)
$a$);
  DROP FUNCTION public.brizu_devolucoes_que_falharam(uuid);
  EXECUTE v;
END $$;
COMMENT ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) IS
  'Devoluções online que falharam, com o dinheiro ainda no estabelecimento e sem nova tentativa. Lê a gestão; pode_devolver só para a dona e a sócia. contestacao: aberta trava a decisão; perdida só deixa ficar com o valor.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) TO authenticated;
SELECT pg_temp.trocar('public.brizu_ficar_com_o_valor(uuid)',
$de$  -- o cliente não cancelou: o profissional saiu, e este valor precisa voltar (20261124003521)
  IF private.brizu_precisa_voltar(r.payment_id) THEN
    RAISE EXCEPTION 'O cliente não cancelou este horário: o valor precisa ser devolvido.' USING ERRCODE = 'P0001';
  END IF;
  -- suspenso não decide ficar com dinheiro do cliente; devolver continua livre
$de$,
$para$  -- suspenso não decide ficar com dinheiro do cliente; devolver continua livre
$para$);
SELECT pg_temp.trocar('public.emit_appointment_event()',
$de$          'starts_at', NEW.starts_at,
          'status', NEW.status
        ) || CASE WHEN current_setting('brizu.saida_da_equipe', true) = 'on'
                  THEN jsonb_build_object('saida_da_equipe', true, 'devolucao_com_a_loja', current_setting('brizu.devolucao_com_a_loja', true) = 'on')
                  ELSE '{}'::jsonb END);$de$,
$para$          'starts_at', NEW.starts_at,
          'status', NEW.status
        ));$para$);
SELECT pg_temp.trocar('public.cancel_appointment(uuid, text)',
$de$case when _equipe or current_setting('brizu.saida_da_equipe', true) = 'on' then 'on' else 'off' end$de$,
$para$case when _equipe then 'on' else 'off' end$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           'lojas_de_que_e_dono', ($de$,
$para$              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', ($para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           -- só as próprias (20261124003511)$de$,
$para$              WHERE pr.user_id = _user_id),
           -- só as próprias (20261124003511)$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           -- as que passaram pelo caixa (20261124003483)$de$,
$para$              WHERE pr.user_id = _user_id),
           -- as que passaram pelo caixa (20261124003483)$para$);
SELECT pg_temp.trocar('public.excluir_conta_de_cliente(uuid, uuid, boolean)',
$de$    PERFORM private.brizu_tirar_dados_do_profissional(_user_id, NULL);
    DELETE FROM auth.users WHERE id = _user_id;
$de$,
$para$    DELETE FROM auth.users WHERE id = _user_id;
$para$);
SELECT pg_temp.trocar('public.excluir_conta_de_cliente(uuid, uuid, boolean)',
$de$    THEN
      RETURN 'vinculo';
    END IF;
    -- quem já saiu da equipe: os horários que ficaram com a ficha esperam a gestão, e o pedido fica pendente
    IF NOT _so_conferir THEN
      PERFORM private.brizu_prender_fichas(_user_id);
    END IF;
    IF EXISTS (SELECT 1 FROM private.brizu_horarios_de_quem_sai(_user_id)) THEN
      RETURN 'horarios';
    END IF;
$de$,
$para$    THEN
      RETURN 'vinculo';
    END IF;
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$    jsonb_build_object('pedido_id', _pedido_id) || v_saida
$de$,
$para$    jsonb_build_object('pedido_id', _pedido_id)
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$    v_saida := private.brizu_tirar_dados_do_profissional(_user, _ator);
    DELETE FROM auth.users WHERE id = _user;
$de$,
$para$    DELETE FROM auth.users WHERE id = _user;
$para$);
-- a declaração sai depois de quem a usa: cada troca já compila a função
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$  _status text;
  v_saida jsonb := '{}';
BEGIN
$de$,
$para$  _status text;
BEGIN
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$      RETURN 'concessao';
    END IF;
    IF private.brizu_impede_a_saida(_pedido_id, _cancelar_horarios) IS NOT NULL THEN
      RETURN private.brizu_impede_a_saida(_pedido_id, _cancelar_horarios);
    END IF;
$de$,
$para$      RETURN 'concessao';
    END IF;
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
    IF NOT _so_conferir THEN
      PERFORM private.brizu_prender_fichas(_user);
    END IF;
$de$,
$para$  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$_so_conferir boolean DEFAULT false, _cancelar_horarios boolean DEFAULT false)$de$,
$para$_so_conferir boolean DEFAULT false)$para$);
DROP FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean);
REVOKE ALL ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean) TO service_role;

DROP TRIGGER brizu_quem_saiu_nao_volta_na_ficha ON public.professionals;
DROP FUNCTION private.brizu_quem_saiu_nao_volta_na_ficha();
DROP TRIGGER brizu_quem_saiu_nao_recebe_horario ON public.appointments;
DROP FUNCTION private.brizu_quem_saiu_nao_recebe_horario();
DROP FUNCTION public.brizu_aviso_de_saida_enviado(uuid, uuid, text, uuid);
DROP FUNCTION public.brizu_pegar_avisos_de_saida(integer);
DROP FUNCTION public.brizu_o_que_segura_a_saida(uuid[]);
DROP FUNCTION public.brizu_saidas_da_equipe(uuid);
DROP FUNCTION private.brizu_tirar_dados_do_profissional(uuid, uuid);
DROP FUNCTION private.brizu_devolucoes_da_saida();
DROP FUNCTION private.brizu_precisa_voltar(uuid);
DROP FUNCTION private.brizu_impede_a_saida(uuid, boolean);
DROP FUNCTION private.brizu_a_devolver_na_saida(uuid);
DROP FUNCTION private.brizu_horarios_de_quem_sai(uuid);
DROP FUNCTION private.brizu_prazo_da_exclusao(uuid);
DROP FUNCTION private.brizu_apagar_nomes_vencidos();
DROP FUNCTION private.brizu_nome_para_o_acerto(uuid);
DROP FUNCTION private.brizu_prender_fichas(uuid);
DROP FUNCTION private.brizu_fichas_da_conta(uuid);
DROP TRIGGER zz_lembrar_de_quem_era ON public.professionals;
DROP FUNCTION private.brizu_lembrar_de_quem_era();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.brizu_avisos_de_saida) THEN DROP TABLE private.brizu_avisos_de_saida; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_cancelados_na_saida) THEN DROP TABLE private.brizu_cancelados_na_saida; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_saidas_da_ficha) THEN DROP TABLE private.brizu_saidas_da_ficha; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_nomes_de_quem_saiu) THEN
    DROP TABLE private.brizu_nomes_de_quem_saiu;
  END IF;
  -- o prazo já decidido fica; o que a migração pôs de início ela põe de novo
  IF NOT EXISTS (SELECT 1 FROM private.brizu_guarda_do_nome WHERE ligada OR guardar_por <> '5 years') THEN
    DROP TABLE private.brizu_guarda_do_nome;
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
