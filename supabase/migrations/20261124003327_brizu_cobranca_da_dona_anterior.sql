-- A cobrança de quem deixou de ser a dona termina (R64, troca de dona com assinatura, fatia 1).
--
-- Antes: a assinatura no cartão guarda quem contratou. Depois da troca, a anterior continuava sendo cobrada, a
-- loja não recebia a renovação (o webhook recusa a assinatura de quem não é a dona) e ela não tinha como parar.
--
-- Agora a troca grava, na mesma transação e por qualquer porta que mude shops.owner_id, uma pendência por
-- cobrança em aberto de quem saiu: cada assinatura que ainda cobra e a sessão de checkout aberta. O servidor
-- encerra na Stripe logo depois e, se ela falhar, a rotina repete a cada 10 minutos. A troca nunca espera a
-- Stripe nem fica pela metade.
--
-- O espelho da assinatura (stripe_subscriptions) passa a registrar sempre o que a Stripe diz, mesmo quando o acesso
-- vem de uma concessão da plataforma ou do Pix. Quem impede uma consulta velha de sobrescrever a nova é o banco.
--
-- Trocas antigas não entram sozinhas: o passo 93 do pre-voo-migracoes.sql lista os casos para decidir um a um.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_cobranca_a_encerrar (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- sem chave estrangeira, de propósito: apagar a loja ou a conta não para a cobrança na Stripe
  shop_id uuid NOT NULL,
  -- o nome na hora da troca, para o aviso a quem saiu: o nome de depois já é dado da nova dona
  nome_da_loja text,
  anterior uuid NOT NULL,
  ambiente text NOT NULL CHECK (ambiente IN ('live', 'sandbox')),
  tipo text NOT NULL CHECK (tipo IN ('assinatura', 'sessao')),
  -- o id na Stripe: sub_... ou cs_...
  referencia text NOT NULL UNIQUE CHECK (referencia <> ''),
  situacao text NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'encerrada', 'dispensada')),
  tentativas integer NOT NULL DEFAULT 0,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  reserva uuid,
  -- o servidor pode estar escrevendo na Stripe até aqui: nesse meio-tempo a loja não volta para a anterior
  escrevendo_ate timestamptz,
  ultimo_erro text,
  criada_em timestamptz NOT NULL DEFAULT now(),
  encerrada_em timestamptz
);
COMMENT ON TABLE private.brizu_cobranca_a_encerrar IS
  'Cobranças na Stripe de quem deixou de ser a dona, a encerrar (20261124003327). Só o servidor, pelas rotinas.';
CREATE INDEX brizu_cobranca_a_encerrar_fila ON private.brizu_cobranca_a_encerrar (proxima_em)
  WHERE situacao = 'pendente';
REVOKE ALL ON TABLE private.brizu_cobranca_a_encerrar FROM PUBLIC, anon, authenticated, service_role;

-- Registra (ou reabre) uma cobrança a encerrar.
CREATE FUNCTION private.brizu_registrar_cobranca_a_encerrar(
  _shop_id uuid, _nome_da_loja text, _anterior uuid, _ambiente text, _tipo text, _referencia text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  INSERT INTO private.brizu_cobranca_a_encerrar AS c (shop_id, nome_da_loja, anterior, ambiente, tipo, referencia)
  VALUES (_shop_id, _nome_da_loja, _anterior, _ambiente, _tipo, _referencia)
  ON CONFLICT (referencia) DO UPDATE
    SET shop_id = excluded.shop_id, nome_da_loja = excluded.nome_da_loja, anterior = excluded.anterior, situacao = 'pendente', tentativas = 0,
        proxima_em = now(), reserva = NULL, escrevendo_ate = NULL, ultimo_erro = NULL, criada_em = now(), encerrada_em = NULL;
$$;
REVOKE ALL ON FUNCTION private.brizu_registrar_cobranca_a_encerrar(uuid, text, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_troca_de_dona_na_cobranca()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_escrevendo boolean;
BEGIN
  -- de volta à dona: o que ainda não foi encerrado dela volta a ser cobrança legítima. Com a escrita na Stripe em
  -- andamento, a troca é recusada: aceitar agora encerraria uma assinatura que voltou a valer. O UPDATE relê a linha
  -- travada, então a escrita ou é vista aqui, ou perde o direito em brizu_cobranca_segue_a_encerrar
  WITH volta AS (
    UPDATE private.brizu_cobranca_a_encerrar c
       SET situacao = 'dispensada', reserva = NULL
     WHERE c.shop_id = NEW.id AND c.anterior = NEW.owner_id AND c.situacao = 'pendente'
    RETURNING c.escrevendo_ate)
  SELECT coalesce(bool_or(v.escrevendo_ate > clock_timestamp()), false) INTO v_escrevendo FROM volta v;
  IF v_escrevendo THEN
    RAISE EXCEPTION 'A cobrança anterior desta pessoa está sendo encerrada na Stripe. Tente de novo em um minuto.'
      USING ERRCODE = '55006';
  END IF;

  PERFORM private.brizu_registrar_cobranca_a_encerrar(NEW.id, OLD.name, a.user_id, a.environment, 'assinatura', a.stripe_subscription_id)
     FROM public.stripe_subscriptions a
    WHERE a.shop_id = NEW.id
      AND a.user_id = OLD.owner_id
      AND a.status NOT IN ('canceled', 'incomplete_expired');

  -- o checkout pode estar gravando a sessão neste instante: ou ela já está gravada quando a fila é lida, ou a gravação
  -- espera esta troca, e o servidor, que confere a posse depois de gravar, não entrega o link
  PERFORM 1 FROM public.brizu_checkout_intencoes i WHERE i.shop_id = NEW.id FOR UPDATE;
  -- a sessão pode estar aberta ou recém-paga, ainda sem assinatura no espelho: o servidor confere na Stripe de quem é
  PERFORM private.brizu_registrar_cobranca_a_encerrar(NEW.id, OLD.name, OLD.owner_id, i.ambiente, 'sessao', i.session_id)
     FROM public.brizu_checkout_intencoes i
    WHERE i.shop_id = NEW.id AND i.session_id IS NOT NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_troca_de_dona_na_cobranca() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER shops_51_troca_de_dona_na_cobranca
  AFTER UPDATE OF owner_id ON public.shops
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id AND OLD.owner_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_troca_de_dona_na_cobranca();

-- Entrega ao servidor as pendências vencidas (todas, ou só as de uma loja), já com a próxima tentativa marcada:
-- se o processo morrer no meio, ela volta sozinha. Duas rodadas ao mesmo tempo não pegam a mesma.
CREATE FUNCTION public.brizu_reservar_cobrancas_a_encerrar(_shop_id uuid DEFAULT NULL, _limite integer DEFAULT 20)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, nome_da_loja text, anterior uuid, ambiente text, tipo text, referencia text,
              tentativas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  UPDATE private.brizu_cobranca_a_encerrar c
     SET tentativas = c.tentativas + 1,
         reserva = gen_random_uuid(),
         -- 10 min, 20, 40... até 6 horas
         proxima_em = now() + least(interval '6 hours', interval '10 minutes' * power(2, least(c.tentativas, 6)))
   WHERE c.id IN (
     SELECT p.id FROM private.brizu_cobranca_a_encerrar p
      WHERE p.situacao = 'pendente' AND p.proxima_em <= now() AND (_shop_id IS NULL OR p.shop_id = _shop_id)
      ORDER BY p.proxima_em
      LIMIT least(100, greatest(1, _limite))
      FOR UPDATE SKIP LOCKED)
  RETURNING c.id, c.reserva, c.shop_id, c.nome_da_loja, c.anterior, c.ambiente, c.tipo, c.referencia, c.tentativas;
END;
$$;

-- A cobrança ainda é de quem saiu? Pedida logo antes de cada escrita na Stripe: a loja pode ter voltado para ela. O
-- sim vale por um minuto (o servidor desiste da escrita antes disso), e nesse minuto a loja não volta.
CREATE FUNCTION public.brizu_cobranca_segue_a_encerrar(_id uuid, _reserva uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE private.brizu_cobranca_a_encerrar c
     SET escrevendo_ate = clock_timestamp() + interval '1 minute'
   WHERE c.id = _id AND c.reserva = _reserva AND c.situacao = 'pendente'
     AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = c.shop_id AND s.owner_id = c.anterior);
  RETURN FOUND;
END;
$$;

-- O resultado de uma tentativa. _erro nulo = encerrada; _dispensar = não era cobrança de quem saiu. Só quem
-- reservou por último grava: a pendência reaberta no meio não é fechada por uma tentativa antiga.
-- _assinatura: a sessão já tinha virado assinatura, que entra na fila no lugar dela.
CREATE FUNCTION public.brizu_concluir_cobranca_a_encerrar(
  _id uuid, _reserva uuid, _erro text DEFAULT NULL, _dispensar boolean DEFAULT false, _assinatura text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_c private.brizu_cobranca_a_encerrar%ROWTYPE;
BEGIN
  UPDATE private.brizu_cobranca_a_encerrar c
     SET reserva = NULL,
         escrevendo_ate = NULL,
         ultimo_erro = left(_erro, 200),
         situacao = CASE WHEN _dispensar THEN 'dispensada' WHEN _erro IS NULL THEN 'encerrada' ELSE 'pendente' END,
         encerrada_em = CASE WHEN _erro IS NULL AND NOT _dispensar THEN now() END
   WHERE c.id = _id AND c.reserva = _reserva AND c.situacao = 'pendente'
  RETURNING c.* INTO v_c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF _assinatura IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM private.brizu_cobranca_a_encerrar j WHERE j.referencia = _assinatura) THEN
    PERFORM private.brizu_registrar_cobranca_a_encerrar(v_c.shop_id, v_c.nome_da_loja, v_c.anterior, v_c.ambiente, 'assinatura', _assinatura);
  END IF;
  RETURN true;
END;
$$;

-- A assinatura de quem saiu voltou a cobrar (religada na Stripe) ou nasceu depois da troca (checkout pago no
-- último instante): volta para a fila. Só para quem já teve cobrança registrada nesta loja numa troca e não é a
-- dona de agora; para qualquer outra pessoa devolve false e não grava nada.
CREATE FUNCTION public.brizu_reabrir_cobranca_a_encerrar(
  _shop_id uuid, _anterior uuid, _ambiente text, _assinatura text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_nome text;
BEGIN
  SELECT c.nome_da_loja INTO v_nome FROM private.brizu_cobranca_a_encerrar c
   WHERE c.shop_id = _shop_id AND c.anterior = _anterior
   ORDER BY c.criada_em DESC LIMIT 1;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = _anterior) THEN
    RETURN false;
  END IF;
  -- já na fila: a tentativa em voo perde a reserva, senão a baixa dela fecharia a pendência que acabou de reabrir
  UPDATE private.brizu_cobranca_a_encerrar c SET reserva = NULL, proxima_em = now()
   WHERE c.referencia = _assinatura AND c.situacao = 'pendente';
  IF NOT FOUND THEN
    PERFORM private.brizu_registrar_cobranca_a_encerrar(_shop_id, v_nome, _anterior, _ambiente, 'assinatura', _assinatura);
  END IF;
  RETURN true;
END;
$$;

-- O que a plataforma precisa ver: pendência que já falhou três vezes ou passou de uma hora.
CREATE FUNCTION public.brizu_cobrancas_a_encerrar_presas()
RETURNS TABLE(shop_id uuid, loja text, anterior uuid, ambiente text, tipo text, referencia text, tentativas integer,
              ultimo_erro text, criada_em timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT c.shop_id, s.name, c.anterior, c.ambiente, c.tipo, c.referencia, c.tentativas, c.ultimo_erro, c.criada_em
    FROM private.brizu_cobranca_a_encerrar c
    LEFT JOIN public.shops s ON s.id = c.shop_id
   WHERE c.situacao = 'pendente' AND (c.tentativas >= 3 OR c.criada_em < now() - interval '1 hour')
   ORDER BY c.criada_em;
$$;

-- Duas consultas à Stripe podem terminar fora de ordem: a que começou antes não desfaz a que começou depois. Sem o
-- instante (linha antiga ou app antigo), grava como sempre.
ALTER TABLE public.stripe_subscriptions ADD COLUMN consultado_em timestamptz;
COMMENT ON COLUMN public.stripe_subscriptions.consultado_em IS
  'Início da consulta à Stripe que gerou esta linha; consulta mais velha é ignorada (20261124003327).';
CREATE FUNCTION private.brizu_espelho_da_stripe_em_ordem()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_espelho_da_stripe_em_ordem() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a_espelho_da_stripe_em_ordem BEFORE UPDATE ON public.stripe_subscriptions
  FOR EACH ROW WHEN (NEW.consultado_em < OLD.consultado_em)
  EXECUTE FUNCTION private.brizu_espelho_da_stripe_em_ordem();

DO $permissoes$
DECLARE
  v_rotina text;
BEGIN
  FOREACH v_rotina IN ARRAY ARRAY[
    'public.brizu_reservar_cobrancas_a_encerrar(uuid, integer)',
    'public.brizu_cobranca_segue_a_encerrar(uuid, uuid)',
    'public.brizu_concluir_cobranca_a_encerrar(uuid, uuid, text, boolean, text)',
    'public.brizu_reabrir_cobranca_a_encerrar(uuid, uuid, text, text)',
    'public.brizu_cobrancas_a_encerrar_presas()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_rotina);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_rotina);
  END LOOP;
END $permissoes$;

-- A rotina que repete o que a Stripe recusou, a cada 10 minutos.
CREATE FUNCTION public.brizu_agendar_encerramento_de_cobrancas()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-encerrar-cobrancas', '*/10 * * * *', 'encerrar-cobrancas');
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_encerramento_de_cobrancas() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_encerramento_de_cobrancas() TO service_role;
SELECT public.brizu_agendar_encerramento_de_cobrancas();
COMMIT;

NOTIFY pgrst, 'reload schema';
