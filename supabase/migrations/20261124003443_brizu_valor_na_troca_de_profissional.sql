-- Trocar o profissional não muda sozinho o preço combinado com o cliente.
--
-- Com preço e duração por profissional (20261124003200), brizu_mover_atendimento (def. vigente: 20261124003389) trocava a
-- pessoa sem olhar nenhum dos dois: o preço antigo ficava sem ninguém saber, e o atendimento mais longo invadia o seguinte.
--
-- Agora, quando a troca muda o valor ou a duração do cadastro:
--   - a rotina não grava e responde VALOR_DIFERENTE com os dois valores, os minutos e o que já foi pago online;
--   - a equipe escolhe _valor 'manter' (o combinado) ou 'usar' (o do novo profissional). A escolha só vale para o que ela viu
--     (_visto): se um preço, a duração ou o pago mudou no meio, pergunta de novo. Se outra pessoa já fez a mesma troca com
--     outro valor, responde JA_TROCADO;
--   - a duração é a do novo profissional, e o choque de horário é conferido com ela;
--   - "usar" num serviço a partir de ou a combinar volta a deixar o valor por confirmar;
--   - o histórico diz quem escolheu, o valor de antes e o outro.
-- Atendimento com pacote, resgate, comanda ou pagamento em andamento mantém o preço: ali mudar valor é outro caminho.
-- Nada é devolvido: a tela só avisa quando o pago passa do novo valor.
--
-- A conta fica em private.brizu_valor_na_troca, que recebe também o serviço: serve à troca só de serviço.
-- A Sofia e a grade da Semana nunca trocam o profissional. O app antigo segue funcionando: sem _valor, a troca que muda
-- valor é recusada, e as outras passam como antes.
--
-- Desfazer: docs/deploy/rollback/20261124003443-desfaz-valor-na-troca-de-profissional.sql
-- Prova: tests/sql/trocar-profissional.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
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

-- 1) o que muda ao trocar o profissional ou o serviço
CREATE FUNCTION private.brizu_valor_na_troca(_appointment_id uuid, _professional_id uuid, _service_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  WITH cadastro AS (
    SELECT a.id, a.price, a.preco_a_confirmar, a.payment_hold_until,
           round(extract(epoch FROM a.ends_at - a.starts_at) / 60)::integer AS minutos,
           s0.preco_tipo AS tipo0, s1.preco_tipo AS tipo1,
           CASE WHEN s0.preco_tipo = 'a_combinar' THEN 0 ELSE coalesce(p0.price, s0.price) END AS preco0,
           CASE WHEN s1.preco_tipo = 'a_combinar' THEN 0 ELSE coalesce(p1.price, s1.price) END AS preco1,
           coalesce(p0.duration_minutes, s0.duration_minutes) AS dura0,
           coalesce(p1.duration_minutes, s1.duration_minutes) AS dura1
      FROM public.appointments AS a
      JOIN public.services AS s0 ON s0.id = a.service_id AND s0.shop_id = a.shop_id
      JOIN public.services AS s1 ON s1.id = _service_id AND s1.shop_id = a.shop_id
      LEFT JOIN public.professional_services AS p0
        ON p0.service_id = s0.id AND p0.professional_id = a.professional_id AND p0.shop_id = a.shop_id
      LEFT JOIN public.professional_services AS p1
        ON p1.service_id = s1.id AND p1.professional_id = _professional_id AND p1.shop_id = a.shop_id
     WHERE a.id = _appointment_id
  ), conta AS (
    SELECT c.*,
           -- compara cadastro com cadastro: um desconto combinado não vira pergunta quando os dois cobram igual
           (c.tipo1, c.preco1) IS DISTINCT FROM (c.tipo0, c.preco0)
             AND (c.preco1, c.tipo1 <> 'fixo') IS DISTINCT FROM (c.price, c.preco_a_confirmar)
             AND c.payment_hold_until IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history AS h WHERE h.appointment_id = c.id AND h.evento = 'pacote')
             AND NOT EXISTS (SELECT 1 FROM public.loyalty_redemptions AS r WHERE r.appointment_id = c.id)
             AND NOT EXISTS (SELECT 1 FROM public.comandas AS k WHERE k.appointment_id = c.id AND k.status <> 'canceled')
             AS muda_valor,
           -- a duração esticada à mão continua, se o cadastro dos dois é o mesmo
           CASE WHEN c.dura1 > 0 AND c.dura1 IS DISTINCT FROM c.dura0 THEN c.dura1 ELSE c.minutos END AS minutos_novo
      FROM cadastro AS c
  )
  SELECT jsonb_build_object(
           'valor_atual', t.price, 'atual_a_confirmar', t.preco_a_confirmar,
           'valor_novo', t.preco1, 'tipo_novo', t.tipo1, 'muda_valor', t.muda_valor,
           'minutos_atual', t.minutos, 'minutos_novo', t.minutos_novo, 'muda_minutos', t.minutos_novo <> t.minutos,
           'pago', private.brizu_pago_online_do_atendimento(t.id) / 100.0)
    FROM conta AS t;
$$;
COMMENT ON FUNCTION private.brizu_valor_na_troca(uuid, uuid, uuid) IS
  'O que muda no valor e na duração do atendimento com outro profissional ou outro serviço, e quanto já foi pago online. muda_valor é falso com pacote, resgate, comanda ou pagamento em andamento. Não confere permissão: quem chama confere.';
REVOKE ALL ON FUNCTION private.brizu_valor_na_troca(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o valor como a equipe o lê no histórico
CREATE FUNCTION private.brizu_preco_por_extenso(_preco numeric, _a_confirmar boolean) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE WHEN _a_confirmar AND _preco = 0 THEN 'a combinar'
              ELSE CASE WHEN _a_confirmar THEN 'a partir de ' ELSE '' END
                   || 'R$ ' || replace(to_char(_preco, 'FM999999990.00'), '.', ',') END;
$$;
REVOKE ALL ON FUNCTION private.brizu_preco_por_extenso(numeric, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 2) o gatilho deixa a troca definir valor e marca juntos
SELECT pg_temp.trocar('private.brizu_preco_a_confirmar()', $de$  IF NOT OLD.preco_a_confirmar THEN
    RETURN NEW;
  END IF;
$de$, $para$  IF NOT OLD.preco_a_confirmar THEN
    RETURN NEW;
  END IF;
  -- troca de profissional ou de serviço: o valor e a marca mudam juntos, pela escolha da equipe
  IF NEW.status = OLD.status
     AND (NEW.professional_id, NEW.service_id) IS DISTINCT FROM (OLD.professional_id, OLD.service_id) THEN
    RETURN NEW;
  END IF;
$para$);

-- 3) mover, com a pergunta. Só os trechos dela: o resto da rotina fica como estiver. Duas assinaturas deixariam a chamada do
--    app ambígua: a antiga sai
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean)', '_confirmar_expediente boolean DEFAULT false)', '_confirmar_expediente boolean DEFAULT false, _valor text DEFAULT NULL::text, _visto jsonb DEFAULT NULL::jsonb, _profissional_visto uuid DEFAULT NULL::uuid, _inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone)');
DROP FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$  _hold_ate timestamptz;
$de$, $para$  _hold_ate timestamptz;
  _troca jsonb;
  _usar boolean := false;
  _motivo text;
  -- só quando a duração muda: a tela explica por que o horário não coube
  _leva jsonb := '{}'::jsonb;
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$_starts_at IS NULL THEN
$de$, $para$_starts_at IS NULL
     OR _valor NOT IN ('manter', 'usar') THEN
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$a.professional_id, a.service_id
    INTO _apt$de$, $para$a.professional_id, a.service_id, a.price, a.preco_a_confirmar
    INTO _apt$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
$de$, $para$  -- a duração é a do atendimento (não vem da tela), salvo troca de profissional com outra duração no cadastro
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
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'PROFISSIONAL_NAO_ATENDE');
  END IF;
$de$, $para$'PROFISSIONAL_NAO_ATENDE');
  END IF;
  IF _professional_id IS DISTINCT FROM _apt.professional_id THEN
    _troca := private.brizu_valor_na_troca(_appointment_id, _professional_id, _apt.service_id);
    IF (_troca ->> 'muda_minutos')::boolean THEN
      _ends := _starts_at + make_interval(mins => (_troca ->> 'minutos_novo')::integer);
      _leva := jsonb_build_object('minutos', _troca -> 'minutos_novo');
    END IF;
  END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'HORARIO_OCUPADO');
  END IF;$de$, $para$'HORARIO_OCUPADO') || _leva;
  END IF;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'ate', _hold_ate);$de$, $para$'ate', _hold_ate) || _leva;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'BLOQUEADO');
  END IF;
$de$, $para$'BLOQUEADO') || _leva;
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
$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$professional_id = _professional_id
     WHERE id$de$, $para$professional_id = _professional_id,
           price = CASE WHEN _usar THEN (_troca ->> 'valor_novo')::numeric ELSE price END,
           preco_a_confirmar = CASE WHEN _usar THEN _troca ->> 'tipo_novo' <> 'fixo' ELSE preco_a_confirmar END
     WHERE id$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$'HORARIO_OCUPADO');
  END;$de$, $para$'HORARIO_OCUPADO') || _leva;
  END;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid, uuid, timestamp with time zone, boolean, boolean, text, jsonb, uuid, timestamp with time zone)', $de$_uid, 'equipe', NULL,$de$, $para$_uid, 'equipe', _motivo,$para$);
REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean, text, jsonb, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean, text, jsonb, uuid, timestamptz) TO authenticated;
COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean, text, jsonb, uuid, timestamptz) IS
  'Mover atendimento (arrastar na Agenda e Trocar profissional): operadores da loja; só em aberto; mesma duração; ao trocar o profissional, o destino precisa atender o serviço (professional_services) e, se o valor ou a duração do cadastro muda, responde VALOR_DIFERENTE até a equipe escolher (_valor manter ou usar, com _visto, o que a tela mostrou); com _profissional_visto e _inicio_visto, recusa com OUTRA_PESSOA_MUDOU quando outra pessoa mudou no meio; choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela); histórico.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
