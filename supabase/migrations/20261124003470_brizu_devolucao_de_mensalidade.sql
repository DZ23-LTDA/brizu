-- Item 1.210: a plataforma devolve uma mensalidade já paga, inteira ou em parte, com o dinheiro dela.
--
-- Antes: só pelo painel da Stripe, sem motivo registrado, e devolver tudo sempre derrubava o plano.
-- Agora: o pedido é reservado aqui ANTES de falar com a Stripe, e o id da reserva é a chave de repetição de lá: dois toques,
-- duas abas ou uma resposta perdida nunca devolvem duas vezes. Uma devolução aberta por pagamento; a soma nunca passa do pago.
-- Quem grava: só o servidor. A reserva entra pela função; depois, ele só muda o andamento, nunca valor, motivo ou escolha.
-- Dados: quem da plataforma pediu (sai com a conta), o motivo escrito e os códigos da Stripe. Nada do cartão.
-- Rollback: docs/deploy/rollback/20261124003470-desfaz-devolucao-de-mensalidade.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

CREATE TABLE public.brizu_devolucoes_do_plano (
  id uuid PRIMARY KEY,
  shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
  ambiente text NOT NULL CHECK (ambiente IN ('sandbox', 'live')),
  assinatura text NOT NULL,
  fatura text NOT NULL,
  pagamento text NOT NULL,
  meio text,
  periodo_inicio timestamptz NOT NULL,
  periodo_fim timestamptz NOT NULL,
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  motivo text NOT NULL CHECK (length(btrim(motivo)) BETWEEN 3 AND 500),
  escolha text NOT NULL CHECK (escolha IN ('encerrar', 'fim_do_periodo', 'manter')),
  pedida_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  situacao text NOT NULL DEFAULT 'reservada' CHECK (situacao IN ('reservada', 'pendente', 'devolvida', 'falhou')),
  id_na_stripe text UNIQUE,
  erro text,
  plano_em timestamptz,
  plano_erro text,
  aviso text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX brizu_devolucoes_do_plano_uma_aberta ON public.brizu_devolucoes_do_plano (pagamento)
  WHERE situacao IN ('reservada', 'pendente');
CREATE INDEX brizu_devolucoes_do_plano_assinatura ON public.brizu_devolucoes_do_plano (assinatura);
CREATE INDEX brizu_devolucoes_do_plano_shop ON public.brizu_devolucoes_do_plano (shop_id);
CREATE INDEX brizu_devolucoes_do_plano_pedida_por ON public.brizu_devolucoes_do_plano (pedida_por);
COMMENT ON TABLE public.brizu_devolucoes_do_plano IS
  'Devolução de mensalidade pedida pela plataforma: reservada antes da Stripe, com o motivo e o que acontece com o plano. Só o servidor lê e grava.';
ALTER TABLE public.brizu_devolucoes_do_plano ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_devolucoes_do_plano FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.brizu_devolucoes_do_plano TO service_role;
GRANT UPDATE (situacao, id_na_stripe, erro, plano_em, plano_erro, aviso, updated_at)
  ON public.brizu_devolucoes_do_plano TO service_role;

-- true: reservou agora; false: este mesmo pedido já estava reservado (segundo toque)
CREATE FUNCTION public.brizu_reservar_devolucao_do_plano(
  _pedido uuid, _shop_id uuid, _ambiente text, _assinatura text, _fatura text, _pagamento text, _meio text,
  _periodo_inicio timestamptz, _periodo_fim timestamptz, _pago_cents integer, _ja_devolvido_cents integer,
  _valor_cents integer, _motivo text, _escolha text, _por uuid
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_antes public.brizu_devolucoes_do_plano;
  v_por_aqui bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _por AND r.role = 'super_admin') THEN
    RAISE EXCEPTION 'DEVOLUCAO_SEM_PERMISSAO' USING ERRCODE = '42501';
  END IF;
  -- um pedido por vez para o mesmo pagamento: a conta abaixo não pode correr em paralelo
  PERFORM pg_advisory_xact_lock(hashtextextended('devolucao_do_plano:' || _pagamento, 0));

  SELECT * INTO v_antes FROM public.brizu_devolucoes_do_plano d WHERE d.id = _pedido;
  IF FOUND THEN
    IF (v_antes.shop_id, v_antes.fatura, v_antes.pagamento, v_antes.valor_cents, v_antes.motivo, v_antes.escolha, v_antes.pedida_por)
       IS DISTINCT FROM (_shop_id, _fatura, _pagamento, _valor_cents, btrim(_motivo), _escolha, _por) THEN
      RAISE EXCEPTION 'DEVOLUCAO_PEDIDO_DIFERENTE' USING ERRCODE = '22023';
    END IF;
    RETURN false;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.stripe_subscriptions a
                  WHERE a.stripe_subscription_id = _assinatura AND a.shop_id = _shop_id AND a.environment = _ambiente) THEN
    RAISE EXCEPTION 'DEVOLUCAO_DE_OUTRO_ESTABELECIMENTO' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.brizu_devolucoes_do_plano d
              WHERE d.pagamento = _pagamento AND d.situacao IN ('reservada', 'pendente')) THEN
    RAISE EXCEPTION 'DEVOLUCAO_EM_ANDAMENTO' USING ERRCODE = '22023';
  END IF;
  -- a Stripe foi lida antes desta trava: se ela conta menos do que já saiu por aqui, a leitura está velha
  SELECT coalesce(sum(d.valor_cents), 0) INTO v_por_aqui FROM public.brizu_devolucoes_do_plano d
   WHERE d.pagamento = _pagamento AND d.situacao = 'devolvida';
  IF v_por_aqui > _ja_devolvido_cents THEN
    RAISE EXCEPTION 'DEVOLUCAO_SALDO_MUDOU' USING ERRCODE = '22023';
  END IF;
  IF _valor_cents IS NULL OR _valor_cents <= 0 OR _ja_devolvido_cents IS NULL OR _ja_devolvido_cents < 0
     OR _pago_cents IS NULL OR _ja_devolvido_cents::bigint + _valor_cents > _pago_cents THEN
    RAISE EXCEPTION 'DEVOLUCAO_ACIMA_DO_SALDO' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.brizu_devolucoes_do_plano
    (id, shop_id, ambiente, assinatura, fatura, pagamento, meio, periodo_inicio, periodo_fim, valor_cents, motivo, escolha, pedida_por)
  VALUES (_pedido, _shop_id, _ambiente, _assinatura, _fatura, _pagamento, nullif(_meio, ''), _periodo_inicio, _periodo_fim, _valor_cents,
          btrim(_motivo), _escolha, _por);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_reservar_devolucao_do_plano(uuid, uuid, text, text, text, text, text, timestamptz, timestamptz, integer, integer, integer, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_devolucao_do_plano(uuid, uuid, text, text, text, text, text, timestamptz, timestamptz, integer, integer, integer, text, text, uuid)
  TO service_role;

COMMIT;
