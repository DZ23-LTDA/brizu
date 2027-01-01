-- Desfaz 20261124003443: trocar o profissional volta a não olhar valor nem duração. Primeiro o app volta (o novo manda
-- _valor, que a rotina antiga não conhece), depois este arquivo. Valores já escolhidos ficam como estão.
-- Depois de voltar, não rode scripts/cutover/reconciliar-acl-funcoes.sql deste commit: ele cita a assinatura nova.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: o arquivo para
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$_uid, 'equipe', _motivo,$de$, $para$_uid, 'equipe', NULL,$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'HORARIO_OCUPADO') || _leva;
  END;$de$, $para$'HORARIO_OCUPADO');
  END;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$professional_id = _professional_id,
           price = CASE WHEN _usar THEN (_troca ->> 'valor_novo')::numeric ELSE price END,
           preco_a_confirmar = CASE WHEN _usar THEN _troca ->> 'tipo_novo' <> 'fixo' ELSE preco_a_confirmar END
     WHERE id$de$, $para$professional_id = _professional_id
     WHERE id$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'BLOQUEADO') || _leva;
  END IF;
  -- o preço combinado não muda sozinho: a equipe escolhe, e a escolha só vale para o que ela viu na tela
  IF _troca IS NOT NULL THEN
    _usar := coalesce(_valor = 'usar', false);
    IF (_valor IS NULL AND ((_troca ->> 'muda_valor')::boolean OR (_troca ->> 'muda_minutos')::boolean))
       OR (_valor IS NOT NULL
           AND (_visto IS DISTINCT FROM _troca OR (_usar AND NOT (_troca ->> 'muda_valor')::boolean))) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'VALOR_DIFERENTE', 'troca', _troca);
    END IF;
    IF (_troca ->> 'muda_valor')::boolean THEN
      _motivo := CASE WHEN _usar THEN 'valor trocado de ' ELSE 'valor mantido em ' END
        || private.brizu_preco_por_extenso(_apt.price, _apt.preco_a_confirmar)
        || CASE WHEN _usar THEN ' para ' ELSE '; o do novo profissional seria ' END
        || private.brizu_preco_por_extenso((_troca ->> 'valor_novo')::numeric, _troca ->> 'tipo_novo' <> 'fixo');
    END IF;
  END IF;
$de$, $para$'BLOQUEADO');
  END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'ate', _hold_ate) || _leva;$de$, $para$'ate', _hold_ate);$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'HORARIO_OCUPADO') || _leva;
  END IF;$de$, $para$'HORARIO_OCUPADO');
  END IF;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'PROFISSIONAL_NAO_ATENDE');
  END IF;
  IF _professional_id IS DISTINCT FROM _apt.professional_id THEN
    _troca := private.brizu_valor_na_troca(_appointment_id, _professional_id, _apt.service_id);
    IF (_troca ->> 'muda_minutos')::boolean THEN
      _ends := _starts_at + make_interval(mins => (_troca ->> 'minutos_novo')::integer);
      _leva := jsonb_build_object('minutos', _troca -> 'minutos_novo');
    END IF;
  END IF;
$de$, $para$'PROFISSIONAL_NAO_ATENDE');
  END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$  -- a duração é a do atendimento (não vem da tela), salvo troca de profissional com outra duração no cadastro
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  -- a tela mostrava outro profissional ou outro horário: alguém mudou no meio, ou é a repetição de um pedido que já valeu.
  -- Se já está como foi pedido, segue e responde que está feito; senão, não desfaz o trabalho de outra pessoa
  IF (_apt.professional_id, _apt.starts_at) IS DISTINCT FROM (_professional_id, _starts_at)
     AND ((_profissional_visto IS NOT NULL AND _apt.professional_id IS DISTINCT FROM _profissional_visto)
          OR (_inicio_visto IS NOT NULL AND _apt.starts_at IS DISTINCT FROM _inicio_visto)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OUTRA_PESSOA_MUDOU');
  END IF;
  -- veio com escolha, mas o atendimento já é desse profissional: outra pessoa trocou no meio (no mesmo horário ou em outro).
  -- Só segue se ela gravou o mesmo valor; senão, quem confirmou ficaria achando que valeu a escolha dela
  IF _professional_id = _apt.professional_id
     AND _valor IS NOT NULL
     AND jsonb_build_array(_apt.price, _apt.preco_a_confirmar) IS DISTINCT FROM
         (CASE _valor WHEN 'usar' THEN jsonb_build_array(_visto -> 'valor_novo', _visto ->> 'tipo_novo' <> 'fixo')
                      ELSE jsonb_build_array(_visto -> 'valor_atual', _visto -> 'atual_a_confirmar') END) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_TROCADO');
  END IF;
$de$, $para$  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$a.professional_id, a.service_id, a.price, a.preco_a_confirmar
    INTO _apt$de$, $para$a.professional_id, a.service_id
    INTO _apt$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$_starts_at IS NULL
     OR _valor NOT IN ('manter', 'usar') THEN
$de$, $para$_starts_at IS NULL THEN
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$  _hold_ate timestamptz;
  _troca jsonb;
  _usar boolean := false;
  _motivo text;
  -- só quando a duração muda: a tela explica por que o horário não coube
  _leva jsonb := '{}'::jsonb;
$de$, $para$  _hold_ate timestamptz;
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', '_confirmar_expediente boolean DEFAULT false, _valor text DEFAULT NULL::text, _visto jsonb DEFAULT NULL::jsonb, _profissional_visto uuid DEFAULT NULL::uuid, _inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone)', '_confirmar_expediente boolean DEFAULT false)');
DROP FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone);
REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) IS
  'Mover atendimento (arrastar na Agenda e Trocar profissional): operadores da loja; só em aberto; mesma duração; ao trocar o profissional, o destino precisa atender o serviço (professional_services); choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela); histórico.';

SELECT pg_temp.trocar('private.brizu_preco_a_confirmar()', $de$  IF NOT OLD.preco_a_confirmar THEN
    RETURN NEW;
  END IF;
  -- troca de profissional ou de serviço: o valor e a marca mudam juntos, pela escolha da equipe
  IF NEW.status = OLD.status
     AND (NEW.professional_id, NEW.service_id) IS DISTINCT FROM (OLD.professional_id, OLD.service_id) THEN
    RETURN NEW;
  END IF;
$de$, $para$  IF NOT OLD.preco_a_confirmar THEN
    RETURN NEW;
  END IF;
$para$);

DROP FUNCTION private.brizu_valor_na_troca(uuid, uuid, uuid);
DROP FUNCTION private.brizu_preco_por_extenso(numeric, boolean);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
