-- Clube de assinatura do cliente, sem cobrança on-line: o estabelecimento inclui a pessoa, marca "recebi" e o benefício é
-- descontado no atendimento. Antes, os planos do clube existiam, mas ninguém conseguia entrar em um.
--
-- 1. O benefício é serviço e quantidade por período (subscription_plans.benefits). Quem entra leva uma cópia: mudar o
--    plano depois não muda o que a pessoa contratou. O que sobra não passa para o período seguinte.
-- 2. Entrar é pagar o primeiro período. "Recebi" cria o seguinte: um por vez, a partir de 10 dias antes, com uma receita
--    no livro. O período já pago vale mesmo com o plano do estabelecimento vencido; o próximo não é recebido.
-- 3. Sem pagar, o benefício vale 7 dias e pausa; com 30 dias o clube acaba. O horário marcado antes da pausa mantém o seu.
--    Tudo sai das datas: nenhuma rotina precisa rodar.
-- 4. O uso é um por atendimento, pelo serviço dele, contado ao concluir ou ao abrir a comanda. O atendimento fica com preço
--    zero, como o de pacote, e por isso não gera receita, ponto nem item na comanda. Cancelar devolve o uso e o preço.
--    Não desconta o que já foi pago on-line nem o que já está cobrado numa comanda. Outro serviço incluído pela equipe,
--    como o de um acompanhante, é cobrado e não tira a cobertura; o mesmo serviço, se já estiver lá quando o clube confere, tira.
-- 5. Comissão como a da sessão de pacote (shops.comissao_em_pacote): o valor do período é dividido na proporção do preço de
--    cada serviço, com os preços guardados quando o período é pago (ou no primeiro uso, se vier antes). A soma dos usos dá
--    o valor do período. Uso que sobra fica com o estabelecimento, sem comissão.
-- 6. A recepção inclui e recebe; a gerência encerra no fim do período; só a dona e a sócia encerram na hora e devolvem.
--
-- Ordem das travas: atendimento, assinatura, caixa. A conclusão, a lista de comissões, as metas, a comanda e a exportação
-- mudam por troca de trecho, sem copiar o corpo delas.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- encerrar com devolução chama a assinatura da 20261124003465. O banco só acusaria a falta dela na primeira devolução
DO $$
BEGIN
  IF to_regprocedure('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003465: falta private.brizu_devolver_da_receita com _ciente';
  END IF;
  -- sem a sessão na regra da ficha, quem herdou o número veria o clube de quem o usava antes
  IF to_regprocedure('public.brizu_sessao_ve(uuid, timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003479: falta public.brizu_sessao_ve';
  END IF;
  IF to_regprocedure('private.brizu_travar_caixa_aberto(uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003483: falta private.brizu_travar_caixa_aberto';
  END IF;
END;
$$;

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

ALTER TABLE public.subscriptions
  ADD COLUMN ancora date,
  ADD COLUMN acaba_em date,
  ADD COLUMN encerramento_id uuid,
  ADD COLUMN encerramento_cents integer;
COMMENT ON COLUMN public.subscriptions.ancora IS
  'Dia da entrada no clube, no relógio do estabelecimento: todos os períodos contam a partir dele.';
COMMENT ON COLUMN public.subscriptions.acaba_em IS
  'Primeiro dia sem o clube, quando alguém o encerrou. NULL: segue enquanto for pago.';

COMMENT ON COLUMN public.subscriptions.encerramento_id IS
  'O pedido da tela que encerrou o clube: repetir o envio não devolve duas vezes.';

COMMENT ON COLUMN public.subscriptions.encerramento_cents IS
  'Quanto esse pedido devolveu, em centavos. NULL: encerrou para o fim do período.';

-- um período pago. O id é o do pedido da tela: repetir o envio não recebe duas vezes
CREATE TABLE private.periodos_do_clube (
  id uuid PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES public.subscriptions (id) ON DELETE CASCADE,
  numero integer NOT NULL CHECK (numero > 0),
  inicio date NOT NULL,
  fim date NOT NULL,
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  recebido_em timestamp with time zone NOT NULL DEFAULT now(),
  recebido_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  UNIQUE (subscription_id, numero),
  CHECK (fim > inicio)
);
COMMENT ON TABLE private.periodos_do_clube IS
  'Os períodos pagos de cada clube, em sequência; fim é o primeiro dia de fora. Só as rotinas do banco leem e gravam.';
CREATE INDEX periodos_do_clube_recebido_por_idx ON private.periodos_do_clube (recebido_por) WHERE recebido_por IS NOT NULL;

-- um uso do benefício. O período pode ainda não estar pago (os 7 dias): por isso o número, e não a chave
CREATE TABLE private.usos_do_clube (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments (id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.subscriptions (id) ON DELETE CASCADE,
  periodo integer NOT NULL CHECK (periodo > 0),
  numero integer NOT NULL CHECK (numero > 0),
  service_id uuid NOT NULL,
  base_centavos integer NOT NULL CHECK (base_centavos >= 0),
  preco numeric NOT NULL,
  criado_em timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, periodo, numero)
);
COMMENT ON TABLE private.usos_do_clube IS
  'Atendimento coberto pelo clube: em que período contou, quanto vale para a comissão e o preço que tinha. Só as rotinas do banco.';

-- quanto vale um uso de cada serviço no período, com os preços daquele momento: mudar o catálogo depois não muda a comissão
CREATE TABLE private.valores_do_uso_do_clube (
  subscription_id uuid NOT NULL REFERENCES public.subscriptions (id) ON DELETE CASCADE,
  periodo integer NOT NULL CHECK (periodo > 0),
  service_id uuid NOT NULL,
  valor_centavos integer NOT NULL CHECK (valor_centavos >= 0),
  PRIMARY KEY (subscription_id, periodo, service_id)
);
COMMENT ON TABLE private.valores_do_uso_do_clube IS
  'Parte do valor do período que cabe a um uso de cada serviço, em centavos inteiros. A sobra vai para o primeiro uso. Só as rotinas do banco.';

ALTER TABLE private.valores_do_uso_do_clube ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.periodos_do_clube ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.usos_do_clube ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.periodos_do_clube, private.usos_do_clube, private.valores_do_uso_do_clube
  FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.finance_entries
  ADD COLUMN clube_periodo_id uuid REFERENCES private.periodos_do_clube (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX finance_entries_uma_receita_por_periodo_do_clube ON public.finance_entries (clube_periodo_id)
  WHERE kind = 'income' AND clube_periodo_id IS NOT NULL;
COMMENT ON COLUMN public.finance_entries.clube_periodo_id IS
  'Período do clube que gerou esta receita: uma receita por período. Só o banco grava.';

ALTER TABLE public.commissions ADD COLUMN subscription_id uuid REFERENCES public.subscriptions (id) ON DELETE SET NULL;
CREATE INDEX commissions_subscription_idx ON public.commissions (subscription_id) WHERE subscription_id IS NOT NULL;
COMMENT ON COLUMN public.commissions.subscription_id IS
  'Comissão de atendimento coberto pelo clube: qual assinatura. NULL nas outras.';

-- a dona insere em finance_entries pela API: com o vínculo ela ocuparia o lugar da receita verdadeira
CREATE FUNCTION private.brizu_receita_do_clube_so_servidor() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'clube_periodo_id_so_pelo_recebimento' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER brizu_receita_do_clube_so_servidor
  BEFORE INSERT OR UPDATE OF clube_periodo_id ON public.finance_entries
  FOR EACH ROW WHEN (NEW.clube_periodo_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_receita_do_clube_so_servidor();

-- o benefício é gravado na forma única que o resto lê, com o nome do serviço
CREATE FUNCTION private.brizu_beneficios_do_clube() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_lista jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object('service_id', s.id, 'servico', s.name, 'quantidade', b.quantidade)
                            ORDER BY s.name, s.id), '[]'::jsonb)
    INTO v_lista
    FROM (SELECT e ->> 'service_id' AS service_id,
                 CASE WHEN e ->> 'quantidade' ~ '^[1-9][0-9]?$' THEN (e ->> 'quantidade')::integer END AS quantidade
            FROM jsonb_array_elements(NEW.benefits) e) b
    JOIN public.services s ON s.id::text = b.service_id AND s.shop_id = NEW.shop_id
   WHERE b.quantidade IS NOT NULL;
  -- o que não é serviço daqui, quantidade de 1 a 99 ou veio repetido sai da conta ou a faz sobrar
  IF jsonb_array_length(v_lista) <> jsonb_array_length(NEW.benefits) OR jsonb_array_length(v_lista) > 20
     OR (SELECT count(DISTINCT e ->> 'service_id') FROM jsonb_array_elements(v_lista) e) <> jsonb_array_length(v_lista) THEN
    RAISE EXCEPTION 'clube_beneficio_invalido' USING ERRCODE = '22023',
      HINT = 'Escolha serviços do estabelecimento, sem repetir, com quantidade de 1 a 99.';
  END IF;
  NEW.benefits := v_lista;
  RETURN NEW;
END;
$$;
CREATE TRIGGER subscription_plans_beneficios
  BEFORE INSERT OR UPDATE OF benefits ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION private.brizu_beneficios_do_clube();

-- o primeiro dia depois do período de número _numero. Conta sempre da entrada: 31/01, 28/02, 31/03
CREATE FUNCTION private.brizu_fim_do_periodo(_ancora date, _ciclo text, _numero integer) RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT (_ancora + make_interval(months => _numero * CASE _ciclo WHEN 'yearly' THEN 12 WHEN 'quarterly' THEN 3 ELSE 1 END))::date
$$;

CREATE FUNCTION private.brizu_clube_pago_ate(_subscription_id uuid) RETURNS date
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$ SELECT max(p.fim) FROM private.periodos_do_clube p WHERE p.subscription_id = _subscription_id $$;

-- a regra 3, num lugar só
CREATE FUNCTION private.brizu_situacao_do_clube(_s public.subscriptions, _hoje date) RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
           WHEN _s.status = 'canceled' OR p.pago_ate IS NULL OR _hoje >= _s.acaba_em OR _hoje >= p.pago_ate + 30 THEN 'encerrado'
           WHEN _s.acaba_em IS NOT NULL THEN 'nao_renova'
           WHEN _hoje < p.pago_ate THEN 'em_dia'
           WHEN _hoje < p.pago_ate + 7 THEN 'atrasado'
           ELSE 'pausado'
         END
    FROM (SELECT private.brizu_clube_pago_ate(_s.id) AS pago_ate) p
$$;

-- o período em que um dia conta: o pago que o contém ou, depois do último pago, o seguinte
CREATE FUNCTION private.brizu_periodo_do_dia(_subscription_id uuid, _dia date) RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(min(p.numero) FILTER (WHERE _dia >= p.inicio AND _dia < p.fim), max(p.numero) + 1)
    FROM private.periodos_do_clube p WHERE p.subscription_id = _subscription_id
$$;

-- o que a pessoa contratou e quanto já usou no período do dia
CREATE FUNCTION private.brizu_saldo_do_clube(_s public.subscriptions, _dia date) RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'servico', b ->> 'servico',
           'quantidade', (b ->> 'quantidade')::integer,
           'usados', (SELECT count(*) FROM private.usos_do_clube u
                       WHERE u.subscription_id = _s.id AND u.service_id::text = b ->> 'service_id'
                         AND u.periodo = private.brizu_periodo_do_dia(_s.id, _dia))) ORDER BY b ->> 'servico'), '[]'::jsonb)
    FROM jsonb_array_elements(_s.benefits_snapshot) b
$$;

-- guarda uma vez o valor de cada uso do período. Serviço sem preço vale a média dos que têm; todos sem preço, partes iguais
CREATE FUNCTION private.brizu_valorar_periodo_do_clube(_s public.subscriptions, _periodo integer) RETURNS void
LANGUAGE sql
SET search_path TO 'pg_catalog'
AS $$
  INSERT INTO private.valores_do_uso_do_clube (subscription_id, periodo, service_id, valor_centavos)
  SELECT _s.id, _periodo, x.service_id, floor(_s.price_cents * x.peso / sum(x.peso * x.quantidade) OVER ())::integer
    FROM (SELECT (b ->> 'service_id')::uuid AS service_id, (b ->> 'quantidade')::integer AS quantidade,
                 coalesce(nullif(sv.price, 0), avg(nullif(sv.price, 0)) OVER (), 1) AS peso
            FROM jsonb_array_elements(_s.benefits_snapshot) b
            LEFT JOIN public.services sv ON sv.id::text = b ->> 'service_id' AND sv.shop_id = _s.shop_id) x
  ON CONFLICT DO NOTHING
$$;

-- o clube cobre este atendimento? Se cobre, o uso fica gravado. Quem chama já travou o atendimento e zera o preço
CREATE FUNCTION private.brizu_usar_o_clube(_a public.appointments) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  s public.subscriptions%ROWTYPE;
  v_dia date := private.brizu_dia_da_loja(_a.shop_id, _a.starts_at);
  v_marcado date := private.brizu_dia_da_loja(_a.shop_id, _a.created_at);
  v_periodo integer;
  v_pago_ate date;
  v_quantidade integer;
  v_total integer;
  v_valor integer;
  v_sobra integer;
  v_numero integer;
BEGIN
  IF EXISTS (SELECT 1 FROM private.usos_do_clube u WHERE u.appointment_id = _a.id) THEN
    RETURN true;
  END IF;
  IF _a.client_id IS NULL OR _a.service_id IS NULL OR coalesce(_a.price, 0) <= 0 THEN
    RETURN false;
  END IF;

  FOR s IN
    SELECT x.* FROM public.subscriptions x
     WHERE x.shop_id = _a.shop_id AND x.client_id = _a.client_id AND x.status = 'active' AND x.ancora <= v_dia
       AND x.benefits_snapshot @> jsonb_build_array(jsonb_build_object('service_id', _a.service_id))
     ORDER BY x.id
       FOR UPDATE
  LOOP
    v_pago_ate := private.brizu_clube_pago_ate(s.id);
    v_periodo := private.brizu_periodo_do_dia(s.id, v_dia);
    CONTINUE WHEN v_pago_ate IS NULL OR v_dia >= s.acaba_em;
    -- período ainda não pago: 7 dias, ou até o clube acabar para o horário marcado antes da pausa
    CONTINUE WHEN v_dia >= v_pago_ate
              AND (least(v_dia, v_marcado) >= v_pago_ate + 7 OR v_dia >= v_pago_ate + 30
                   OR v_dia >= private.brizu_fim_do_periodo(s.ancora, s.cycle, v_periodo));

    SELECT sum((b ->> 'quantidade')::integer),
           max((b ->> 'quantidade')::integer) FILTER (WHERE b ->> 'service_id' = _a.service_id::text)
      INTO v_total, v_quantidade
      FROM jsonb_array_elements(s.benefits_snapshot) b;
    CONTINUE WHEN (SELECT count(*) FROM private.usos_do_clube u
                    WHERE u.subscription_id = s.id AND u.periodo = v_periodo AND u.service_id = _a.service_id) >= v_quantidade;

    -- já pago on-line ou já cobrado numa comanda: o dinheiro entrou, ou vai entrar, por lá. O que a equipe incluiu
    -- (incluido_por, 20261124003372) só conta se for o mesmo serviço: outro pode ser de um acompanhante
    IF private.brizu_travar_pago_online(_a.id) > 0
       OR EXISTS (SELECT 1 FROM public.comandas c JOIN public.comanda_items i ON i.comanda_id = c.id AND i.kind = 'service'
                   WHERE c.appointment_id = _a.id AND c.status <> 'canceled'
                     AND (i.incluido_por IS NULL OR i.service_id = _a.service_id)) THEN
      RETURN false;
    END IF;

    SELECT min(g.n) INTO v_numero
      FROM generate_series(1, v_total) AS g(n)
     WHERE NOT EXISTS (SELECT 1 FROM private.usos_do_clube u
                        WHERE u.subscription_id = s.id AND u.periodo = v_periodo AND u.numero = g.n);
    PERFORM private.brizu_valorar_periodo_do_clube(s, v_periodo);
    SELECT max(v.valor_centavos) FILTER (WHERE v.service_id = _a.service_id),
           s.price_cents - sum(v.valor_centavos * (b ->> 'quantidade')::integer)
      INTO v_valor, v_sobra
      FROM private.valores_do_uso_do_clube v
      JOIN jsonb_array_elements(s.benefits_snapshot) b ON b ->> 'service_id' = v.service_id::text
     WHERE v.subscription_id = s.id AND v.periodo = v_periodo;
    -- a sobra dos centavos vai com o primeiro uso
    INSERT INTO private.usos_do_clube (appointment_id, subscription_id, periodo, numero, service_id, base_centavos, preco)
    VALUES (_a.id, s.id, v_periodo, v_numero, _a.service_id,
            v_valor + CASE WHEN v_numero = 1 THEN v_sobra ELSE 0 END, _a.price);
    RETURN true;
  END LOOP;
  RETURN false;
END;
$$;

CREATE FUNCTION private.brizu_clube_no_atendimento() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_preco numeric;
  v_comanda uuid;
BEGIN
  IF NEW.status <> 'completed'
     OR (NEW.service_id, NEW.client_id, NEW.starts_at) IS DISTINCT FROM (OLD.service_id, OLD.client_id, OLD.starts_at) THEN
    DELETE FROM private.usos_do_clube u WHERE u.appointment_id = NEW.id RETURNING u.preco INTO v_preco;
    IF FOUND THEN
      NEW.price := CASE WHEN NEW.price = OLD.price THEN v_preco ELSE NEW.price END;
      -- segue aberto, com a comanda aberta e sem item: ou o clube cobre o que ficou, ou a comanda passa a cobrar
      SELECT c.id INTO v_comanda FROM public.comandas c WHERE c.appointment_id = NEW.id AND c.status = 'open';
      IF FOUND AND NEW.status IN ('pending', 'confirmed') THEN
        IF private.brizu_usar_o_clube(NEW) THEN
          NEW.price := 0;
        ELSIF NEW.price > 0 THEN
          INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
          SELECT v_comanda, NEW.shop_id, 'service', NEW.service_id,
                 coalesce((SELECT s.name FROM public.services s WHERE s.id = NEW.service_id), 'Serviço'), p.cents, 1, p.cents
            FROM (SELECT round(NEW.price * 100)::integer AS cents) p;
        END IF;
      END IF;
    END IF;
  END IF;
  IF NEW.status = 'completed' AND private.brizu_usar_o_clube(NEW) THEN
    NEW.price := 0;
  END IF;
  RETURN NEW;
END;
$$;
-- antes da conclusão gravar receita, pontos e comissão: todos leem o preço. Trocar o serviço, o cliente ou o dia de um
-- atendimento aberto devolve o uso contado na comanda; a conclusão confere de novo
CREATE TRIGGER zz_clube_no_atendimento
  BEFORE UPDATE OF status, service_id, client_id, starts_at ON public.appointments
  FOR EACH ROW
  WHEN ((NEW.status IS DISTINCT FROM OLD.status
         AND (NEW.status IN ('completed', 'canceled', 'no_show') OR OLD.status = 'completed'))
        OR (OLD.status IN ('pending', 'confirmed')
            AND (NEW.service_id, NEW.client_id, NEW.starts_at) IS DISTINCT FROM (OLD.service_id, OLD.client_id, OLD.starts_at)))
  EXECUTE FUNCTION private.brizu_clube_no_atendimento();

-- ao abrir a comanda, o serviço coberto não vira item
CREATE FUNCTION private.brizu_clube_na_comanda(_appointment_id uuid) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
BEGIN
  SELECT x.* INTO a FROM public.appointments x WHERE x.id = _appointment_id FOR UPDATE;
  -- concluído com preço já tem receita no livro: a comanda cobra o que a conclusão lançou
  IF NOT FOUND OR a.status NOT IN ('pending', 'confirmed') OR NOT private.brizu_usar_o_clube(a) THEN
    RETURN false;
  END IF;
  UPDATE public.appointments x SET price = 0 WHERE x.id = a.id AND x.price <> 0;
  RETURN true;
END;
$$;

CREATE FUNCTION private.brizu_comissao_segue_o_clube() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  u private.usos_do_clube%ROWTYPE;
  v_taxa numeric;
  v_valor numeric;
BEGIN
  IF NEW.status <> 'completed' THEN
    UPDATE public.commissions c SET status = 'canceled'
     WHERE c.appointment_id = NEW.id AND c.subscription_id IS NOT NULL AND c.status = 'pending';
    -- lida depois da anterior: um pagamento que entrou no meio é visto aqui
    UPDATE public.commissions c SET desfeita_em = now()
     WHERE c.appointment_id = NEW.id AND c.subscription_id IS NOT NULL AND c.status = 'paid' AND c.desfeita_em IS NULL;
    RETURN NULL;
  END IF;

  SELECT x.* INTO u FROM private.usos_do_clube x WHERE x.appointment_id = NEW.id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE public.commissions c SET desfeita_em = NULL
   WHERE c.appointment_id = NEW.id AND c.subscription_id IS NOT NULL AND c.desfeita_em IS NOT NULL;
  IF NEW.professional_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id AND s.comissao_em_pacote) THEN
    RETURN NULL;
  END IF;
  v_taxa := coalesce(
    (SELECT sv.commission_pct FROM public.services sv WHERE sv.id = NEW.service_id AND sv.shop_id = NEW.shop_id),
    (SELECT pr.commission_pct FROM public.professionals pr WHERE pr.id = NEW.professional_id AND pr.shop_id = NEW.shop_id));
  v_valor := round(u.base_centavos * v_taxa / 100) / 100;
  IF v_valor > 0 THEN
    INSERT INTO public.commissions AS c
      (shop_id, professional_id, appointment_id, amount, status, subscription_id, base_centavos, percentual)
    VALUES
      (NEW.shop_id, NEW.professional_id, NEW.id, v_valor, 'pending', u.subscription_id, u.base_centavos, v_taxa)
    -- concluído de novo: volta a mesma linha. A paga e a pendente não são tocadas
    ON CONFLICT (appointment_id) DO UPDATE
       SET professional_id = excluded.professional_id, amount = excluded.amount, status = 'pending', paid_at = NULL,
           subscription_id = excluded.subscription_id, base_centavos = excluded.base_centavos,
           percentual = excluded.percentual, desfeita_em = NULL, created_at = now()
     WHERE c.status = 'canceled';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER zz_comissao_do_clube
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN ((NEW.status = 'completed') IS DISTINCT FROM (OLD.status = 'completed'))
  EXECUTE FUNCTION private.brizu_comissao_segue_o_clube();

-- grava o próximo período e a receita dele. Quem chama conferiu papel, plano e repetição, e travou a assinatura.
-- NULL: dinheiro com o caixa fechado, e nada foi gravado
CREATE FUNCTION private.brizu_receber_periodo(_s public.subscriptions, _forma text, _pedido_id uuid) RETURNS date
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_numero integer;
  v_inicio date;
  v_fim date;
  v_sessao uuid;
  v_agora timestamptz := clock_timestamp();
BEGIN
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(_s.shop_id);
    IF v_sessao IS NULL THEN
      RETURN NULL;
    END IF;
  END IF;
  SELECT coalesce(max(p.numero), 0) + 1, coalesce(max(p.fim), _s.ancora) INTO v_numero, v_inicio
    FROM private.periodos_do_clube p WHERE p.subscription_id = _s.id;
  v_fim := private.brizu_fim_do_periodo(_s.ancora, _s.cycle, v_numero);
  INSERT INTO private.periodos_do_clube (id, subscription_id, numero, inicio, fim, valor_cents, forma, recebido_por)
  VALUES (_pedido_id, _s.id, v_numero, v_inicio, v_fim, _s.price_cents, _forma, auth.uid());
  INSERT INTO public.finance_entries
    (shop_id, cash_session_id, category_id, kind, amount_cents, description, payment_method, entry_date, created_by,
     clube_periodo_id)
  VALUES
    (_s.shop_id, v_sessao, private.brizu_categoria_do_livro(_s.shop_id, 'Clube', 'income', '#f59e0b'), 'income',
     _s.price_cents, 'Clube: ' || _s.plan_name, _forma, private.brizu_dia_da_loja(_s.shop_id, v_agora), auth.uid(), _pedido_id);
  PERFORM private.brizu_valorar_periodo_do_clube(_s, v_numero);
  UPDATE public.subscriptions x
     SET next_billing_at = v_fim::timestamp AT TIME ZONE (SELECT s.timezone FROM public.shops s WHERE s.id = x.shop_id)
   WHERE x.id = _s.id;
  RETURN v_fim;
END;
$$;

CREATE FUNCTION private.brizu_clube_aceita_receber(_shop_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT public.dz23_can_write(_shop_id) IS TRUE AND private.brizu_recurso_liberado(_shop_id, 'clube_assinatura') IS TRUE
$$;

CREATE FUNCTION public.brizu_incluir_no_clube(_shop_id uuid, _client_id uuid, _plan_id uuid, _forma text, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  pl public.subscription_plans%ROWTYPE;
  s public.subscriptions%ROWTYPE;
  p private.periodos_do_clube%ROWTYPE;
  v_hoje date := private.brizu_dia_da_loja(_shop_id, clock_timestamp());
  v_pago_ate date;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _pedido_id IS NULL OR _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RAISE EXCEPTION 'clube_pedido_invalido' USING ERRCODE = '22023';
  END IF;
  -- a ficha travada põe em fila dois cliques e duas pessoas incluindo o mesmo cliente
  PERFORM 1 FROM public.clients c WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.anonimizada_em IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CLIENTE_NAO_ENCONTRADO');
  END IF;

  SELECT x.* INTO p FROM private.periodos_do_clube x WHERE x.id = _pedido_id;
  IF FOUND THEN
    SELECT x.* INTO s FROM public.subscriptions x WHERE x.id = p.subscription_id;
    IF (s.shop_id, s.client_id, s.plan_id, p.forma, p.numero) IS DISTINCT FROM (_shop_id, _client_id, _plan_id, _forma, 1) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PEDIDO_DE_OUTRA_VENDA');
    END IF;
    RETURN jsonb_build_object('ok', true, 'id', s.id, 'pago_ate', p.fim, 'repetido', true);
  END IF;

  IF NOT private.brizu_clube_aceita_receber(_shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  SELECT x.* INTO pl FROM public.subscription_plans x
   WHERE x.id = _plan_id AND x.shop_id = _shop_id AND x.active FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PLANO_INDISPONIVEL');
  END IF;
  IF jsonb_array_length(pl.benefits) = 0 OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(pl.benefits) b WHERE b ->> 'service_id' IS NULL OR b ->> 'quantidade' IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PLANO_SEM_BENEFICIO');
  END IF;

  -- o que já acabou pelas datas deixa o lugar
  UPDATE public.subscriptions x SET status = 'canceled', canceled_at = coalesce(x.canceled_at, now())
   WHERE x.shop_id = _shop_id AND x.client_id = _client_id AND x.plan_id = _plan_id AND x.status <> 'canceled'
     AND private.brizu_situacao_do_clube(x, v_hoje) = 'encerrado';
  IF EXISTS (SELECT 1 FROM public.subscriptions x
              WHERE x.shop_id = _shop_id AND x.client_id = _client_id AND x.plan_id = _plan_id AND x.status <> 'canceled') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_PARTICIPA');
  END IF;

  INSERT INTO public.subscriptions
    (shop_id, client_id, plan_id, plan_name, price, price_cents, cycle, status, payment_provider, benefits_snapshot, ancora)
  VALUES
    (_shop_id, _client_id, pl.id, pl.name, pl.price_cents::numeric / 100, pl.price_cents, pl.billing_cycle, 'active', 'manual',
     pl.benefits, v_hoje)
  RETURNING * INTO s;
  v_pago_ate := private.brizu_receber_periodo(s, _forma, _pedido_id);
  IF v_pago_ate IS NULL THEN
    DELETE FROM public.subscriptions x WHERE x.id = s.id;
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', s.id, 'pago_ate', v_pago_ate, 'repetido', false);
END;
$$;

-- _pago_ate é o que a tela mostrava: duas pessoas marcando "recebi" juntas não recebem dois períodos
CREATE FUNCTION public.brizu_receber_clube(_subscription_id uuid, _forma text, _pago_ate date, _pedido_id uuid) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  s public.subscriptions%ROWTYPE;
  p private.periodos_do_clube%ROWTYPE;
  v_hoje date;
  v_situacao text;
  v_fim date;
BEGIN
  SELECT x.* INTO s FROM public.subscriptions x WHERE x.id = _subscription_id;
  -- a que não existe e a de outro estabelecimento respondem igual
  IF auth.uid() IS NULL OR NOT FOUND OR public.is_shop_staff(s.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _pedido_id IS NULL OR _pago_ate IS NULL OR _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RAISE EXCEPTION 'clube_pedido_invalido' USING ERRCODE = '22023';
  END IF;
  SELECT x.* INTO s FROM public.subscriptions x WHERE x.id = _subscription_id FOR UPDATE;

  SELECT x.* INTO p FROM private.periodos_do_clube x WHERE x.id = _pedido_id;
  IF FOUND THEN
    IF (p.subscription_id, p.forma, p.inicio) IS DISTINCT FROM (s.id, _forma, _pago_ate) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PEDIDO_DE_OUTRA_VENDA');
    END IF;
    RETURN jsonb_build_object('ok', true, 'pago_ate', p.fim, 'repetido', true);
  END IF;

  v_hoje := private.brizu_dia_da_loja(s.shop_id, clock_timestamp());
  v_situacao := private.brizu_situacao_do_clube(s, v_hoje);
  IF v_situacao = 'encerrado' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO');
  ELSIF v_situacao = 'nao_renova' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_RENOVA');
  ELSIF NOT private.brizu_clube_aceita_receber(s.shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  ELSIF private.brizu_clube_pago_ate(s.id) <> _pago_ate THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_RECEBIDO');
  ELSIF v_hoje < _pago_ate - 10 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CEDO_DEMAIS');
  END IF;
  v_fim := private.brizu_receber_periodo(s, _forma, _pedido_id);
  IF v_fim IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  RETURN jsonb_build_object('ok', true, 'pago_ate', v_fim, 'repetido', false);
END;
$$;

-- quanto ainda dá para devolver do período de hoje e do seguinte, se já foi pago
CREATE FUNCTION private.brizu_devolvivel_do_clube(_subscription_id uuid, _hoje date) RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(sum(private.brizu_devolvivel_no_balcao(f.id)), 0)::integer
    FROM private.periodos_do_clube p
    JOIN public.finance_entries f ON f.clube_periodo_id = p.id AND f.kind = 'income'
   WHERE p.subscription_id = _subscription_id AND p.fim > _hoje
$$;

-- como entrou o que ainda dá para devolver, na ordem em que a devolução sai
CREATE FUNCTION private.brizu_pagos_a_devolver_do_clube(_subscription_id uuid, _hoje date) RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('forma', x.forma, 'valor_centavos', x.valor) ORDER BY x.numero DESC), '[]'::jsonb)
    FROM (SELECT p.numero, p.forma, private.brizu_devolvivel_no_balcao(f.id) AS valor
            FROM private.periodos_do_clube p
            JOIN public.finance_entries f ON f.clube_periodo_id = p.id AND f.kind = 'income'
           WHERE p.subscription_id = _subscription_id AND p.fim > _hoje) x
   WHERE x.valor > 0
$$;

CREATE FUNCTION public.brizu_encerrar_clube(
  _subscription_id uuid, _agora boolean, _devolver_cents integer, _forma text, _motivo text, _pedido_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  s public.subscriptions%ROWTYPE;
  r record;
  v_hoje date;
  v_resta integer := coalesce(_devolver_cents, 0);
  v_parte integer;
  v_chave uuid := _pedido_id;
  v_feita jsonb;
BEGIN
  SELECT x.* INTO s FROM public.subscriptions x WHERE x.id = _subscription_id;
  IF auth.uid() IS NULL OR NOT FOUND
     OR (CASE WHEN _agora IS FALSE AND v_resta = 0 THEN public.is_shop_manager(s.shop_id, auth.uid())
              ELSE public.brizu_dona_da_loja(s.shop_id, auth.uid()) END) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _agora IS NULL OR _pedido_id IS NULL OR v_resta < 0 OR (v_resta > 0 AND NOT _agora) THEN
    RAISE EXCEPTION 'clube_pedido_invalido' USING ERRCODE = '22023';
  END IF;
  -- como no resto do plano vencido: encerrar e devolver continuam; suspenso pela plataforma, não
  IF private.brizu_pode_encerrar(s.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  SELECT x.* INTO s FROM public.subscriptions x WHERE x.id = _subscription_id FOR UPDATE;
  v_hoje := private.brizu_dia_da_loja(s.shop_id, clock_timestamp());

  IF s.encerramento_id = _pedido_id THEN
    IF s.encerramento_cents IS DISTINCT FROM (CASE WHEN _agora THEN v_resta END) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PEDIDO_DE_OUTRA_VENDA');
    END IF;
    RETURN jsonb_build_object('ok', true, 'repetido', true);
  END IF;
  IF private.brizu_situacao_do_clube(s, v_hoje) = 'encerrado' OR (s.acaba_em IS NOT NULL AND NOT _agora) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO');
  END IF;
  IF NOT _agora THEN
    UPDATE public.subscriptions x SET acaba_em = private.brizu_clube_pago_ate(x.id), encerramento_id = _pedido_id
     WHERE x.id = s.id;
    RETURN jsonb_build_object('ok', true, 'repetido', false);
  END IF;

  IF v_resta > private.brizu_devolvivel_do_clube(s.id, v_hoje) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACIMA_DO_SALDO');
  END IF;
  FOR r IN
    SELECT f.id FROM private.periodos_do_clube p
      JOIN public.finance_entries f ON f.clube_periodo_id = p.id AND f.kind = 'income'
     WHERE p.subscription_id = s.id AND p.fim > v_hoje ORDER BY p.numero DESC
  LOOP
    v_parte := least(v_resta, private.brizu_devolvivel_no_balcao(r.id));
    CONTINUE WHEN v_parte <= 0;
    -- ciente: a tela mostra como cada período foi pago ao lado da escolha da forma
    v_feita := private.brizu_devolver_da_receita(r.id, v_parte, _forma, _motivo, v_chave, true);
    IF (v_feita ->> 'ok')::boolean IS NOT TRUE THEN
      -- na primeira nada foi gravado; depois dela, só desfazendo tudo
      IF v_resta = _devolver_cents THEN
        RETURN v_feita;
      END IF;
      RAISE EXCEPTION 'clube_devolucao_recusada' USING ERRCODE = 'P0001', DETAIL = v_feita ->> 'code';
    END IF;
    v_resta := v_resta - v_parte;
    v_chave := gen_random_uuid();
  END LOOP;
  IF v_resta > 0 THEN
    RAISE EXCEPTION 'clube_devolucao_recusada' USING ERRCODE = 'P0001', DETAIL = 'ACIMA_DO_SALDO';
  END IF;
  UPDATE public.subscriptions x
     SET status = 'canceled', canceled_at = now(), acaba_em = v_hoje, encerramento_id = _pedido_id,
         encerramento_cents = coalesce(_devolver_cents, 0), next_billing_at = NULL
   WHERE x.id = s.id;
  RETURN jsonb_build_object('ok', true, 'repetido', false);
END;
$$;

CREATE FUNCTION public.brizu_clubes_do_estabelecimento(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hoje date := private.brizu_dia_da_loja(_shop_id, statement_timestamp());
  v_dona boolean := public.brizu_dona_da_loja(_shop_id, auth.uid()) IS TRUE;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'pode_receber', private.brizu_clube_aceita_receber(_shop_id),
    'gestao', public.is_shop_manager(_shop_id, auth.uid()) IS TRUE,
    'pode_devolver', v_dona,
    'planos', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id, 'nome', p.name, 'preco_centavos', p.price_cents, 'ciclo', p.billing_cycle,
               'beneficios', p.benefits) ORDER BY p.name, p.id), '[]'::jsonb)
        FROM public.subscription_plans p
       WHERE p.shop_id = _shop_id AND p.active AND jsonb_array_length(p.benefits) > 0),
    'assinantes', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id, 'cliente', x.cliente, 'plano', x.plan_name, 'preco_centavos', x.price_cents, 'ciclo', x.cycle,
               'situacao', x.situacao, 'pago_ate', x.pago_ate, 'acaba_em', x.acaba_em,
               'recebe_agora', x.situacao IN ('em_dia', 'atrasado', 'pausado') AND v_hoje >= x.pago_ate - 10,
               'saldo', private.brizu_saldo_do_clube(x.s, v_hoje),
               'devolvivel_centavos', CASE WHEN v_dona THEN private.brizu_devolvivel_do_clube(x.id, v_hoje) END,
               'pagos', CASE WHEN v_dona THEN private.brizu_pagos_a_devolver_do_clube(x.id, v_hoje) END)
             ORDER BY x.situacao = 'encerrado', x.cliente, x.id), '[]'::jsonb)
        FROM (SELECT s.id, s.plan_name, s.price_cents, s.cycle, s.acaba_em, s, c.name AS cliente,
                     private.brizu_situacao_do_clube(s, v_hoje) AS situacao, private.brizu_clube_pago_ate(s.id) AS pago_ate
                FROM public.subscriptions s JOIN public.clients c ON c.id = s.client_id
               WHERE s.shop_id = _shop_id AND s.ancora IS NOT NULL
                 AND (s.status <> 'canceled' OR s.canceled_at > now() - interval '90 days')) x
       WHERE x.situacao <> 'encerrado' OR coalesce(x.acaba_em, x.pago_ate + 30) > v_hoje - 90));
END;
$$;

CREATE FUNCTION public.brizu_servico_do_clube_na_comanda(_shop_id uuid, _comanda_id uuid) RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT u.service_id
            FROM public.comandas c JOIN private.usos_do_clube u ON u.appointment_id = c.appointment_id
           WHERE c.id = _comanda_id AND c.shop_id = _shop_id);
END;
$$;

CREATE FUNCTION public.brizu_meus_clubes() RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'clube: entre na sua conta' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'loja', x.loja, 'loja_slug', x.slug, 'plano', x.plan_name, 'preco_centavos', x.price_cents,
             'ciclo', x.cycle, 'situacao', x.situacao, 'pago_ate', private.brizu_clube_pago_ate(x.id), 'acaba_em', x.acaba_em,
             'saldo', private.brizu_saldo_do_clube(x.s, x.hoje)) ORDER BY x.situacao = 'encerrado', x.loja, x.id), '[]'::jsonb)
      FROM (SELECT s.id, s.plan_name, s.price_cents, s.cycle, s.acaba_em, s, sh.name AS loja, sh.slug, h.hoje,
                   private.brizu_situacao_do_clube(s, h.hoje) AS situacao
              FROM public.clients c
              JOIN public.subscriptions s ON s.client_id = c.id AND s.shop_id = c.shop_id AND s.ancora IS NOT NULL
              JOIN public.shops sh ON sh.id = s.shop_id
             CROSS JOIN LATERAL (SELECT private.brizu_dia_da_loja(sh.id, statement_timestamp()) AS hoje) h
             WHERE (c.auth_user_id = auth.uid() OR c.user_id = auth.uid()) AND public.eh_cliente_do_usuario(c.id)
               -- quem herdou o número não vê o clube de quem o usava antes, nem depois de marcar horário na mesma ficha
               AND public.brizu_ficha_mostra(c.id, s.created_at)
               AND s.started_at >= private.brizu_ficha_corte(c.id, auth.uid())) x);
END;
$$;

-- pagamentos e usos, para a exportação dos dados do titular
CREATE FUNCTION private.brizu_extrato_do_clube(_subscription_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object(
    'pagamentos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                     'inicio', p.inicio, 'fim', p.fim, 'valor_centavos', p.valor_cents, 'forma', p.forma,
                     'em', p.recebido_em) ORDER BY p.numero), '[]'::jsonb)
                     FROM private.periodos_do_clube p WHERE p.subscription_id = _subscription_id),
    'usos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'agendamento_id', u.appointment_id, 'em', u.criado_em) ORDER BY u.criado_em, u.appointment_id), '[]'::jsonb)
               FROM private.usos_do_clube u WHERE u.subscription_id = _subscription_id))
$$;

SELECT pg_temp.trocar('public.brizu_abrir_comanda_do_atendimento(uuid, uuid)',
  $de$v_preco := round(a.price * 100)::integer;$de$,
  $para$v_preco := CASE WHEN private.brizu_clube_na_comanda(a.id) THEN 0 ELSE round(a.price * 100)::integer END;$para$);

SELECT pg_temp.trocar('public.brizu_clientes_com_clube(uuid, uuid[])',
  $de$AND s.status = 'active';$de$,
  $para$AND s.status = 'active'
       AND private.brizu_situacao_do_clube(s, private.brizu_dia_da_loja(_shop_id, statement_timestamp()))
           IN ('em_dia', 'nao_renova', 'atrasado');$para$);

SELECT pg_temp.trocar('private.brizu_realizado_no_mes(uuid, date, uuid)',
  $de$THEN private.brizu_valor_da_sessao(s.client_package_id, s.numero) END AS sessao$de$,
  $para$THEN coalesce(private.brizu_valor_da_sessao(s.client_package_id, s.numero),
             (SELECT u.base_centavos FROM private.usos_do_clube u WHERE u.appointment_id = a.id)) END AS sessao$para$);

SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  $de$c.client_package_id, c.sessao_do_pacote, $de$,
  $para$c.client_package_id, c.sessao_do_pacote, c.subscription_id, $para$);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)',
  $de$'desfeita', p.desfeita_em IS NOT NULL$de$,
  $para$'clube', CASE WHEN p.subscription_id IS NOT NULL THEN jsonb_build_object(
                   'nome', (SELECT cl.plan_name FROM public.subscriptions cl WHERE cl.id = p.subscription_id),
                   'base_centavos', p.base_centavos,
                   'percentual', p.percentual) END,
                 'desfeita', p.desfeita_em IS NOT NULL$para$);

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$'cancelada_em', sb.canceled_at)$de$,
  $para$'cancelada_em', sb.canceled_at,
           'clube', private.brizu_extrato_do_clube(sb.id))$para$);

COMMENT ON FUNCTION public.brizu_incluir_no_clube(uuid, uuid, uuid, text, uuid) IS
  'Inclui o cliente no clube e recebe o primeiro período, com a receita no livro. Equipe de atendimento (is_shop_staff). O mesmo pedido devolve o que já foi feito.';
COMMENT ON FUNCTION public.brizu_receber_clube(uuid, text, date, uuid) IS
  'Marca "recebi" do próximo período do clube, com uma receita no livro. Equipe de atendimento (is_shop_staff). Recusa se o período já foi recebido.';
COMMENT ON FUNCTION public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid) IS
  'Encerra o clube. No fim do período pago: gestão (is_shop_manager). Na hora, com ou sem devolução: dona e sócia (brizu_dona_da_loja).';
COMMENT ON FUNCTION public.brizu_clubes_do_estabelecimento(uuid) IS
  'Planos com benefício e assinantes do clube, com situação e saldo do período. Equipe de atendimento (is_shop_staff); o valor a devolver, só dona e sócia.';
COMMENT ON FUNCTION public.brizu_servico_do_clube_na_comanda(uuid, uuid) IS
  'O serviço que o clube já cobriu no atendimento da comanda, ou nulo. Equipe de atendimento (is_shop_staff). A tela avisa quem inclui o mesmo serviço.';
COMMENT ON FUNCTION public.brizu_meus_clubes() IS
  'Os clubes do próprio cliente, com o que resta no período. Sem sessão: 42501. Só leitura.';

REVOKE ALL ON FUNCTION private.brizu_receita_do_clube_so_servidor(), private.brizu_beneficios_do_clube(),
  private.brizu_fim_do_periodo(date, text, integer), private.brizu_clube_pago_ate(uuid),
  private.brizu_situacao_do_clube(public.subscriptions, date), private.brizu_periodo_do_dia(uuid, date),
  private.brizu_saldo_do_clube(public.subscriptions, date), private.brizu_usar_o_clube(public.appointments),
  private.brizu_valorar_periodo_do_clube(public.subscriptions, integer),
  private.brizu_clube_no_atendimento(), private.brizu_clube_na_comanda(uuid), private.brizu_comissao_segue_o_clube(),
  private.brizu_receber_periodo(public.subscriptions, text, uuid), private.brizu_clube_aceita_receber(uuid),
  private.brizu_devolvivel_do_clube(uuid, date), private.brizu_pagos_a_devolver_do_clube(uuid, date),
  private.brizu_extrato_do_clube(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_incluir_no_clube(uuid, uuid, uuid, text, uuid),
  public.brizu_receber_clube(uuid, text, date, uuid),
  public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid),
  public.brizu_clubes_do_estabelecimento(uuid), public.brizu_servico_do_clube_na_comanda(uuid, uuid),
  public.brizu_meus_clubes() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_incluir_no_clube(uuid, uuid, uuid, text, uuid),
  public.brizu_receber_clube(uuid, text, date, uuid),
  public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid),
  public.brizu_clubes_do_estabelecimento(uuid), public.brizu_servico_do_clube_na_comanda(uuid, uuid),
  public.brizu_meus_clubes() TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
