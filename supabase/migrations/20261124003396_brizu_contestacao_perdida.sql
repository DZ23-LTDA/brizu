-- Contestação perdida é do estabelecimento (3310, fatia C). Decisão da dona, 26/12.
--
-- Antes: perdida a contestação, a Stripe debitava a plataforma e o repasse continuava com o estabelecimento. E o repasse de
-- uma devolução que falhou ficava com a plataforma, sem caminho de volta.
--
-- Agora:
--   - um movimento de repasse por contestação e sentido: 'tirar' (perdida) e 'devolver' (a perdida que virou ganha, ou a
--     devolução que saiu e falhou). O banco reserva ANTES de o servidor chamar a Stripe, e o livro só muda na confirmação;
--   - só se tira de venda feita depois de o estabelecimento aceitar os termos com a cláusula. O banco grava na venda, quando ela
--     é paga, a versão que valia. A regra nasce DESLIGADA. Refazer o repasse de devolução que falhou tem chave própria,
--     também desligada: onde o valor fica foi lido na documentação, não provado (roteiro 1.126);
--   - o livro: despesa "Contestação perdida" no dia, sem mexer na venda. Se depois vira ganha, receita no dia em que voltou;
--   - a conversa do WhatsApp do atendimento fica guardada enquanto a contestação está aberta, e é solta quando encerra;
--   - uma função só diz se o estabelecimento tem contestação aberta ou valor a acertar, para o encerramento dele esperar;
--   - "baixar meus dados" ganha a seção das contestações.
--
-- Ordem das travas: atendimento, pagamento, movimento, receita.
-- Precisa da 20261124003311 e da 20261124003367 (segurar_ate).
-- Desfazer: docs/deploy/rollback/20261124003396-desfaz-contestacao-perdida.sql. Com algo registrado, ele NÃO
-- apaga private.brizu_repasses nem customer_payments.termos_versao: reaplicar poderia mover o mesmo valor duas vezes.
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

-- 1) a regra e a versão dos termos na venda
CREATE TABLE private.brizu_regra_da_contestacao (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  ligada boolean NOT NULL DEFAULT false,
  versao_dos_termos integer,
  ligada_em timestamptz,
  refazer_ligado boolean NOT NULL DEFAULT false,
  CONSTRAINT brizu_regra_da_contestacao_ligada_com_termos
    CHECK (NOT ligada OR (versao_dos_termos IS NOT NULL AND ligada_em IS NOT NULL))
);
COMMENT ON TABLE private.brizu_regra_da_contestacao IS
  'Uma linha. ligada: contestação perdida sai do estabelecimento, só em venda com a versão dos termos igual ou maior e perdida depois de ligada_em. refazer_ligado: o repasse de uma devolução que falhou volta sozinho. Muda só pelo roteiro de deploy (1.126), com a aprovação da dona.';
ALTER TABLE private.brizu_regra_da_contestacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_regra_da_contestacao FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_regra_da_contestacao DEFAULT VALUES;

CREATE FUNCTION private.brizu_termos_aceitos(_shop_id uuid, _quando timestamptz) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- o aceite dos termos com versão ainda não existe: ninguém aceitou nada, e nenhum repasse é revertido
  SELECT NULL::integer
$$;
COMMENT ON FUNCTION private.brizu_termos_aceitos(uuid, timestamptz) IS
  'A versão dos termos que o estabelecimento tinha aceitado naquele instante. NULL: nenhuma. A frente do aceite dos termos substitui o corpo; a assinatura é o contrato com a contestação.';
REVOKE ALL ON FUNCTION private.brizu_termos_aceitos(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.customer_payments ADD COLUMN IF NOT EXISTS termos_versao integer;
COMMENT ON COLUMN public.customer_payments.termos_versao IS
  'A versão dos termos aceita pelo estabelecimento quando a venda foi paga. NULL: nenhuma. Gravada pelo banco uma vez e nunca deduzida depois.';

CREATE FUNCTION private.brizu_termos_na_venda() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.termos_versao := OLD.termos_versao;
    -- o pagamento que volta a PAID (contestação ganha, devolução que falhou) é a mesma venda
    IF NEW.status <> 'PAID' OR OLD.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') THEN
      RETURN NEW;
    END IF;
  END IF;
  NEW.termos_versao := CASE WHEN NEW.status = 'PAID' AND NEW.provider = 'STRIPE'
    THEN private.brizu_termos_aceitos(NEW.shop_id, coalesce(NEW.paid_at, statement_timestamp())) END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_termos_na_venda() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER brizu_termos_na_venda
  BEFORE INSERT OR UPDATE OF status, termos_versao ON public.customer_payments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_termos_na_venda();

CREATE FUNCTION private.brizu_contestacao_sai_do_repasse(_payment_id uuid, _perdida_em timestamptz) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.customer_payments AS p, private.brizu_regra_da_contestacao AS g
                  WHERE p.id = _payment_id AND g.ligada AND p.termos_versao >= g.versao_dos_termos
                    AND _perdida_em >= g.ligada_em)
$$;
COMMENT ON FUNCTION private.brizu_contestacao_sai_do_repasse(uuid, timestamptz) IS
  'Se a contestação deste pagamento, perdida naquele instante, sai do repasse do estabelecimento. Falso: o prejuízo é do Brizu.';
REVOKE ALL ON FUNCTION private.brizu_contestacao_sai_do_repasse(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- 2) os movimentos do repasse. Sem chave para a contestação: a linha sobrevive se as outras fatias forem desfeitas
CREATE TABLE IF NOT EXISTS private.brizu_repasses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  payment_id uuid NOT NULL REFERENCES public.customer_payments (id),
  tipo text NOT NULL CHECK (tipo IN ('tirar', 'devolver')),
  stripe_dispute_id text,
  refund_id uuid REFERENCES public.customer_payment_refunds (id),
  bruto_cents integer NOT NULL CHECK (bruto_cents > 0),
  taxa_cents integer CHECK (taxa_cents BETWEEN 0 AND bruto_cents),
  situacao text NOT NULL DEFAULT 'reservado' CHECK (situacao IN ('reservado', 'enviado', 'feito', 'cancelado')),
  motivo text,
  stripe_id text UNIQUE,
  recusas integer NOT NULL DEFAULT 0,
  tentar_em timestamptz NOT NULL DEFAULT now(),
  enviado_em timestamptz,
  feito_em timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brizu_repasses_uma_origem CHECK (num_nonnulls(stripe_dispute_id, refund_id) = 1 AND (tipo = 'devolver' OR refund_id IS NULL)),
  CONSTRAINT brizu_repasses_feito_com_prova CHECK ((situacao = 'feito') = (feito_em IS NOT NULL) AND (situacao <> 'feito' OR stripe_id IS NOT NULL)),
  CONSTRAINT brizu_repasses_um_por_contestacao UNIQUE (stripe_dispute_id, tipo),
  CONSTRAINT brizu_repasses_um_por_estorno UNIQUE (refund_id)
);
CREATE INDEX IF NOT EXISTS brizu_repasses_payment_idx ON private.brizu_repasses (payment_id);
CREATE INDEX IF NOT EXISTS brizu_repasses_shop_idx ON private.brizu_repasses (shop_id);
CREATE INDEX IF NOT EXISTS brizu_repasses_a_fazer_idx ON private.brizu_repasses (tentar_em) WHERE situacao IN ('reservado', 'enviado');
COMMENT ON TABLE private.brizu_repasses IS
  'O que o Brizu tirou do repasse por contestação perdida e o que devolveu. Uma linha por contestação e sentido, ou por devolução que falhou. Escrita só pelas funções brizu_repasse*. Sem dado do cliente. Nunca apagar: é o que impede mover o mesmo valor duas vezes.';
COMMENT ON COLUMN private.brizu_repasses.bruto_cents IS
  'O valor da venda que se move. Do estabelecimento sai ou volta o bruto menos taxa_cents, que é a taxa do Brizu devolvida a ele junto.';
ALTER TABLE private.brizu_repasses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_repasses FROM PUBLIC, anon, authenticated, service_role;

-- reaplicada depois de desfeita: a coluna da 20261124003311 pode ter sido recriada vazia, e o repasse já voltou
UPDATE public.customer_payment_refunds AS r SET repasse_refeito_em = m.feito_em
  FROM private.brizu_repasses AS m
 WHERE m.refund_id = r.id AND m.situacao = 'feito' AND r.repasse_refeito_em IS NULL;

-- o saldo negativo da conta de recebimentos, como a Stripe o mostrou na última leitura
CREATE TABLE private.brizu_saldo_do_estabelecimento (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  negativo_cents integer NOT NULL DEFAULT 0 CHECK (negativo_cents >= 0),
  lido_em timestamptz,
  falhou_em timestamptz,
  ler_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_saldo_do_estabelecimento IS
  'Quanto a conta de recebimentos do estabelecimento está negativa, lida na Stripe depois de um repasse tirado. As próximas vendas online abatem lá: o Brizu não cobra de novo.';
ALTER TABLE private.brizu_saldo_do_estabelecimento ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_saldo_do_estabelecimento FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.customer_payment_disputes
  ADD COLUMN tarifa_cents integer CHECK (tarifa_cents >= 0),
  ADD COLUMN provas_enviadas_em timestamptz,
  ADD COLUMN sem_ficha_em timestamptz;
COMMENT ON COLUMN public.customer_payment_disputes.sem_ficha_em IS
  'Quando a plataforma foi avisada de que não há ficha ligada, e nenhuma conversa pôde ser guardada.';
COMMENT ON COLUMN public.customer_payment_disputes.tarifa_cents IS 'A tarifa da contestação cobrada do Brizu pela Stripe.';
COMMENT ON COLUMN public.customer_payment_disputes.provas_enviadas_em IS
  'Quando a leitura da Stripe mostrou pela primeira vez que o Brizu enviou provas. O conteúdo não é guardado aqui.';

CREATE FUNCTION public.brizu_anotar_contestacao(_stripe_dispute_id text, _tarifa_cents integer, _provas_enviadas boolean) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  UPDATE public.customer_payment_disputes AS d
     SET tarifa_cents = coalesce(_tarifa_cents, d.tarifa_cents),
         provas_enviadas_em = CASE WHEN _provas_enviadas THEN coalesce(d.provas_enviadas_em, statement_timestamp()) ELSE d.provas_enviadas_em END
   WHERE d.stripe_dispute_id = _stripe_dispute_id
     AND ((_tarifa_cents IS NOT NULL AND _tarifa_cents IS DISTINCT FROM d.tarifa_cents) OR (_provas_enviadas AND d.provas_enviadas_em IS NULL))
$$;
COMMENT ON FUNCTION public.brizu_anotar_contestacao(text, integer, boolean) IS
  'Anota a tarifa cobrada do Brizu e se as provas já foram enviadas. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_anotar_contestacao(text, integer, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_anotar_contestacao(text, integer, boolean) TO service_role;

-- 3) as contas do estabelecimento
CREATE FUNCTION private.brizu_saiu_por_contestacao(_payment_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(CASE m.tipo WHEN 'tirar' THEN m.bruto_cents ELSE -m.bruto_cents END), 0)::integer
    FROM private.brizu_repasses AS m
   WHERE m.payment_id = _payment_id AND m.stripe_dispute_id IS NOT NULL AND m.situacao = 'feito'
$$;
COMMENT ON FUNCTION private.brizu_saiu_por_contestacao(uuid) IS
  'Centavos do pagamento que saíram do estabelecimento por contestação perdida e não voltaram.';
REVOKE ALL ON FUNCTION private.brizu_saiu_por_contestacao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- comanda, conclusão, retido e livro leem daqui: o valor contestado que saiu deixa de valer em todos
SELECT pg_temp.trocar('private.brizu_diferenca_do_repasse(uuid)',
  '- private.brizu_repasse_a_refazer(_payment_id))::integer',
  '- private.brizu_repasse_a_refazer(_payment_id) - private.brizu_saiu_por_contestacao(_payment_id))::integer');

CREATE FUNCTION private.brizu_devolvido_no_livro(_receita_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(f.amount_cents), 0)::integer FROM public.finance_entries AS f
   WHERE f.devolve_receita_id = _receita_id AND (f.external_ref LIKE 'estorno:%' OR f.external_ref LIKE 'contestacao:%')
$$;
COMMENT ON FUNCTION private.brizu_devolvido_no_livro(uuid) IS
  'Centavos do pago online desta receita que já saíram no livro, por estorno ou por contestação perdida. A devolução de balcão é outra conta.';
REVOKE ALL ON FUNCTION private.brizu_devolvido_no_livro(uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('private.brizu_mantido_no_livro(uuid)',
$de$   WHERE p.appointment_id = _appointment_id AND f.appointment_id IS NULL
$de$,
$para$   WHERE p.appointment_id = _appointment_id AND f.appointment_id IS NULL
  UNION ALL
  -- o repasse tirado por uma contestação que depois foi ganha
  SELECT f.id, f.amount_cents
    FROM public.customer_payments AS p
    JOIN private.brizu_repasses AS m ON m.payment_id = p.id
    JOIN public.finance_entries AS f ON f.shop_id = p.shop_id AND f.external_ref = 'contestacao_revertida:' || m.id
   WHERE p.appointment_id = _appointment_id
$para$);
SELECT pg_temp.trocar('private.brizu_acertar_devolucoes(uuid, uuid)',
$de$  SELECT coalesce(sum(f.amount_cents), 0) INTO v_lancado
    FROM public.finance_entries AS f
   WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
$de$,
$para$  v_lancado := private.brizu_devolvido_no_livro(l.id);
$para$);
SELECT pg_temp.trocar('private.brizu_reter_pago_online(uuid)',
$de$  SELECT coalesce(sum(f.amount_cents), 0) INTO v_devolvido
    FROM public.finance_entries AS f WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
$de$,
$para$  -- o que voltou já tem linha própria: sem descontar, entraria no retido outra vez
  v_devolvido := private.brizu_devolvido_no_livro(l.id)
    - (SELECT coalesce(sum(m.valor_cents), 0) FROM private.brizu_mantido_no_livro(_appointment_id) AS m);
$para$);
SELECT pg_temp.trocar('private.brizu_online_fora_do_livro(uuid)',
$de$(SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries AS d
                    WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')$de$,
$para$private.brizu_devolvido_no_livro(f.id)$para$);
SELECT pg_temp.trocar('public.brizu_cobranca_pendencias(integer)',
$de$f.amount_cents - (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries d
                                            WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')$de$,
$para$f.amount_cents - private.brizu_devolvido_no_livro(f.id)
                      + (SELECT coalesce(sum(m.valor_cents), 0) FROM private.brizu_mantido_no_livro(a.id) AS m)$para$);
-- a contestação perdida não é devolução que o estabelecimento fez
SELECT pg_temp.trocar('public.brizu_sofia_devolvido(uuid, timestamp with time zone)',
  'AND f.devolve_receita_id IS NOT NULL',
  'AND f.devolve_receita_id IS NOT NULL AND f.external_ref NOT LIKE ''contestacao:%''');

-- o aviso da devolução que falhou só mostra o que ainda está com o estabelecimento
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
  'least(r.amount_cents, p.amount_cents - p.refunded_cents)',
  'least(r.amount_cents, p.amount_cents - p.refunded_cents - private.brizu_saiu_por_contestacao(p.id))');
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
  'AND p.amount_cents > p.refunded_cents',
  'AND p.amount_cents - p.refunded_cents > private.brizu_saiu_por_contestacao(p.id)');

-- ganha depois de perdida: até o repasse voltar, um estorno novo tiraria o que não está com o estabelecimento
CREATE FUNCTION private.brizu_repasse_em_movimento(_payment_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT private.brizu_repasse_a_refazer(_payment_id) > 0 OR private.brizu_saiu_por_contestacao(_payment_id) > 0
      OR EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.payment_id = _payment_id AND m.situacao = 'enviado')
$$;
REVOKE ALL ON FUNCTION private.brizu_repasse_em_movimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean)',
  'IF private.brizu_repasse_a_refazer(_payment_id) > 0 THEN',
  'IF private.brizu_repasse_em_movimento(_payment_id) THEN');

-- 4) o livro do movimento confirmado. Quem chama já segura atendimento, pagamento e movimento
CREATE FUNCTION private.brizu_lancar_contestacao(_appointment_id uuid, _repasse_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  m private.brizu_repasses%ROWTYPE;
  l public.finance_entries%ROWTYPE;
  o record;
  v_valor integer;
  v_volta integer;
  v_cabe integer;
BEGIN
  SELECT x.* INTO m FROM private.brizu_repasses AS x WHERE x.id = _repasse_id;
  SELECT f.* INTO l FROM public.finance_entries AS f
   WHERE f.appointment_id = _appointment_id AND f.kind = 'income' FOR UPDATE;

  IF m.tipo = 'tirar' THEN
    IF l.id IS NULL THEN
      RETURN; -- ainda era sinal: nunca virou receita
    END IF;
    -- a mesma conta de brizu_acertar_devolucoes: só sai a parte online que era receita
    SELECT greatest(l.pago_online_cents + coalesce(sum(x.valor_cents), 0) - private.brizu_online_com_a_loja(_appointment_id), 0)
           - private.brizu_devolvido_no_livro(l.id)
      INTO v_valor FROM private.brizu_mantido_no_livro(_appointment_id) AS x;
    IF v_valor > 0 THEN
      INSERT INTO public.finance_entries
        (shop_id, category_id, kind, amount_cents, payment_method, description, entry_date, external_ref, devolve_receita_id)
      VALUES
        (l.shop_id, private.brizu_categoria_do_livro(l.shop_id, 'Contestações', 'expense', '#ef4444'), 'expense', v_valor, 'online',
         'Contestação perdida', private.brizu_dia_da_loja(l.shop_id, statement_timestamp()), 'contestacao:' || m.id, l.id);
    END IF;
    RETURN;
  END IF;

  SELECT * INTO o FROM private.brizu_online_fora_do_livro(_appointment_id);
  v_valor := coalesce(least(m.bruto_cents, o.fora_cents), 0);
  -- primeiro cobre a despesa desta contestação; do resto, o que cabe no preço já lançado só muda de forma de pagamento
  SELECT least(v_valor, coalesce(sum(f.amount_cents), 0)) INTO v_volta
    FROM private.brizu_repasses AS t JOIN public.finance_entries AS f ON f.shop_id = t.shop_id AND f.external_ref = 'contestacao:' || t.id
   WHERE t.stripe_dispute_id = m.stripe_dispute_id AND t.tipo = 'tirar';
  v_cabe := least(v_valor - v_volta, o.cabe_cents);
  IF v_cabe > 0 THEN
    UPDATE public.finance_entries AS f
       SET pago_online_cents = f.pago_online_cents + v_cabe,
           payment_method = CASE WHEN f.pago_online_cents + v_cabe = f.amount_cents THEN 'online' ELSE f.payment_method END
     WHERE f.id = o.receita_id;
  END IF;
  IF v_valor > v_cabe THEN
    INSERT INTO public.finance_entries
      (shop_id, category_id, kind, amount_cents, pago_online_cents, payment_method, description, entry_date, external_ref)
    VALUES
      (m.shop_id, private.brizu_categoria_do_livro(m.shop_id, 'Contestações', 'income', '#22c55e'), 'income', v_valor - v_cabe,
       v_valor - v_cabe, 'online', 'Contestação ganha: o valor voltou',
       private.brizu_dia_da_loja(m.shop_id, statement_timestamp()), 'contestacao_revertida:' || m.id);
  END IF;
  -- cancelado ou em falta sem receita: o que voltou é valor retido
  PERFORM private.brizu_reter_pago_online(_appointment_id);
END;
$$;
COMMENT ON FUNCTION private.brizu_lancar_contestacao(uuid, uuid) IS
  'Lança no livro o repasse que saiu por contestação perdida, ou o que voltou. A venda original nunca muda de valor.';
REVOKE ALL ON FUNCTION private.brizu_lancar_contestacao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 5) a fila da varredura. Primeiro reserva o que o estado pede; depois entrega o que está na hora
CREATE FUNCTION public.brizu_repasses_a_fazer(_limite integer)
    RETURNS TABLE (repasse_id uuid, tipo text, bruto_cents integer, recusas integer, payment_intent text, destino text,
                   taxa_cents integer, contestacao text, estorno text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
#variable_conflict use_column
DECLARE
  x record;
  p public.customer_payments%ROWTYPE;
  v_valor integer;
BEGIN
  FOR x IN
    SELECT d.payment_id, 'tirar' AS tipo, d.stripe_dispute_id AS contestacao, NULL::uuid AS estorno, d.amount_cents AS valor, true AS com_taxa
      FROM public.customer_payment_disputes AS d
     WHERE d.situacao = 'perdida' AND private.brizu_contestacao_sai_do_repasse(d.payment_id, d.encerrada_em)
       AND NOT EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.stripe_dispute_id = d.stripe_dispute_id AND m.tipo = 'tirar'
                          AND (m.situacao <> 'cancelado' OR m.motivo = 'nada_a_reverter'))
    UNION ALL
    SELECT d.payment_id, 'devolver', d.stripe_dispute_id, NULL, t.bruto_cents, true
      FROM public.customer_payment_disputes AS d
      JOIN private.brizu_repasses AS t ON t.stripe_dispute_id = d.stripe_dispute_id AND t.tipo = 'tirar' AND t.situacao = 'feito'
     WHERE d.situacao = 'ganha'
       AND NOT EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.stripe_dispute_id = d.stripe_dispute_id AND m.tipo = 'devolver'
                          AND m.situacao <> 'cancelado')
    UNION ALL
    SELECT r.payment_id, 'devolver', NULL, r.id, coalesce(r.repasse_cents, r.amount_cents), r.origem = 'brizu'
      FROM public.customer_payment_refunds AS r, private.brizu_regra_da_contestacao AS g
     WHERE g.refazer_ligado AND r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NOT NULL AND r.repasse_refeito_em IS NULL
       AND coalesce(r.repasse_cents, r.amount_cents) > 0
       AND NOT EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.refund_id = r.id)
     LIMIT greatest(_limite, 0)
  LOOP
    -- quem está com o atendimento na mão termina antes: este volta na próxima passada
    SELECT c.* INTO p FROM public.customer_payments AS c WHERE c.id = x.payment_id;
    IF p.appointment_id IS NOT NULL THEN
      PERFORM 1 FROM public.appointments AS a WHERE a.id = p.appointment_id FOR NO KEY UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
    END IF;
    SELECT c.* INTO p FROM public.customer_payments AS c WHERE c.id = x.payment_id FOR UPDATE;
    v_valor := x.valor;
    IF x.tipo = 'tirar' THEN
      -- nunca mais do que ainda está com o estabelecimento, contando o que já está para sair
      v_valor := least(x.valor, p.amount_cents - p.refunded_cents + private.brizu_diferenca_do_repasse(p.id)
        - (SELECT coalesce(sum(coalesce(e.repasse_cents, e.amount_cents)), 0) FROM public.customer_payment_refunds AS e
            WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING'))
        - (SELECT coalesce(sum(m.bruto_cents), 0) FROM private.brizu_repasses AS m
            WHERE m.payment_id = p.id AND m.tipo = 'tirar' AND m.situacao IN ('reservado', 'enviado')));
      IF v_valor <= 0 THEN
        -- já devolvido ao cliente antes: fica com o Brizu, e uma pessoa confere. A linha tira o caso da fila
        INSERT INTO private.brizu_repasses AS m (shop_id, payment_id, tipo, stripe_dispute_id, bruto_cents, situacao, motivo)
        VALUES (p.shop_id, p.id, 'tirar', x.contestacao, x.valor, 'cancelado', 'nada_a_reverter')
        ON CONFLICT ON CONSTRAINT brizu_repasses_um_por_contestacao DO UPDATE SET motivo = excluded.motivo, updated_at = statement_timestamp()
         WHERE m.situacao = 'cancelado';
        CONTINUE;
      END IF;
    END IF;
    INSERT INTO private.brizu_repasses AS m (shop_id, payment_id, tipo, stripe_dispute_id, refund_id, bruto_cents, taxa_cents)
    VALUES (p.shop_id, p.id, x.tipo, x.contestacao, x.estorno, v_valor,
      -- a Stripe devolve a taxa na proporção do valor. No estorno do painel quem o fez escolhe se ela volta: o servidor confere
      CASE WHEN x.com_taxa THEN round(coalesce(p.platform_fee_cents, 0)::numeric * v_valor / p.amount_cents)::integer END)
    -- só chega aqui o cancelado antes de sair: a decisão do banco mudou e mudou de volta
    ON CONFLICT ON CONSTRAINT brizu_repasses_um_por_contestacao DO UPDATE
       SET situacao = 'reservado', motivo = NULL, bruto_cents = excluded.bruto_cents, taxa_cents = excluded.taxa_cents, enviado_em = NULL,
           tentar_em = statement_timestamp(), updated_at = statement_timestamp()
     WHERE m.situacao = 'cancelado';
  END LOOP;

  RETURN QUERY
    WITH vez AS (
      UPDATE private.brizu_repasses AS m SET tentar_em = statement_timestamp() + interval '10 minutes'
       WHERE m.id IN (SELECT y.id FROM private.brizu_repasses AS y
                       WHERE y.situacao IN ('reservado', 'enviado') AND y.tentar_em <= statement_timestamp()
                       ORDER BY y.tentar_em, y.id LIMIT greatest(_limite, 0) FOR UPDATE SKIP LOCKED)
      RETURNING m.*)
    SELECT v.id, v.tipo, v.bruto_cents, v.recusas, c.provider_payment_id, c.stripe_destination_account, v.taxa_cents,
           v.stripe_dispute_id, r.stripe_refund_id
      FROM vez AS v
      JOIN public.customer_payments AS c ON c.id = v.payment_id
      LEFT JOIN public.customer_payment_refunds AS r ON r.id = v.refund_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_repasses_a_fazer(integer) IS
  'Reserva os repasses a tirar e a devolver que o estado das contestações e dos estornos pede, e entrega os que estão na hora. Só service_role (varredura).';
REVOKE ALL ON FUNCTION public.brizu_repasses_a_fazer(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_repasses_a_fazer(integer) TO service_role;

-- trava na ordem de sempre e devolve o movimento relido
CREATE FUNCTION private.brizu_travar_repasse(_repasse_id uuid) RETURNS private.brizu_repasses
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  m private.brizu_repasses%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.appointments AS a
    WHERE a.id = (SELECT p.appointment_id FROM private.brizu_repasses AS x JOIN public.customer_payments AS p ON p.id = x.payment_id
                   WHERE x.id = _repasse_id) FOR NO KEY UPDATE;
  PERFORM 1 FROM public.customer_payments AS p
    WHERE p.id = (SELECT x.payment_id FROM private.brizu_repasses AS x WHERE x.id = _repasse_id) FOR UPDATE;
  SELECT x.* INTO m FROM private.brizu_repasses AS x WHERE x.id = _repasse_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TRANSFER_NOT_FOUND';
  END IF;
  RETURN m;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_travar_repasse(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a última conferência, logo antes da Stripe. Quem chama já procurou lá e não achou
CREATE FUNCTION public.brizu_repasse_vai_sair(_repasse_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  m private.brizu_repasses%ROWTYPE := private.brizu_travar_repasse(_repasse_id);
  v_situacao text;
  v_encerrada timestamptz;
BEGIN
  IF m.situacao NOT IN ('reservado', 'enviado') THEN
    RETURN false;
  END IF;
  IF m.stripe_dispute_id IS NOT NULL THEN
    SELECT d.situacao, d.encerrada_em INTO v_situacao, v_encerrada
      FROM public.customer_payment_disputes AS d WHERE d.stripe_dispute_id = m.stripe_dispute_id;
    IF v_situacao IS DISTINCT FROM (CASE m.tipo WHEN 'tirar' THEN 'perdida' ELSE 'ganha' END) THEN
      -- a chamada anterior pode estar a caminho da Stripe: só cancela depois do prazo em que ela ainda apareceria
      IF m.enviado_em IS NULL OR m.enviado_em < statement_timestamp() - interval '10 minutes' THEN
        UPDATE private.brizu_repasses AS x SET situacao = 'cancelado', motivo = 'contestacao_mudou', updated_at = statement_timestamp()
         WHERE x.id = m.id;
      END IF;
      RETURN false;
    END IF;
    -- regra desligada no meio: espera, sem cancelar
    IF m.tipo = 'tirar' AND NOT private.brizu_contestacao_sai_do_repasse(m.payment_id, v_encerrada) THEN
      RETURN false;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM private.brizu_regra_da_contestacao AS g WHERE g.refazer_ligado) THEN
    RETURN false;
  END IF;
  UPDATE private.brizu_repasses AS x SET situacao = 'enviado', enviado_em = statement_timestamp(), updated_at = statement_timestamp()
   WHERE x.id = m.id;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_repasse_vai_sair(uuid) IS
  'Diz se o movimento ainda vale e o marca como enviado. Falso: não chamar a Stripe. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_repasse_vai_sair(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_repasse_vai_sair(uuid) TO service_role;

CREATE FUNCTION public.brizu_repasse_feito(_repasse_id uuid, _stripe_id text, _bruto_cents integer, _taxa_cents integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  m private.brizu_repasses%ROWTYPE := private.brizu_travar_repasse(_repasse_id);
  v_atendimento uuid;
BEGIN
  IF m.situacao = 'feito' THEN
    IF m.stripe_id <> _stripe_id THEN
      RAISE EXCEPTION 'TRANSFER_MISMATCH';
    END IF;
    RETURN false;
  END IF;
  -- cancelado que a Stripe acabou fazendo também entra: o dinheiro se moveu, e isso é fato
  IF _stripe_id IS NULL OR _bruto_cents IS NULL OR _bruto_cents <= 0 OR _bruto_cents > m.bruto_cents
     OR (m.tipo = 'devolver' AND _bruto_cents <> m.bruto_cents) THEN
    RAISE EXCEPTION 'TRANSFER_MISMATCH';
  END IF;
  UPDATE private.brizu_repasses AS x
     SET situacao = 'feito', motivo = NULL, stripe_id = _stripe_id, bruto_cents = _bruto_cents,
         -- a Stripe só tinha parte do valor a reverter: a taxa volta na mesma proporção
         taxa_cents = coalesce(_taxa_cents, round(x.taxa_cents::numeric * _bruto_cents / x.bruto_cents)::integer),
         feito_em = statement_timestamp(), updated_at = statement_timestamp()
   WHERE x.id = m.id;
  SELECT p.appointment_id INTO v_atendimento FROM public.customer_payments AS p WHERE p.id = m.payment_id;

  IF m.refund_id IS NOT NULL THEN
    UPDATE public.customer_payment_refunds AS r SET repasse_refeito_em = statement_timestamp(), updated_at = statement_timestamp()
     WHERE r.id = m.refund_id AND r.repasse_refeito_em IS NULL;
    IF v_atendimento IS NOT NULL THEN
      PERFORM private.brizu_acertar_devolucoes(v_atendimento, m.refund_id);
      PERFORM private.brizu_reter_pago_online(v_atendimento);
    END IF;
    RETURN true;
  END IF;
  IF v_atendimento IS NOT NULL THEN
    PERFORM private.brizu_lancar_contestacao(v_atendimento, m.id);
  END IF;
  INSERT INTO private.brizu_saldo_do_estabelecimento AS s (shop_id) VALUES (m.shop_id)
  ON CONFLICT (shop_id) DO UPDATE SET ler_em = statement_timestamp();
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_repasse_feito(uuid, text, integer, integer) IS
  'Confirma o movimento com o id da Stripe e acerta o livro, uma vez. Falso: já estava confirmado. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_repasse_feito(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_repasse_feito(uuid, text, integer, integer) TO service_role;

CREATE FUNCTION public.brizu_repasse_recusado(_repasse_id uuid, _motivo text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  m private.brizu_repasses%ROWTYPE := private.brizu_travar_repasse(_repasse_id);
BEGIN
  IF _motivo IS NULL OR _motivo NOT IN ('sem_saldo', 'recusado', 'taxa_a_conferir', 'nada_a_reverter') THEN
    RAISE EXCEPTION 'motivo_invalido' USING ERRCODE = '22023';
  END IF;
  IF m.situacao NOT IN ('reservado', 'enviado') THEN
    RETURN;
  END IF;
  UPDATE private.brizu_repasses AS x
     SET situacao = CASE _motivo WHEN 'nada_a_reverter' THEN 'cancelado' ELSE 'reservado' END,
         motivo = _motivo, enviado_em = NULL, recusas = x.recusas + 1,
         -- 1, 2, 4, 8, 16 e depois 24 horas
         tentar_em = statement_timestamp() + least(interval '1 hour' * 2 ^ least(x.recusas, 5), interval '24 hours'),
         updated_at = statement_timestamp()
   WHERE x.id = m.id;
END;
$$;
COMMENT ON FUNCTION public.brizu_repasse_recusado(uuid, text) IS
  'A Stripe recusou o movimento: nada se moveu, e a próxima tentativa espera mais. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_repasse_recusado(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_repasse_recusado(uuid, text) TO service_role;

-- 6) o saldo negativo: lido depois de cada movimento e, enquanto negativo, a cada hora
CREATE FUNCTION public.brizu_saldos_a_ler(_limite integer) RETURNS TABLE (loja_id uuid, conta text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  WITH vez AS (
    UPDATE private.brizu_saldo_do_estabelecimento AS s SET ler_em = statement_timestamp() + interval '1 hour'
     WHERE s.shop_id IN (SELECT x.shop_id FROM private.brizu_saldo_do_estabelecimento AS x WHERE x.ler_em <= statement_timestamp()
                          ORDER BY x.ler_em LIMIT greatest(_limite, 0) FOR UPDATE SKIP LOCKED)
    RETURNING s.shop_id)
  SELECT v.shop_id, c.stripe_connected_account_id FROM vez AS v
    JOIN public.tenant_payment_accounts AS c ON c.shop_id = v.shop_id
   WHERE c.stripe_connected_account_id IS NOT NULL
$$;
COMMENT ON FUNCTION public.brizu_saldos_a_ler(integer) IS
  'Contas de recebimento cujo saldo negativo precisa ser lido agora na Stripe. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_saldos_a_ler(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_saldos_a_ler(integer) TO service_role;

CREATE FUNCTION public.brizu_gravar_saldo(_shop_id uuid, _negativo_cents integer) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  UPDATE private.brizu_saldo_do_estabelecimento AS s
     SET negativo_cents = coalesce(_negativo_cents, s.negativo_cents),
         lido_em = CASE WHEN _negativo_cents IS NULL THEN s.lido_em ELSE statement_timestamp() END,
         falhou_em = CASE WHEN _negativo_cents IS NULL THEN statement_timestamp() END,
         -- zerou: só volta a ler no próximo movimento
         ler_em = CASE WHEN _negativo_cents = 0 THEN 'infinity' ELSE s.ler_em END
   WHERE s.shop_id = _shop_id
$$;
COMMENT ON FUNCTION public.brizu_gravar_saldo(uuid, integer) IS
  'Grava o saldo negativo lido na Stripe. NULL: a leitura falhou, e o último valor continua com a data dele. Só service_role.';
REVOKE ALL ON FUNCTION public.brizu_gravar_saldo(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_saldo(uuid, integer) TO service_role;

-- 7) a conversa pode ser prova. A data tem sempre fim, e é solta quando a contestação encerra
COMMENT ON COLUMN public.whatsapp_conversations.segurar_ate IS
  'Até quando a conversa não entra no apagamento por prazo: a ficha tem contestação aberta. Só brizu_segurar_conversas_contestadas (20261124003396) preenche e solta. Sempre com data de fim.';
CREATE INDEX whatsapp_conversations_seguradas_idx ON public.whatsapp_conversations (shop_id) WHERE segurar_ate IS NOT NULL;
-- a fila de atendimento ordena por updated_at: segurar não pode mudar a vez de ninguém
CREATE OR REPLACE TRIGGER trg_wa_conv_updated BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW WHEN (OLD.segurar_ate IS NOT DISTINCT FROM NEW.segurar_ate) EXECUTE FUNCTION public.update_updated_at_column();

CREATE FUNCTION public.brizu_segurar_conversas_contestadas() RETURNS SETOF text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  WITH abertas AS (
    SELECT d.shop_id, coalesce(a.client_id, p.client_id) AS client_id,
           max(greatest(d.prazo, statement_timestamp())) + interval '120 days' AS ate
      FROM public.customer_payment_disputes AS d
      JOIN public.customer_payments AS p ON p.id = d.payment_id
      LEFT JOIN public.appointments AS a ON a.id = p.appointment_id
     WHERE d.encerrada_em IS NULL AND coalesce(a.client_id, p.client_id) IS NOT NULL
     GROUP BY 1, 2)
  UPDATE public.whatsapp_conversations AS c SET segurar_ate = n.ate
    FROM (SELECT w.id, b.ate FROM public.whatsapp_conversations AS w
            LEFT JOIN abertas AS b ON b.shop_id = w.shop_id AND b.client_id = w.client_id
           -- renova uma vez por dia, não a cada passada
           WHERE (b.ate IS NULL AND w.segurar_ate IS NOT NULL)
              OR b.ate > coalesce(w.segurar_ate, '-infinity') + interval '1 day') AS n
   WHERE c.id = n.id;
  -- sem ficha não há conversa a segurar: a plataforma precisa saber, uma vez
  RETURN QUERY
    UPDATE public.customer_payment_disputes AS d SET sem_ficha_em = statement_timestamp()
      FROM public.customer_payments AS p LEFT JOIN public.appointments AS a ON a.id = p.appointment_id
     WHERE p.id = d.payment_id AND d.encerrada_em IS NULL AND d.sem_ficha_em IS NULL AND coalesce(a.client_id, p.client_id) IS NULL
    RETURNING d.stripe_dispute_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_segurar_conversas_contestadas() IS
  'Segura as conversas da ficha de cada contestação aberta e solta as das encerradas. Devolve, uma vez cada, as abertas sem ficha. Só service_role (varredura).';
REVOKE ALL ON FUNCTION public.brizu_segurar_conversas_contestadas() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_segurar_conversas_contestadas() TO service_role;

-- 8) quem lê
CREATE FUNCTION private.brizu_situacao_do_repasse(_stripe_dispute_id text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
      WHEN v.situacao = 'feito' THEN 'voltou'
      WHEN t.situacao = 'feito' AND d.situacao = 'ganha' THEN 'a_devolver'
      WHEN t.situacao = 'feito' THEN 'saiu'
      WHEN d.situacao = 'perdida' AND t.situacao = 'reservado' AND t.motivo = 'sem_saldo' THEN 'sem_saldo'
      WHEN d.situacao = 'perdida' AND t.situacao IN ('reservado', 'enviado') THEN 'vai_sair'
      ELSE 'nao_sai' END
    FROM public.customer_payment_disputes AS d
    LEFT JOIN private.brizu_repasses AS t ON t.stripe_dispute_id = d.stripe_dispute_id AND t.tipo = 'tirar'
    LEFT JOIN private.brizu_repasses AS v ON v.stripe_dispute_id = d.stripe_dispute_id AND v.tipo = 'devolver'
   WHERE d.stripe_dispute_id = _stripe_dispute_id
$$;
REVOKE ALL ON FUNCTION private.brizu_situacao_do_repasse(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_contestacao_ou_divida(_shop_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.customer_payment_disputes AS d WHERE d.shop_id = _shop_id
                  AND (d.encerrada_em IS NULL
                       OR private.brizu_situacao_do_repasse(d.stripe_dispute_id) IN ('vai_sair', 'sem_saldo', 'a_devolver')
                       -- perdida agora, antes de a varredura reservar
                       OR (d.situacao = 'perdida' AND private.brizu_contestacao_sai_do_repasse(d.payment_id, d.encerrada_em)
                           AND NOT EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.stripe_dispute_id = d.stripe_dispute_id))))
      OR EXISTS (SELECT 1 FROM private.brizu_repasses AS m WHERE m.shop_id = _shop_id AND m.situacao IN ('reservado', 'enviado'))
      OR EXISTS (SELECT 1 FROM private.brizu_saldo_do_estabelecimento AS s
                  WHERE s.shop_id = _shop_id AND (s.negativo_cents > 0 OR s.lido_em IS NULL))
$$;
COMMENT ON FUNCTION private.brizu_contestacao_ou_divida(uuid) IS
  'Se o estabelecimento tem contestação aberta, repasse a acertar ou conta negativa. O encerramento dele (R64-G) não conclui enquanto for verdadeiro.';
REVOKE ALL ON FUNCTION private.brizu_contestacao_ou_divida(uuid) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION public.brizu_contestacoes_da_loja(uuid);
CREATE FUNCTION public.brizu_contestacoes_da_loja(_shop_id uuid)
    RETURNS TABLE (contestacao_id uuid, atendimento_id uuid, cliente text, inicio timestamptz, valor_cents integer,
                   situacao text, pede_provas boolean, provas_ate timestamptz, sai_do_repasse boolean, repasse text,
                   liquido_cents integer, taxa_cents integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT d.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, d.amount_cents,
         d.situacao, d.stripe_status IN ('needs_response', 'warning_needs_response') AND coalesce(d.prazo > statement_timestamp(), false),
         -- quem responde à Stripe é o Brizu: sobram 3 dias para montar a resposta. Dentro deles, é para hoje
         greatest(d.prazo - interval '3 days', least(d.prazo, statement_timestamp())),
         private.brizu_contestacao_sai_do_repasse(p.id, coalesce(d.encerrada_em, statement_timestamp())), x.repasse,
         t.bruto_cents - coalesce(t.taxa_cents, 0), t.taxa_cents
    FROM public.customer_payment_disputes AS d
    JOIN public.customer_payments AS p ON p.id = d.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
    LEFT JOIN private.brizu_repasses AS t ON t.stripe_dispute_id = d.stripe_dispute_id AND t.tipo = 'tirar' AND t.situacao <> 'cancelado'
    CROSS JOIN LATERAL (SELECT private.brizu_situacao_do_repasse(d.stripe_dispute_id) AS repasse) AS x
   WHERE d.shop_id = _shop_id AND public.brizu_dona_da_loja(_shop_id, auth.uid())
     AND (d.situacao IN ('consulta', 'aberta') OR x.repasse IN ('vai_sair', 'sem_saldo', 'a_devolver')
          OR (d.situacao IN ('ganha', 'perdida')
              AND greatest(d.encerrada_em, t.feito_em, (SELECT v.feito_em FROM private.brizu_repasses AS v
                                                         WHERE v.stripe_dispute_id = d.stripe_dispute_id AND v.tipo = 'devolver'))
                  > statement_timestamp() - interval '7 days'))
   ORDER BY d.encerrada_em IS NOT NULL, d.prazo NULLS LAST, d.aberta_em, d.id
$$;
COMMENT ON FUNCTION public.brizu_contestacoes_da_loja(uuid) IS
  'Contestações abertas, consultas do banco, repasses a acertar e resultados dos últimos 7 dias. repasse: nao_sai, vai_sair, sem_saldo, saiu, a_devolver ou voltou. Só a dona e a sócia (brizu_dona_da_loja); para os outros, nenhuma linha.';
REVOKE ALL ON FUNCTION public.brizu_contestacoes_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contestacoes_da_loja(uuid) TO authenticated;

-- a comanda e a devolução de balcão: "o banco vai decidir" não serve para a que já foi perdida
DROP FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid);
CREATE FUNCTION public.brizu_pago_online_da_comanda(_shop_id uuid, _comanda_id uuid)
    RETURNS TABLE (pago_cents integer, contestado boolean, perdida boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT private.brizu_pago_online_do_atendimento(c.appointment_id), x.contestados > 0, coalesce(x.situacao = 'perdida', false)
      FROM public.comandas AS c
      -- com uma aberta e uma perdida no mesmo atendimento, vale a aberta
      CROSS JOIN LATERAL (SELECT count(*) AS contestados, min(private.brizu_contestacao_do_pagamento(p.id)) AS situacao FROM public.customer_payments AS p
                           WHERE p.appointment_id = c.appointment_id AND p.provider <> 'LOCAL' AND p.status = 'CHARGEBACK') AS x
     WHERE c.id = _comanda_id AND c.shop_id = _shop_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) IS
  'Quanto o atendimento da comanda já tem pago online, em centavos, se há pagamento contestado e se o banco já deu razão ao cliente. Equipe de atendimento (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) TO authenticated;

CREATE FUNCTION public.brizu_saldo_negativo_da_loja(_shop_id uuid)
    RETURNS TABLE (negativo_cents integer, lido_em timestamptz, leitura_falhou boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT s.negativo_cents, s.lido_em, s.falhou_em IS NOT NULL
    FROM private.brizu_saldo_do_estabelecimento AS s
   WHERE s.shop_id = _shop_id AND public.brizu_dona_da_loja(_shop_id, auth.uid())
     AND (s.negativo_cents > 0 OR s.falhou_em IS NOT NULL)
$$;
COMMENT ON FUNCTION public.brizu_saldo_negativo_da_loja(uuid) IS
  'Quanto a conta de recebimentos está negativa e quando isso foi lido. Sem linha: nada a mostrar, ou quem pede não é a dona nem a sócia.';
REVOKE ALL ON FUNCTION public.brizu_saldo_negativo_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_saldo_negativo_da_loja(uuid) TO authenticated;

CREATE FUNCTION public.brizu_plataforma_contestacoes(_limite integer)
    RETURNS TABLE (contestacao text, loja_id uuid, loja text, valor_cents integer, situacao text, prazo timestamptz, aberta_em timestamptz,
                   encerrada_em timestamptz, provas_enviadas_em timestamptz, tarifa_cents integer, repasse text, repasse_cents integer,
                   motivo text, sem_ficha boolean, negativo_cents integer, negativo_lido_em timestamptz, pede_pessoa boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT d.stripe_dispute_id, d.shop_id, s.name, d.amount_cents, d.situacao, d.prazo, d.aberta_em, d.encerrada_em, d.provas_enviadas_em,
         d.tarifa_cents, x.repasse, t.bruto_cents, coalesce(v.motivo, t.motivo), coalesce(a.client_id, p.client_id) IS NULL,
         coalesce(n.negativo_cents, 0), n.lido_em, x.pede_pessoa
    FROM public.customer_payment_disputes AS d
    JOIN public.customer_payments AS p ON p.id = d.payment_id
    JOIN public.shops AS s ON s.id = d.shop_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id
    LEFT JOIN private.brizu_repasses AS t ON t.stripe_dispute_id = d.stripe_dispute_id AND t.tipo = 'tirar'
    LEFT JOIN private.brizu_repasses AS v ON v.stripe_dispute_id = d.stripe_dispute_id AND v.tipo = 'devolver'
    LEFT JOIN private.brizu_saldo_do_estabelecimento AS n ON n.shop_id = d.shop_id
    CROSS JOIN LATERAL (SELECT private.brizu_situacao_do_repasse(d.stripe_dispute_id) AS repasse,
        -- recusado pela Stripe, menor do que a contestação, ou perdida de novo depois de devolvida: o sistema não resolve
        -- sozinho. O que não tem como deixar de aparecer sai do topo depois de 90 dias
        coalesce((t.recusas > 0 AND t.situacao IN ('reservado', 'enviado')) OR (v.recusas > 0 AND v.situacao IN ('reservado', 'enviado'))
          OR (d.situacao = 'perdida' AND d.encerrada_em > statement_timestamp() - interval '90 days'
              AND ((t.situacao = 'feito' AND t.bruto_cents < d.amount_cents) OR t.motivo = 'nada_a_reverter' OR v.situacao = 'feito')), false)
          AS pede_pessoa) AS x
   ORDER BY x.pede_pessoa DESC, d.encerrada_em IS NOT NULL, d.prazo NULLS LAST, d.aberta_em DESC, d.id
   LIMIT greatest(_limite, 0)
$$;
COMMENT ON FUNCTION public.brizu_plataforma_contestacoes(integer) IS
  'Todas as contestações para a plataforma, com prazo, repasse, tarifa e conta negativa. Sem dado do cliente nem do banco. Só service_role: quem pede é conferido no servidor (assertSuperAdmin).';
REVOKE ALL ON FUNCTION public.brizu_plataforma_contestacoes(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_contestacoes(integer) TO service_role;

-- 9) LGPD: a seção no "baixar meus dados", ao lado dos pagamentos. Os trechos existem com e sem a 20261124003383, e o
--    que ela procura continua no lugar: as duas entram em qualquer ordem
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
  '''pagamentos'', v_pagamentos,',
  '''pagamentos'', v_pagamentos,
    ''contestacoes'', private.brizu_exportar_contestacoes(_user_id, v_fichas) -> ''contestacoes'',');
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
  '''pagamentos'', pg_catalog.jsonb_array_length(v_pagamentos),',
  '''pagamentos'', pg_catalog.jsonb_array_length(v_pagamentos),
        ''contestacoes'', pg_catalog.jsonb_array_length(v_arquivo -> ''contestacoes''),');
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
  '''pedidos_lgpd'', ''Pedidos que você fez',
  '''contestacoes'', ''Pagamentos online que você contestou no banco ou no cartão: valor, situação e datas.'',
        ''pedidos_lgpd'', ''Pedidos que você fez');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
